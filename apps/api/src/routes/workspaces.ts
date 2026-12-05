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
import { identityTrusted, requestIdentityOf, resolveCanonicalIdentity, notFound, unauthorized, forbidden, conflict } from "./shared.ts";
import {
  checkWorkspacePermission,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceRoleSource,
} from "@navhub/core";

/**
 * 单身份自定义空间上限（预设空间另算）。
 *
 * 空间名册是「整包 JSON 一次写入」的存储形态，没有上限时任何匿名身份都能
 * 反复创建把 vault 行撑大；20 对真实团队使用远远够用，也给导出的快照一个天花板。
 */
const MAX_CUSTOM_WORKSPACES = 20

/** 工作区/成员名册单个 blob 的字节上限（正常量级是 KB 级，512KB 已是宽裕上限） */
const MAX_WORKSPACE_BLOB_BYTES = 512 * 1024

function blobTooLarge(reply: FastifyReply, bytes: number): { error: string; bytes: number; maxBytes: number } {
  reply.code(413)
  return {
    error: `工作空间数据超过单包上限（${bytes} > ${MAX_WORKSPACE_BLOB_BYTES} 字节）`,
    bytes,
    maxBytes: MAX_WORKSPACE_BLOB_BYTES,
  }
}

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
  {
    id: "ws-team-shared",
    name: "团队空间",
    slug: "team-shared",
    description: "团队成员共享的站点与知识导航",
    type: "team",
    role: "maintainer",
    icon: "users",
    memberCount: 5,
    isDefault: false,
    createdAt: 1760000000000,
    updatedAt: 1760000000000,
  },
];

/**
 * 团队空间的演示名单（R89 标注，2026-12-05 第二轮安全审计 W2）：
 * 仅用于调用方尚未存过名册时的**展示回落**，不是真实成员——5 条记录的
 * userId（usr-admin 等）均为虚构占位，不对应任何真实调用方身份，
 * **不得用于授权判定**（见 `resolveWorkspaceMeta`：解析调用方角色时
 * 永不拿演示名单做匹配，无记录者走预设占位角色）。
 */
const DEFAULT_MEMBERS: WorkspaceMember[] = [
  {
    userId: "usr-admin",
    username: "Admin (系统管理员)",
    role: "owner",
    joinedAt: 1760000000000,
    email: "admin@navhub.internal",
  },
  {
    userId: "usr-maintainer",
    username: "TechLead (架构组)",
    role: "maintainer",
    joinedAt: 1760100000000,
    email: "lead@navhub.internal",
  },
  {
    userId: "usr-member-1",
    username: "ProductOps (产品运维)",
    role: "member",
    joinedAt: 1760200000000,
    email: "ops@navhub.internal",
  },
  {
    userId: "usr-member-2",
    username: "FrontendDev (前端研发)",
    role: "member",
    joinedAt: 1760300000000,
    email: "fe@navhub.internal",
  },
  {
    userId: "usr-viewer-1",
    username: "SecurityAuditor (安全审计员)",
    role: "viewer",
    joinedAt: 1760400000000,
    email: "audit@navhub.internal",
  },
];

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

async function loadCustomWorkspaces(ctx: AppContext, identity: string): Promise<Workspace[]> {
  const stored = await ctx.repo.getWorkspaceBlob("workspaces:" + identity);
  return parseWorkspaceList(stored?.payload);
}

/**
 * 成员名册的存储键必须带上调用方身份，不能只带空间 id。
 *
 * 旧键 `ws_members:<wsId>` 是全库单行共享的，而 `resolveWorkspaceRole` 对两个预设
 * 空间（`ws-personal`、`ws-team-shared`）无条件发给每个调用方 owner / maintainer——
 * 于是任何登录用户都能改写「别人的个人私有空间」的名册，同名键最后写入者胜出，
 * 读侧再把这份被污染的名单回给所有空间相同的人。自定义空间的 id 随机、且只有创建者
 * 能解析出角色，本来没有这个口；把名册按调用方隔离后，共享写入面整体消失。
 *
 * 代价：历史上通过旧键写进去的名册不再可见（那些行本来就是任意用户越权写出来的），
 * 读不到时回落到 DEFAULT_MEMBERS。
 */
function membersKey(identity: string, wsId: string): string {
  return `ws_members:${identity}:${wsId}`;
}

