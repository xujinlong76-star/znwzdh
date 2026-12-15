/**
 * 多租户团队空间与细粒度 RBAC 权限体系路由 (Workspaces & RBAC)
 *
 * 支持个人空间（Personal）与多团队空间（Team）隔离；
 * 提供 Owner、Maintainer、Member、Viewer 四级权限判定与成员管理。
 */
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import type { AppContext } from "../context.ts";
import { identityTrusted, requestIdentityOf, resolveCanonicalIdentity, notFound, unauthorized, forbidden, conflict, userDomainWriteAllowed } from "./shared.ts";
import {
  checkWorkspacePermission,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
} from "@navhub/core";
import { sendError } from "../error-envelope.ts";
import type { ErrorEnvelope } from "../error-envelope.ts";

/**
 * 单身份自定义空间上限（预设空间另算）。
 *
 * 空间名册是「整包 JSON 一次写入」的存储形态，没有上限时任何匿名身份都能
 * 反复创建把 vault 行撑大；20 对真实团队使用远远够用，也给导出的快照一个天花板。
 */
const MAX_CUSTOM_WORKSPACES = 20

/** 工作区/成员名册单个 blob 的字节上限（正常量级是 KB 级，512KB 已是宽裕上限） */
const MAX_WORKSPACE_BLOB_BYTES = 512 * 1024

// 返回工作空间数据超限响应：413 + 实际字节与上限
function blobTooLarge(reply: FastifyReply, bytes: number): { bytes: number; maxBytes: number } & ErrorEnvelope {
  return {
    ...sendError(
      reply,
      413,
      undefined,
      `工作空间数据超过单包上限（${bytes} > ${MAX_WORKSPACE_BLOB_BYTES} 字节）`,
    ),
    bytes,
    maxBytes: MAX_WORKSPACE_BLOB_BYTES,
  }
}

/**
 * 预设空间只保留个人空间（fullscan-1211 C2-F6）：旧版另有一个对所有人
 * 发放的「团队空间」预设 + 五名虚构成员（admin@navhub.internal 等），
 * 名册按调用方隔离存储、加成员不绑定真实账号——用户看到的是假团队、
 * 假共享。团队空间改为真实共享：自建 team 空间后按已注册用户的
 * 用户名/邮箱加成员，名册与空间元数据共享存储，被加成员能在自己的
 * 空间列表里看到该空间并按角色访问。
 */
const DEFAULT_WORKSPACES: Workspace[] = [
  {
    id: "ws-personal",
    name: "个人空间",
    slug: "personal",
    description: "仅本人可见的私密导航空间",
    type: "personal",
    role: "owner",
    icon: "user",
    memberCount: 1,
    isDefault: true,
    createdAt: 1760000000000,
    updatedAt: 1760000000000,
  },
];

// 解析工作空间列表：解析失败或非法条目返回空数组
function parseWorkspaceList(payload: string | null | undefined): Workspace[] {
  if (!payload) return [];
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is Workspace => {
      if (!item || typeof item !== "object") return false;
      const value = item as Partial<Workspace>;
      return typeof value.id === "string" && typeof value.name === "string";
    });
  } catch {
    return [];
  }
}

// 加载某用户的自定义工作空间列表（按身份隔离存储）
async function loadCustomWorkspaces(ctx: AppContext, identity: string): Promise<Workspace[]> {
  const stored = await ctx.repo.getWorkspaceBlob("workspaces:" + identity);
  return parseWorkspaceList(stored?.payload);
}

/**
 * 共享存储键（C2-F6 真实共享）：自定义空间的元数据与名册按空间 id 共享
 * 存储，写权限由 resolveWorkspaceMeta 的角色判定把关（空间 id 随机、
 * 非成员解析不出角色 → 404）。旧版按调用方隔离的名册键
 * （`ws_members:<identity>:<wsId>`）里存的是未绑定真实账号的名单，
 * 不再读取；个人预设空间名册恒为调用方本人，不落共享键。
 */
function sharedMembersKey(wsId: string): string {
  return `ws_members:shared:${wsId}`;
}
function sharedMetaKey(wsId: string): string {
  return `ws_meta:${wsId}`;
}
function sharedIndexKey(userId: string): string {
  return `ws_shared:${userId}`;
}

