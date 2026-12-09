/**
 * 批 F B6/B7 契约测试：
 * - B6 撤销驳回：POST /api/plugins/:slug/review/undo-reject（仅管理员）。
 *   版本驳回恢复待审、整插件驳回恢复驳回前状态；已有新版本提交/状态已变/
 *   重复撤销/无驳回时 409；记 plugin.review.undo_reject 审计。
 * - B7 评价创建区分：新建 201 + created:true、修改 200 + created:false、
 *   成功信号 ok:true（B2 口径）；并发重复创建撞 UNIQUE(plugin_id, identity) 时 409。
 *
 * R12 复现结论（基底 d52a0a72，见已删 scratch b6b7-r12-repro.test.ts）：
 * 撤销端点 404、仓库层无 undo 方法、驳回后 pendingVersion 已清空不可恢复；
 * 两次评价恒为 201 + {success:true}、无 created 区分、无 409。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const sitePack = (name: string, sites: Array<{ url: string; title: string }>, version = "1.0.0") => ({
  manifestVersion: 1,
  kind: "site-pack",
  name,
  description: "B6/B7 契约测试用网址包",
  version,
  tags: ["测试"],
  payload: { categories: [{ title: "插件测试类目" }], sites },
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

let authDir: string;
let authCtx: AppContext;
let authApp: Awaited<ReturnType<typeof buildServer>>;
let adminToken = "";
let rwToken = "";

const SECRET = "b6b7-undo-test-secret";
const BOOTSTRAP = "b6b7-boot-secret-please-rotate";
const ADMIN_STATIC = "b6b7-admin-static-please-rotate";

async function publishAs(slug: string): Promise<void> {
  const approved = await app.inject({
    method: "POST",
    url: `/api/plugins/${encodeURIComponent(slug)}/review`,
    payload: { action: "approve" },
  });
  expect(approved.statusCode).toBe(200);
}

async function submitVersion(slug: string, owner: string, version: string, extraUrls: Array<{ url: string; title: string }>) {
  const manifest = sitePack("B6 契约包", [{ url: "https://b6b7.example.com", title: "V1" }, ...extraUrls], version);
  return app.inject({
    method: "POST",
    url: `/api/plugins/${encodeURIComponent(slug)}/versions?anonId=${owner}`,
    payload: { manifest, changelog: `升级到 ${version}` },
  });
}

async function rejectVersion(slug: string, note: string) {
  return app.inject({
    method: "POST",
    url: `/api/plugins/${encodeURIComponent(slug)}/review`,
    payload: { action: "reject", note },
  });
}

async function undoReject(slug: string) {
  return app.inject({
    method: "POST",
    url: `/api/plugins/${encodeURIComponent(slug)}/review/undo-reject`,
    payload: {},
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-b6b7-undo-"));
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(dir, "audit-jobs.json");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);

  // 鉴权实例：越权用（匿名 401、持 read,write 票的非管理员 403、管理员放行）
  authDir = mkdtempSync(join(tmpdir(), "navhub-b6b7-undo-auth-"));
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(authDir, "audit-jobs.json");
  const authConfig = loadConfig({
    mode: "lite",
    sqlitePath: join(authDir, "api.db"),
    authRequired: true,
    bootstrapToken: BOOTSTRAP,
    adminToken: ADMIN_STATIC,
    identitySecret: SECRET,
    embedding: { enabled: false },
  } as never);
  authCtx = await createContext(authConfig);
  authApp = await buildServer(authCtx);
  await authApp.ready();
  const minted = await authApp.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "b6b7-admin", scopes: "admin" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(minted.statusCode).toBe(201);
  adminToken = minted.json().token as string;
  const rwMinted = await authApp.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "b6b7-rw", scopes: "read,write" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(rwMinted.statusCode).toBe(201);
  rwToken = rwMinted.json().token as string;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  await authApp.close();
  await authCtx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
    rmSync(authDir, { recursive: true, force: true });
  } catch {}
});

describe("B6 撤销驳回", () => {
  it("撤销版本驳回成功：待审新版本恢复，状态仍 published，快照清空，记审计", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner",
      payload: sitePack("B6 契约包", [{ url: "https://b6b7.example.com", title: "V1" }]),
    });
    expect(created.statusCode).toBe(201);
    const slug = created.json().slug as string;
    await publishAs(slug);
    const submitted = await submitVersion(slug, "b6-owner", "1.1.0", [{ url: "https://b6b7-v2.example.com", title: "V2" }]);
    expect(submitted.statusCode).toBe(202);
    expect(submitted.json().pendingVersion).toBe("1.1.0");

    const rejected = await rejectVersion(slug, "清单有问题");
    expect(rejected.statusCode).toBe(200);
    // 驳回后：pending 清空，但快照留住被驳回的版本
    const afterReject = await ctx.repo.getPluginBySlug(slug);
    expect(afterReject?.status).toBe("published");
    expect(afterReject?.pendingVersion).toBeNull();
    expect(afterReject?.rejectedVersion).toBe("1.1.0");
    expect(afterReject?.rejectedPrevStatus).toBe("published");
    expect(afterReject?.rejectedNote).toBe("清单有问题");

    const undone = await undoReject(slug);
    expect(undone.statusCode).toBe(200);
    const body = undone.json();
    expect(body.ok).toBe(true);
    expect(body.action).toBe("undo_reject");
    expect(body.restoredVersion).toBe("1.1.0");
    // 恢复后：待审版本回来了，插件仍为 published，快照清空
    const afterUndo = await ctx.repo.getPluginBySlug(slug);
    expect(afterUndo?.status).toBe("published");
    expect(afterUndo?.pendingVersion).toBe("1.1.0");
    expect(afterUndo?.pendingManifest?.version).toBe("1.1.0");
    expect(afterUndo?.rejectedVersion).toBeNull();
    expect(afterUndo?.rejectedPrevStatus).toBeNull();
    expect(body.plugin.pendingVersion).toBe("1.1.0");
    // 审计留痕
    const audit = await ctx.repo.listAuditLogs({ action: "plugin.review.undo_reject" });
    expect(audit.items.some((a) => a.target === slug)).toBe(true);
  });

  it("撤销首次驳回成功：pending 插件驳回后恢复为 pending", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner-2",
      payload: sitePack("B6 首次驳回包", [{ url: "https://b6b7-first.example.com", title: "V1" }]),
    });
    const slug = created.json().slug as string;
    const rejected = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug)}/review`,
      payload: { action: "reject", note: "首发不合格" },
    });
    expect(rejected.statusCode).toBe(200);
    expect((await ctx.repo.getPluginBySlug(slug))?.status).toBe("rejected");
    expect((await ctx.repo.getPluginBySlug(slug))?.rejectedPrevStatus).toBe("pending");

    const undone = await undoReject(slug);
    expect(undone.statusCode).toBe(200);
    expect(undone.json().ok).toBe(true);
    expect(undone.json().restoredVersion).toBe("1.0.0");
    const afterUndo = await ctx.repo.getPluginBySlug(slug);
    expect(afterUndo?.status).toBe("pending");
    expect(afterUndo?.rejectedPrevStatus).toBeNull();
  });

  it("已有更新版本提交时不可撤销：驳回后作者提交新版，undo 回 409", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner-3",
      payload: sitePack("B6 新版包", [{ url: "https://b6b7-new.example.com", title: "V1" }]),
    });
    const slug = created.json().slug as string;
    await publishAs(slug);
    expect((await submitVersion(slug, "b6-owner-3", "1.1.0", [{ url: "https://b6b7-new-v2.example.com", title: "V2" }])).statusCode).toBe(202);
    expect((await rejectVersion(slug, "v1.1.0 不行")).statusCode).toBe(200);
    // 作者提交更新版本 v1.2.0（取代被驳回的 v1.1.0）
    expect((await submitVersion(slug, "b6-owner-3", "1.2.0", [{ url: "https://b6b7-new-v3.example.com", title: "V3" }])).statusCode).toBe(202);
    expect((await ctx.repo.getPluginBySlug(slug))?.pendingVersion).toBe("1.2.0");

    const undone = await undoReject(slug);
    expect(undone.statusCode).toBe(409);
    expect(undone.json().code).toBe("CONFLICT");
    expect(undone.json().message).toContain("已有新版本");
    // 409 后新提交不受影响
    expect((await ctx.repo.getPluginBySlug(slug))?.pendingVersion).toBe("1.2.0");
  });

  it("重复撤销回 409：成功一次后快照清空，第二次无驳回可撤销", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner-4",
      payload: sitePack("B6 重复包", [{ url: "https://b6b7-repeat.example.com", title: "V1" }]),
    });
    const slug = created.json().slug as string;
    await publishAs(slug);
    expect((await submitVersion(slug, "b6-owner-4", "1.1.0", [{ url: "https://b6b7-repeat-v2.example.com", title: "V2" }])).statusCode).toBe(202);
    expect((await rejectVersion(slug, "再想想")).statusCode).toBe(200);
    expect((await undoReject(slug)).statusCode).toBe(200);

    const again = await undoReject(slug);
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toContain("没有可撤销的驳回");
  });

  it("无驳回记录时 undo 回 409；作者重提后 undo 因状态已变回 409", async () => {
    // 无驳回
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner-5",
      payload: sitePack("B6 无驳回包", [{ url: "https://b6b7-none.example.com", title: "V1" }]),
    });
    const slug = created.json().slug as string;
    await publishAs(slug);
    const none = await undoReject(slug);
    expect(none.statusCode).toBe(409);
    expect(none.json().message).toContain("没有可撤销的驳回");

    // 驳回后作者重提同一版本：快照作为“最后一次驳回”的记录保留，
    // 但插件已回到 pending、恢复点失效，undo 因状态已变回 409
    //（而不谎称“没有可撤销的驳回”——驳回确实发生过）。
    const created2 = await app.inject({
      method: "POST",
      url: "/api/plugins?anonId=b6-owner-6",
      payload: sitePack("B6 重提包", [{ url: "https://b6b7-resubmit.example.com", title: "V1" }]),
    });
    const slug2 = created2.json().slug as string;
    expect((await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug2)}/review`,
      payload: { action: "reject", note: "改改再来" },
    })).statusCode).toBe(200);
    expect((await ctx.repo.getPluginBySlug(slug2))?.rejectedPrevStatus).toBe("pending");
    const resubmitted = await app.inject({
      method: "POST",
      url: `/api/plugins/${encodeURIComponent(slug2)}/versions?anonId=b6-owner-6`,
      payload: { manifest: sitePack("B6 重提包", [{ url: "https://b6b7-resubmit.example.com", title: "V1" }]), changelog: "已改" },
    });
    expect(resubmitted.statusCode).toBe(202);
    expect((await ctx.repo.getPluginBySlug(slug2))?.status).toBe("pending");
    expect((await ctx.repo.getPluginBySlug(slug2))?.rejectedPrevStatus).toBe("pending");
    const afterResubmit = await undoReject(slug2);
    expect(afterResubmit.statusCode).toBe(409);
    expect(afterResubmit.json().message).toContain("已变为 pending");
  });

  it("越权：匿名 401、非管理员票 403，管理员放行", async () => {
    const validated = validateAndCleanPluginManifest(sitePack("B6 越权包", [{ url: "https://b6b7-auth.example.com", title: "V1" }]) as never);
    if (!validated.ok) throw new Error("测试清单不合法");
    await authCtx.repo.createPlugin(
      { manifest: validated.manifest, slug: "b6-auth-pack", status: "pending", source: "seed", author: "B6 作者", ownerIdentity: "b6-auth-owner" },
      { actor: "test", actorKind: "system" },
    );
    const rejected = await authApp.inject({
      method: "POST",
      url: "/api/plugins/b6-auth-pack/review",
      payload: { action: "reject", note: "越权测试驳回" },
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(rejected.statusCode).toBe(200);

    const anon = await authApp.inject({ method: "POST", url: "/api/plugins/b6-auth-pack/review/undo-reject", payload: {} });
    expect(anon.statusCode).toBe(401);

    const rw = await authApp.inject({
      method: "POST",
      url: "/api/plugins/b6-auth-pack/review/undo-reject",
      payload: {},
      headers: { authorization: `Bearer ${rwToken}` },
    });
    expect(rw.statusCode).toBe(403);

    const admin = await authApp.inject({
      method: "POST",
      url: "/api/plugins/b6-auth-pack/review/undo-reject",
      payload: {},
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(admin.statusCode).toBe(200);
    expect(admin.json().ok).toBe(true);
    expect((await authCtx.repo.getPluginBySlug("b6-auth-pack"))?.status).toBe("pending");
  });
});

describe("B7 评价创建区分 + 409", () => {
  it("新建 201 + created:true；修改 200 + created:false，同一 id、计数不变", async () => {
    const imported = await app.inject({
      method: "POST",
      url: "/api/plugins/import",
      payload: sitePack("B7 区分包", [{ url: "https://b7b7.example.com", title: "B7" }]),
    });
    const slug = imported.json().slug as string;
    await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/install`,
      payload: { identity: "b7-buyer" },
    });

    const first = await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/reviews`,
      payload: { rating: 5, title: "很好", content: "推荐", identity: "b7-buyer" },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = first.json();
    expect(firstBody.ok).toBe(true);
    expect(firstBody.created).toBe(true);
    expect(firstBody.review.rating).toBe(5);
    expect(firstBody.stats.reviewCount).toBe(1);

    const second = await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/reviews`,
      payload: { rating: 4, title: "改一下", content: "还是推荐", identity: "b7-buyer" },
    });
    expect(second.statusCode).toBe(200);
    const secondBody = second.json();
    expect(secondBody.ok).toBe(true);
    expect(secondBody.created).toBe(false);
    expect(secondBody.review.id).toBe(firstBody.review.id);
    expect(secondBody.review.rating).toBe(4);
    expect(secondBody.stats.reviewCount).toBe(1);
  });

  it("并发重复创建：恰好一个新建成功，其余均抛冲突错（路由按此前缀转 409）", async () => {
    // 注意：竞态只能在仓库层复现。HTTP 层（inject 与真实 fetch 均已实测）
    // 无法复现——本栈请求处理链全是微任务、无真实 I/O 介入，8 路并发在
    // 事件循环里实际串行（1×201 + 7×200），SELECT 恒在前一请求的 INSERT
    // 之后；仓库层 8 路同批 Promise.all 则稳定撞出唯一约束（2 轮实测均为
    // 1 成功 + 7 冲突）。路由的 409 映射只认此前缀（"评价提交冲突"），
    // 由本用例的错误原文与路由分支共同覆盖。
    const imported = await app.inject({
      method: "POST",
      url: "/api/plugins/import",
      payload: sitePack("B7 并发包", [{ url: "https://b7race.example.com", title: "B7" }]),
    });
    const slug = imported.json().slug as string;
    await app.inject({
      method: "POST",
      url: `/api/plugins/${slug}/install`,
      payload: { identity: "b7-race-buyer" },
    });

    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) =>
        ctx.repo.createPluginReview(
          slug,
          "b7-race-buyer",
          { rating: 5, title: `并发 ${i}`, content: "并发评价" },
          { actor: "b7-race-buyer", actorKind: "identity", ip: "127.0.0.1" },
        ),
      ),
    );
    const fulfilled = attempts.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<{ created: boolean }>[];
    const rejected = attempts.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0].value.created).toBe(true);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      expect((r.reason as Error).message).toContain("评价提交冲突：检测到同一用户的并发重复创建");
    }

    const list = await app.inject({ method: "GET", url: `/api/plugins/${slug}/reviews` });
    expect(list.json().total).toBe(1);
  });
});