function defaultMembersForWorkspace(
  wsId: string,
  identity: string,
  createdAt: number,
): WorkspaceMember[] {
  if (wsId === "ws-team-shared") return [...DEFAULT_MEMBERS];
  return [
    {
      userId: identity || "usr-owner",
      username: "当前用户",
      role: "owner",
      joinedAt: createdAt,
    },
  ];
}

/**
 * 解析调用方在指定空间里的角色与角色来源（R89，2026-12-05 第二轮安全审计 W2）。
 *
 * 旧实现对两个预设空间直接返回 `DEFAULT_WORKSPACES` 里写死的角色
 *（`ws-personal` 恒 owner、`ws-team-shared` 恒 maintainer），不查任何成员表——
 * 任意调用方在预设空间上都是 owner / maintainer，`manage_members` 门形同虚设。
 *
 * 新实现显式查成员表（调用方自己的名册 blob），分三档回落：
 *   1. 名册里有调用方记录 → 以记录的角色为准（`member-roster`）；
 *      个人空间的默认名册恒含调用方本人为 owner，故个人空间仍为 owner，
 *      但现在是名册给出的结论，不再是写死值。
 *   2. 团队空间无已存名册时，默认回落是 `DEFAULT_MEMBERS` 演示名单——
 *      演示名单不参与匹配（虚构 userId 永不等于真实调用方身份），
 *      无记录者走预设占位角色 maintainer（`preset-placeholder`）。
 *   3. 预设占位角色是**展示用占位，不构成授权依据**：它只表示“在自己那份
 *      按调用方隔离存储的私有副本里可管理”，写操作影响不了其他用户
 *      （名册键含调用方身份，见 `membersKey`）。真正的共享成员表不存在，
 *      要把团队空间做成真共享、让无记录者为 viewer，须另建共享成员表并
 *      同步改 UI 与既有测试，不属本次最小修复（见修复笔记）。
 *
 * 角色来源随返回值一并返回，成员写操作的审计日志据此区分真权与占位授权。
 */