/** 身份别名候选：裸 id 与 credentials:<id> 两种形态都认（与仓储别名口径一致）。 */
function identityCandidates(identity: string): string[] {
  const out = new Set<string>([identity]);
  if (identity.startsWith("credentials:")) out.add(identity.slice("credentials:".length));
  else if (!identity.includes(":")) out.add(`credentials:${identity}`);
  return [...out];
}

interface SharedWorkspaceMeta {
  workspace: Workspace;
  ownerIdentity: string;
}

async function loadSharedMeta(ctx: AppContext, wsId: string): Promise<SharedWorkspaceMeta | null> {
  const stored = await ctx.repo.getWorkspaceBlob(sharedMetaKey(wsId));
  if (!stored?.payload) return null;
  try {
    const parsed = JSON.parse(stored.payload) as Partial<SharedWorkspaceMeta>;
    if (parsed.workspace && typeof parsed.ownerIdentity === "string") {
      return { workspace: parsed.workspace, ownerIdentity: parsed.ownerIdentity };
    }
  } catch {
    // 存量 payload 非法 JSON：按不存在处理（后续写入会覆盖）
  }
  return null;
}

async function loadRoster(ctx: AppContext, wsId: string): Promise<WorkspaceMember[] | null> {
  const stored = await ctx.repo.getWorkspaceBlob(sharedMembersKey(wsId));
  if (!stored?.payload) return null;
  try {
    const parsed = JSON.parse(stored.payload);
    if (Array.isArray(parsed)) return parsed as WorkspaceMember[];
  } catch {
    // 存量 payload 非法 JSON：按无名册处理（后续写入会覆盖）
  }
  return null;
}

async function loadSharedIndex(ctx: AppContext, identity: string): Promise<string[]> {
  const ids = new Set<string>();
  for (const candidate of identityCandidates(identity)) {
    const stored = await ctx.repo.getWorkspaceBlob(sharedIndexKey(candidate));
    if (!stored?.payload) continue;
    try {
      const parsed = JSON.parse(stored.payload);
      if (Array.isArray(parsed)) for (const v of parsed) if (typeof v === "string") ids.add(v);
    } catch {
      // 索引损坏按空处理：成员仍可经名册判定，列表少一条不误放行
    }
  }
  return [...ids];
}

async function updateSharedIndex(ctx: AppContext, userId: string, wsId: string, add: boolean): Promise<void> {
  const current = await loadSharedIndex(ctx, userId);
  const next = add ? [...new Set([...current, wsId])] : current.filter((id) => id !== wsId);
  await ctx.repo.saveWorkspaceBlob(sharedIndexKey(userId), JSON.stringify(next));
}

// 对同一身份的工作空间文档读改写加事务锁，避免两个 API 实例读到相同旧快照后互相覆盖。
async function withWorkspaceWriteLock<T>(
  ctx: AppContext,
  identity: string,
  action: () => Promise<T>,
): Promise<T> {
  return ctx.repo.withTransaction(async () => {
    if (ctx.repo.db.dialect === "pg") {
      await ctx.repo.raw("SELECT pg_advisory_xact_lock(hashtext(?))", [
        "navhub:workspaces:" + identity,
      ]);
    }
    return action();
  });
}

// 个人预设空间名册：恒为调用方本人（真实身份，不编造姓名）
async function personalMembers(ctx: AppContext, identity: string, createdAt: number): Promise<WorkspaceMember[]> {
  const user = await ctx.repo.getUser(identity.replace(/^credentials:/, "")).catch(() => { /* 查不到用户档案按匿名本人名册降级，不编造姓名 */ return null; });
  return [
    {
      userId: user?.id ?? identity,
      username: user?.username ?? "当前用户",
      role: "owner",
      joinedAt: createdAt,
      ...(user?.email ? { email: user.email } : {}),
    },
  ];
}

// 解析空间元数据：个人预设直接 owner；自定义空间走共享元数据 + 名册判定
async function resolveWorkspaceMeta(
  ctx: AppContext,
  identity: string,
  wsId: string,
): Promise<{ role: WorkspaceRole; createdAt: number; meta: SharedWorkspaceMeta | null } | null> {
  const preset = DEFAULT_WORKSPACES.find((workspace) => workspace.id === wsId);
  if (preset) return { role: preset.role, createdAt: preset.createdAt, meta: null };

  const meta = await loadSharedMeta(ctx, wsId);
  if (!meta) {
    // 旧数据兼容：共享元数据上线前创建的空间只在创建者列表里——创建者本人
    // 仍可访问（角色 owner），首次成员写入时补建共享元数据。
    const custom = await loadCustomWorkspaces(ctx, identity);
    const found = custom.find((workspace) => workspace.id === wsId);
    return found ? { role: "owner", createdAt: found.createdAt, meta: null } : null;
  }
  const candidates = identityCandidates(identity);
  if (candidates.includes(meta.ownerIdentity) || identityCandidates(meta.ownerIdentity).some((c) => candidates.includes(c))) {
    return { role: "owner", createdAt: meta.workspace.createdAt, meta };
  }
  const roster = (await loadRoster(ctx, wsId)) ?? [];
  const member = roster.find((m) => candidates.includes(m.userId));
  if (!member) return null;
  return { role: member.role, createdAt: meta.workspace.createdAt, meta };
}