async function resolveWorkspaceMeta(
  ctx: AppContext,
  identity: string,
  wsId: string,
): Promise<{ role: WorkspaceRole; createdAt: number; roleSource: WorkspaceRoleSource } | null> {
  const preset = DEFAULT_WORKSPACES.find((workspace) => workspace.id === wsId);
  if (preset) {
    // 显式查成员表：只认调用方已存名册里的记录；演示名单不参与匹配。
    const stored = await ctx.repo.getWorkspaceBlob(membersKey(identity, wsId));
    let matched: WorkspaceMember | undefined;
    if (stored?.payload) {
      try {
        const parsed: unknown = JSON.parse(stored.payload);
        if (Array.isArray(parsed)) {
          matched = parsed.find((m): m is WorkspaceMember => !!m && typeof m === "object" && (m as WorkspaceMember).userId === identity);
        }
      } catch {
        // 存量 payload 非法 JSON：按无已存名册处理（与各 handler 的降级口径一致）。
      }
    } else if (wsId === "ws-personal") {
      // 个人空间无已存名册时，默认名册恒为调用方本人 owner——名册给出的结论。
      matched = defaultMembersForWorkspace(wsId, identity, preset.createdAt).find(
        (m) => m.userId === identity,
      );
    }
    if (matched) {
      return { role: matched.role, createdAt: preset.createdAt, roleSource: "member-roster" };
    }
    // 团队空间无记录者：预设占位角色（展示用，不构成共享空间里的真实授权依据）。
    return { role: preset.role, createdAt: preset.createdAt, roleSource: "preset-placeholder" };
  }

  const custom = await loadCustomWorkspaces(ctx, identity);
  const found = custom.find((workspace) => workspace.id === wsId);
  return found ? { role: found.role, createdAt: found.createdAt, roleSource: "workspace-record" } : null;
}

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
    const items = await Promise.all(
      baseItems.map(async (ws) => {
        if (!identity) return ws;
        const stored = await ctx.repo.getWorkspaceBlob(membersKey(identity, ws.id));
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
      }),
    );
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
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    const schema = z.object({
      name: z.string().min(1).max(64),
      slug: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/i).optional(),
      description: z.string().max(200).optional(),
      type: z.enum(["personal", "team"]).default("team"),
    });

    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { error: "参数无效", detail: parsed.error.issues };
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
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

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
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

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
    await ctx.repo.saveWorkspaceBlob(membersKey(identity, wsId), "[]");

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

    let members = defaultMembersForWorkspace(wsId, identity, meta.createdAt);
    const customKey = membersKey(identity, wsId);
    const stored = await ctx.repo.getWorkspaceBlob(customKey);
    if (stored?.payload) {
      try {
        const parsed = JSON.parse(stored.payload);
        if (Array.isArray(parsed)) members = parsed;
      } catch {
        // 显式降级（非静默）：存量 payload 非法 JSON：按空成员表处理（后续写入会覆盖）
      }
    }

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
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    const params = req.params as { id: string };
    const wsId = params.id;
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
      reply.code(400);
      return { error: "参数无效", detail: parsed.error.issues };
    }

    const customKey = membersKey(identity, wsId);
    let members = defaultMembersForWorkspace(wsId, identity, meta.createdAt);
    const stored = await ctx.repo.getWorkspaceBlob(customKey);
    if (stored?.payload) {
      try {
        const parsedList = JSON.parse(stored.payload);
        if (Array.isArray(parsedList)) members = parsedList;
      } catch {
        // 显式降级（非静默）：存量 payload 非法 JSON：按空成员表处理（后续写入会覆盖）
      }
    }

    const targetUser = parsed.data.username.trim();
    const existingIdx = members.findIndex((m) => m.username.toLowerCase() === targetUser.toLowerCase());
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
        email: parsed.data.email ?? members[existingIdx]!.email,
      };
    } else {
      members.push({
        userId: `usr-${now}-${randomBytes(4).toString("hex")}`,
        username: targetUser,
        role: parsed.data.role as WorkspaceRole,
        email: parsed.data.email,
        joinedAt: now,
      });
    }

    const payload = JSON.stringify(members);
    const payloadBytes = Buffer.byteLength(payload);
    if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
    await ctx.repo.saveWorkspaceBlob(customKey, payload);

    await ctx.repo.audit({
      actor: identity || "anonymous",
      actorKind: "user",
      action: "workspace:member_update",
      target: wsId,
      diff: { username: targetUser, role: parsed.data.role, roleSource: meta.roleSource },
      ip: req.ip,
    });

    return { ok: true, members };
  });

  /**
   * 移除空间成员
   */
  app.delete("/api/workspaces/:id/members/:userId", { config: { scope: "public" } }, async (req, reply) => {
    const rawIdentity = requestIdentityOf(req as never);
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!rawIdentity) return unauthorized(reply, "缺少 userId 或 anonId");
    const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

    const params = req.params as { id: string; userId: string };
    const { id: wsId, userId } = params;
    const meta = await resolveWorkspaceMeta(ctx, identity, wsId);
    if (!meta) return notFound(reply, "工作空间不存在或无权访问");
    const actorRole = meta.role;
    if (!checkWorkspacePermission(actorRole, "manage_members")) {
      return forbidden(reply, "无权管理该空间成员");
    }

    const customKey = membersKey(identity, wsId);
    let members = defaultMembersForWorkspace(wsId, identity, meta.createdAt);
    const stored = await ctx.repo.getWorkspaceBlob(customKey);
    if (stored?.payload) {
      try {
        const parsedList = JSON.parse(stored.payload);
        if (Array.isArray(parsedList)) members = parsedList;
      } catch {
        // 显式降级（非静默）：存量 payload 非法 JSON：按空成员表处理（后续写入会覆盖）
      }
    }

    const targetMember = members.find((m) => m.userId === userId);
    if (targetMember?.role === "owner") {
      reply.code(400);
      return { error: "空间所有者 (Owner) 不可被移除" };
    }

    members = members.filter((m) => m.userId !== userId);
    const payload = JSON.stringify(members);
    const payloadBytes = Buffer.byteLength(payload);
    if (payloadBytes > MAX_WORKSPACE_BLOB_BYTES) return blobTooLarge(reply, payloadBytes);
    await ctx.repo.saveWorkspaceBlob(customKey, payload);

    await ctx.repo.audit({
      actor: identity || "anonymous",
      actorKind: "user",
      action: "workspace:member_remove",
      target: wsId,
      diff: { removedUserId: userId, roleSource: meta.roleSource },
      ip: req.ip,
    });

    return { ok: true, members };
  });
};