// 注册工作空间路由：工作空间 CRUD、成员与同步（登录用户）
export const workspacesRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 获取用户当前可见的所有工作空间
   */
  app.get("/api/workspaces", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    // 合并后旧 id 仍会发请求：工作区名册按 canonical 读写，避免出现「空名册」
    const identity = rawIdentity ? await resolveCanonicalIdentity(ctx, rawIdentity) : rawIdentity;

    let customWorkspaces: Workspace[] = [];
    if (identity) {
      customWorkspaces = await loadCustomWorkspaces(ctx, identity);
    }

    const baseItems = [...DEFAULT_WORKSPACES, ...customWorkspaces];
    // 共享给我的空间（C2-F6）：经共享索引取元数据，角色以名册为准；
    // 名册里已无本人（被移除但索引未清）时不展示。
    if (identity) {
      const ownIds = new Set(baseItems.map((ws) => ws.id));
      const candidates = identityCandidates(identity);
      for (const wsId of await loadSharedIndex(ctx, identity)) {
        if (ownIds.has(wsId)) continue;
        const meta = await loadSharedMeta(ctx, wsId);
        if (!meta) continue;
        const roster = (await loadRoster(ctx, wsId)) ?? [];
        const member = roster.find((m) => candidates.includes(m.userId));
        if (!member) continue;
        baseItems.push({ ...meta.workspace, role: member.role, memberCount: roster.length });
      }
    }
    // 一条 IN 查询批量取共享名册，消除逐空间 getWorkspaceBlob 的 N+1
    const memberBlobs = identity
      ? await ctx.repo.getWorkspaceBlobs(baseItems.map((ws) => sharedMembersKey(ws.id)))
      : new Map<string, { payload: string }>();
    const items = baseItems.map((ws) => {
      if (!identity) return ws;
      const stored = memberBlobs.get(sharedMembersKey(ws.id));
      if (!stored?.payload) return ws;
      try {
        const parsed = JSON.parse(stored.payload);
        if (Array.isArray(parsed)) {
          return { ...ws, memberCount: parsed.length };
        }
      } catch {
        // 显式降级：损坏的名册仍沿用空间默认人数
      }
      return ws;
    });
    return { ok: true, items };
  });

  /**
   * 创建新的团队空间
   */
  app.post("/api/workspaces", {
    config: {
      scope: "public",
      // 创建是整包读改写；10 次/分钟足够真人操作，测试进程放宽避免互相拖累
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 10, timeWindow: "1 minute" },
    },
  }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法创建工作空间");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    return withWorkspaceWriteLock(ctx, identity, async () => {

          const schema = z.object({
        name: z.string().min(1).max(64),
        slug: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/i).optional(),
        description: z.string().max(200).optional(),
        type: z.enum(["personal", "team"]).default("team"),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
    }

    const now = Date.now();
    const rawSlug = parsed.data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
    const slug = parsed.data.slug || rawSlug || `ws-${randomBytes(3).toString("hex")}`;
    const newWs: Workspace = {
      id: `ws-${now}-${randomBytes(4).toString("hex")}`,
      name: parsed.data.name.trim(),
      slug,
      description: parsed.data.description?.trim(),
      type: parsed.data.type,
      role: "owner",
      icon: parsed.data.type === "personal" ? "user" : "users",
      memberCount: 1,
      isDefault: false,
      createdAt: now,
      updatedAt: now,
    };

    const list = await loadCustomWorkspaces(ctx, identity);
    if (list.length >= MAX_CUSTOM_WORKSPACES) {
      return conflict(reply, `自定义工作空间已达上限（${MAX_CUSTOM_WORKSPACES} 个）`, {
        limit: MAX_CUSTOM_WORKSPACES,
      });
    }
    list.push(newWs);
    const payload = JSON.stringify(list);
    const payloadBytes = Buffer.byteLength(payload);
    if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
    await ctx.repo.saveWorkspaceBlob("workspaces:" + identity, payload);
    // 共享元数据 + 名册（C2-F6）：成员经名册判定访问，owner 以真实账号落册
    const ownerUser = await ctx.repo.getUser(identity.replace(/^credentials:/, "")).catch(() => { /* 查不到 owner 档案时以 identity 落册，不阻断建空间 */ return null; });
    const ownerMember: WorkspaceMember = {
      userId: ownerUser?.id ?? identity,
      username: ownerUser?.username ?? identity,
      role: "owner",
      joinedAt: now,
      ...(ownerUser?.email ? { email: ownerUser.email } : {}),
    };
    await ctx.repo.saveWorkspaceBlob(
      sharedMetaKey(newWs.id),
      JSON.stringify({ workspace: newWs, ownerIdentity: ownerMember.userId } satisfies SharedWorkspaceMeta),
    );
    await ctx.repo.saveWorkspaceBlob(sharedMembersKey(newWs.id), JSON.stringify([ownerMember]));

    await ctx.repo.audit({
      actor: identity || "anonymous",
      actorKind: "user",
      action: "workspace:create",
      target: newWs.id,
      diff: { name: newWs.name, type: newWs.type },
      ip: req.ip,
    });

    reply.code(201);
    return { ok: true, workspace: newWs };
    });
  });

  /**
   * 更新自定义工作空间名称或说明
   */
  app.patch("/api/workspaces/:id", {
    config: {
      scope: "public",
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 20, timeWindow: "1 minute" },
    },
  }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法修改工作空间");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    return withWorkspaceWriteLock(ctx, identity, async () => {

          const wsId = (req.params as { id: string }).id;
      if (DEFAULT_WORKSPACES.some((w) => w.id === wsId)) {
        reply.code(400);
        return { error: "默认空间不可重命名或修改" };
      }
  
      const schema = z.object({
        name: z.string().trim().min(1).max(64).optional(),
        description: z.string().trim().max(200).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success || (parsed.data.name === undefined && parsed.data.description === undefined)) {
      reply.code(400);
      return { error: "参数无效", detail: parsed.success ? [] : parsed.error.issues };
    }

    const list = await loadCustomWorkspaces(ctx, identity);
    const idx = list.findIndex((w) => w.id === wsId);
    if (idx < 0) return notFound(reply, "工作空间不存在或无权访问");

    const current = list[idx]!;
    if (!checkWorkspacePermission(current.role, "manage_members")) {
      return forbidden(reply, "无权修改该空间设置");
    }

    const updated: Workspace = {
      ...current,
      name: parsed.data.name ?? current.name,
      description:
        parsed.data.description !== undefined
          ? (parsed.data.description || undefined)
          : current.description,
      updatedAt: Date.now(),
    };
    list[idx] = updated;

    const payload = JSON.stringify(list);
    const payloadBytes = Buffer.byteLength(payload);
    if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
    await ctx.repo.saveWorkspaceBlob("workspaces:" + identity, payload);
    // 同步共享元数据，成员侧列表看到新名称/说明
    const sharedMeta = await loadSharedMeta(ctx, wsId);
    if (sharedMeta) {
      await ctx.repo.saveWorkspaceBlob(
        sharedMetaKey(wsId),
        JSON.stringify({ workspace: updated, ownerIdentity: sharedMeta.ownerIdentity } satisfies SharedWorkspaceMeta),
      );
    }

    await ctx.repo.audit({
      actor: identity || "anonymous",
      actorKind: "user",
      action: "workspace:update",
      target: wsId,
      diff: { name: updated.name },
      ip: req.ip,
    });

    return { ok: true, workspace: updated };
    });
  });

  /**
   * 删除自定义工作空间
   */
  app.delete("/api/workspaces/:id", {
    config: {
      scope: "public",
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 20, timeWindow: "1 minute" },
    },
  }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法删除工作空间");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    return withWorkspaceWriteLock(ctx, identity, async () => {

          const wsId = (req.params as { id: string }).id;
      if (DEFAULT_WORKSPACES.some((w) => w.id === wsId)) {
        reply.code(400);
        return { error: "默认空间不可删除" };
      }
  
      const list = await loadCustomWorkspaces(ctx, identity);
      const current = list.find((w) => w.id === wsId);
      if (!current) return notFound(reply, "工作空间不存在或无权访问");
      if (current.role !== "owner") {
        return forbidden(reply, "仅空间所有者可删除该空间");
      }
  
      const nextList = list.filter((w) => w.id !== wsId);
      const payload = JSON.stringify(nextList);
      const payloadBytes = Buffer.byteLength(payload);
      if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
      await ctx.repo.saveWorkspaceBlob("workspaces:" + identity, payload);
      // 清共享面：元数据与名册置空、成员共享索引逐个移除（C2-F6）
      const roster = (await loadRoster(ctx, wsId)) ?? [];
      await ctx.repo.saveWorkspaceBlob(sharedMetaKey(wsId), "");
      await ctx.repo.saveWorkspaceBlob(sharedMembersKey(wsId), "[]");
      for (const member of roster) {
        await updateSharedIndex(ctx, member.userId, wsId, false);
      }
  
      await ctx.repo.audit({
        actor: identity || "anonymous",
        actorKind: "user",
        action: "workspace:delete",
        target: wsId,
        diff: { name: current.name },
        ip: req.ip,
    });

    return { ok: true, deletedId: wsId };
    });
  });

  /**
   * 获取指定工作空间的成员列表与 RBAC 角色
   */
  app.get("/api/workspaces/:id/members", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    const params = req.params as { id: string };
    const wsId = params.id;
    const meta = await resolveWorkspaceMeta(ctx, identity, wsId);
    if (!meta) return notFound(reply, "工作空间不存在或无权访问");
    const role = meta.role;

    const members =
      wsId === "ws-personal"
        ? await personalMembers(ctx, identity, meta.createdAt)
        : ((await loadRoster(ctx, wsId)) ?? (await personalMembers(ctx, identity, meta.createdAt)));

    return {
      ok: true,
      workspaceId: wsId,
      members,
      permissions: {
        canEditSites: checkWorkspacePermission(role, "edit_sites"),
        canManageMembers: checkWorkspacePermission(role, "manage_members"),
        canConfigureAi: checkWorkspacePermission(role, "configure_ai"),
        canViewAudit: checkWorkspacePermission(role, "view_audit"),
      },
    };
  });

  /**
   * 添加或更新工作空间成员角色 (RBAC)
   */
  app.post("/api/workspaces/:id/members", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法变更空间成员");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    return withWorkspaceWriteLock(ctx, identity, async () => {

          const params = req.params as { id: string };
      const wsId = params.id;
      if (wsId === "ws-personal") {
        return sendError(reply, 400, undefined, "个人空间仅本人可见，不支持成员管理；请创建团队空间后再添加成员");
      }
      const meta = await resolveWorkspaceMeta(ctx, identity, wsId);
      if (!meta) return notFound(reply, "工作空间不存在或无权访问");
      const actorRole = meta.role;
      if (!checkWorkspacePermission(actorRole, "manage_members")) {
        return forbidden(reply, "无权管理该空间成员");
      }

      const schema = z.object({
        username: z.string().min(1).max(64),
        role: z.enum(["owner", "maintainer", "member", "viewer"]),
        email: z.string().email().optional(),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, undefined, "参数无效", parsed.error.issues);
    }

    // 成员必须绑定真实注册账号（C2-F6）：按用户名或邮箱解析，未找到直接
    // 拒绝——不再生成 usr-<随机> 的虚构成员。
    const targetName = parsed.data.username.trim();
    const target =
      (await ctx.repo.findUserByIdentifier(targetName).catch(() => { /* 查找失败按未找到处理，走后续拒绝路径 */ return null; })) ??
      (parsed.data.email ? await ctx.repo.findUserByEmail(parsed.data.email).catch(() => { /* 查找失败按未找到处理，走后续拒绝路径 */ return null; }) : null) ??
      (targetName.includes("@") ? await ctx.repo.findUserByEmail(targetName).catch(() => { /* 查找失败按未找到处理，走后续拒绝路径 */ return null; }) : null);
    if (!target) {
      return sendError(reply, 400, undefined, "未找到该用户：请填写已注册用户的用户名或邮箱");
    }

    let members = (await loadRoster(ctx, wsId)) ?? (await personalMembers(ctx, identity, meta.createdAt));
    const existingIdx = members.findIndex((m) => m.userId === target.id);
    const now = Date.now();

    if (existingIdx >= 0 && members[existingIdx]!.role === "owner") {
      return forbidden(reply, "Owner 角色不可通过成员接口变更");
    }
    if (parsed.data.role === "owner" && actorRole !== "owner") {
      return forbidden(reply, "仅 Owner 可授予 Owner 角色");
    }

    if (existingIdx >= 0) {
      members[existingIdx] = {
        ...members[existingIdx]!,
        role: parsed.data.role as WorkspaceRole,
        username: target.username,
        email: target.email ?? members[existingIdx]!.email,
      };
    } else {
      members.push({
        userId: target.id,
        username: target.username,
        role: parsed.data.role as WorkspaceRole,
        ...(target.email ? { email: target.email } : {}),
        joinedAt: now,
      });
    }

    const payload = JSON.stringify(members);
    const payloadBytes = Buffer.byteLength(payload);
    if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
    await ctx.repo.saveWorkspaceBlob(sharedMembersKey(wsId), payload);
    // 旧空间首次成员写入时补建共享元数据（resolveWorkspaceMeta 的兼容分支）
    if (!meta.meta) {
      const own = (await loadCustomWorkspaces(ctx, identity)).find((w) => w.id === wsId);
      if (own) {
        await ctx.repo.saveWorkspaceBlob(
          sharedMetaKey(wsId),
          JSON.stringify({ workspace: own, ownerIdentity: identity.replace(/^credentials:/, "") } satisfies SharedWorkspaceMeta),
        );
      }
    }
    await updateSharedIndex(ctx, target.id, wsId, true);

    await ctx.repo.audit({
      actor: identity || "anonymous",
      actorKind: "user",
      action: "workspace:member_update",
      target: wsId,
      diff: { username: target.username, userId: target.id, role: parsed.data.role },
      ip: req.ip,
    });

    return { ok: true, members };
    });
  });

  /**
   * 移除空间成员
   */
  app.delete("/api/workspaces/:id/members/:userId", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法移除空间成员");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    return withWorkspaceWriteLock(ctx, identity, async () => {

          const params = req.params as { id: string; userId: string };
      const { id: wsId, userId } = params;
      if (wsId === "ws-personal") {
        return sendError(reply, 400, undefined, "个人空间仅本人可见，不支持成员管理");
      }
      const meta = await resolveWorkspaceMeta(ctx, identity, wsId);
      if (!meta) return notFound(reply, "工作空间不存在或无权访问");
      const actorRole = meta.role;
      if (!checkWorkspacePermission(actorRole, "manage_members")) {
        return forbidden(reply, "无权管理该空间成员");
      }

      let members = (await loadRoster(ctx, wsId)) ?? (await personalMembers(ctx, identity, meta.createdAt));

      const targetMember = members.find((m) => m.userId === userId);
      if (targetMember?.role === "owner") {
        return sendError(reply, 400, undefined, "空间所有者 (Owner) 不可被移除");
      }

      members = members.filter((m) => m.userId !== userId);
      const payload = JSON.stringify(members);
      const payloadBytes = Buffer.byteLength(payload);
      if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
      await ctx.repo.saveWorkspaceBlob(sharedMembersKey(wsId), payload);
      await updateSharedIndex(ctx, userId, wsId, false);
  
      await ctx.repo.audit({
        actor: identity || "anonymous",
        actorKind: "user",
        action: "workspace:member_remove",
        target: wsId,
        diff: { removedUserId: userId },
        ip: req.ip,
    });

    return { ok: true, members };
    });
  });
};
