import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest, type PluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * 数据主权往返（P1-3 3b）：账号 A 全域造数 → 导出 → 注销 A → 账号 B 导入 →
 * 逐域读回比对。修复前：导出缺 8 域、导入把 pluginInstalls/comparisonSnapshots/
 * sitePrices/workspaces/crdt/llmConfig 静默剥离且不申报——本文件即证伪守卫。
 */
const SECRET = "test-secret-please-rotate";
const A = "github:u-roundtrip-a";
const B = "github:u-roundtrip-b";
const OTHER = "github:u-roundtrip-other";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let siteId = "";
let pluginSlug = "";
let snapshotId = "";
let exported: Record<string, any>;

const signedHeaders = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

function call(method: "GET" | "POST" | "DELETE", url: string, identity: string, payload?: unknown) {
  return app.inject({ method, url, headers: signedHeaders(identity), payload: payload as never });
}

function manifestOf(raw: unknown): PluginManifest {
  const res = validateAndCleanPluginManifest(raw);
  if (!res.ok) throw new Error("fixture 未通过契约校验：" + res.errors.join(" | "));
  return res.manifest;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-me-sovereignty-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "me-sovereignty.db"),
      identitySecret: SECRET,
      identitySignatureStrict: false,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  const repo = ctx.repo;
  const now = Date.now();

  // 账号行：导出 user 域要有真实行，导入申报断言才有意义
  await repo.run(
    "INSERT INTO users (id, username, email, password_hash, source, created_at) VALUES (?,?,?,?,?,?)",
    [A, "roundtrip-a", "a@example.com", "hash", "github", now],
  );

  const cat = await repo.createCategory({ title: "往返" });
  siteId = (await repo.createSite({ url: "https://roundtrip.example.com", title: "RT", categoryId: cat.id })).id;

  const folder = await repo.createFavoriteFolder(A, "往返夹");
  await repo.addFavorite({ userId: A, siteId, folderId: folder.id, note: "往返备注", tags: ["往返", "标签"] });
  await repo.recordSearch(A, "往返搜索", 3);
  await repo.recordEvent("click", { siteId, identity: A });
  await repo.saveUserProfile(A, {
    topCategories: [],
    topTags: [],
    visitedSiteIds: [siteId],
    favoriteSiteIds: [siteId],
    searchCount: 1,
  });
  await repo.updateUserSettings(A, { personalizationEnabled: false });
  await repo.upsertUserLlmConfig(A, {
    model: "roundtrip-model",
    baseUrl: "https://llm.example.com",
    apiKeyEnc: "cipher-roundtrip-secret",
    timeoutMs: 9000,
  });

  await repo.applyWatchOps(A, [
    {
      op: "add",
      key: siteId + "::往返剧",
      title: "往返剧",
      platformSiteId: siteId,
      platformTitle: "平台",
      playUrl: "https://play.example.com/rt",
      episode: 5,
      at: now,
    },
  ]);
  await repo.applyExamFollowOps(A, [{ op: "follow", examId: "exam-rt", checked: ["报名", "缴费"], at: now }]);
  await repo.createCustomSite({ userId: A, title: "往返自定义", url: "https://rt-custom.example.com" });
  await repo.createWantedSearch({ identity: A, query: "往返待找" });
  await repo.createPublicPage({ slug: "roundtrip-page", ownerIdentity: A, title: "往返公开页", folderId: folder.id });
  await repo.run(
    "INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ["sub-rt-1", A, "往返投稿", "说明", JSON.stringify(["步一", "步二"]), null, "pending", 200, now],
  );
  await repo.run("INSERT INTO scene_favorites (identity, scene_id, created_at) VALUES (?,?,?)", [A, "scene-rt", now]);

  const snap = await repo.createComparisonSnapshot({ ownerIdentity: A, siteIds: [siteId], items: [] });
  snapshotId = snap.id;
  await repo.createComparisonSnapshotShare({
    snapshotId: snap.id,
    ownerIdentity: A,
    slug: "roundtrip-share",
    publishedFields: ["title"],
    publishedJson: [],
  });
  await repo.upsertSitePrice({
    ownerIdentity: A,
    siteId,
    amountMinor: 2999,
    currency: "CNY",
    period: "yearly",
    freeTierLimit: "免费档",
    sourceType: "manual",
    sourceUrl: null,
    verifiedAt: now,
  });

  const created = await repo.createPlugin({
    manifest: manifestOf({
      manifestVersion: 1,
      kind: "theme",
      name: "往返主题",
      version: "1.0.0",
      payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
    }),
  });
  pluginSlug = created.slug;
  await repo.reviewPlugin(pluginSlug, "approve", null, { actor: "admin" });
  await repo.installPlugin(pluginSlug, A);
  await repo.disablePluginInstall(pluginSlug, A);
  await repo.starPlugin(pluginSlug, A);
  const { review } = await repo.createPluginReview(pluginSlug, A, { rating: 5, title: "往返评价", content: "正文" });
  await repo.togglePluginReviewHelpful(pluginSlug, review.id, OTHER);
  await repo.run("UPDATE plugin_reviews SET author_reply = ?, author_replied_at = ? WHERE id = ?", [
    "作者回复往返",
    now,
    review.id,
  ]);
  // A 给别人的评价投过票（votes 域往返）
  await repo.installPlugin(pluginSlug, OTHER);
  const { review: otherReview } = await repo.createPluginReview(pluginSlug, OTHER, { rating: 3, title: null, content: "别人的评价" });
  await repo.togglePluginReviewHelpful(pluginSlug, otherReview.id, A);
  await repo.upsertPluginAuthorProfile(A, { displayName: "往返作者", bio: "往返简介" });

  await repo.saveWorkspaceBlob("workspaces:" + A, JSON.stringify([{ id: "ws-rt", name: "往返台" }]));
  await repo.saveUserVault("crdt:" + A, JSON.stringify({ ops: ["op-rt"] }));
  await repo.saveUserVault(A, "cipher-vault-rt");
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("导出→注销→导入往返", () => {
  it("导出包含全部用户资产域且不含密钥", async () => {
    const res = await call("GET", "/api/me/export", A);
    expect(res.statusCode).toBe(200);
    exported = res.json();
    expect(exported.schemaVersion).toBe(2);
    expect(exported.watchEntries).toHaveLength(1);
    expect(exported.examFollows).toHaveLength(1);
    expect(exported.customSites).toHaveLength(1);
    expect(exported.wantedSearches).toHaveLength(1);
    expect(exported.publicPages).toHaveLength(1);
    expect(exported.sceneSubmissions).toHaveLength(1);
    expect(exported.sceneFavorites).toHaveLength(1);
    expect(exported.comparisonSnapshotShares).toHaveLength(1);
    expect(exported.pluginAuthorProfile?.displayName).toBe("往返作者");
    expect(exported.pluginInstalls[0].disabledAt).toBeGreaterThan(0);
    expect(exported.pluginReviews[0].authorReply).toBe("作者回复往返");
    expect(exported.pluginReviewHelpfulVotes).toHaveLength(1);
    expect(JSON.stringify(exported)).not.toContain("cipher-roundtrip-secret");
    expect(JSON.stringify(exported)).not.toContain("cipher-vault-rt");
  });

  it("注销 A 后导入 B：逐域恢复 + 未恢复字段如实申报", async () => {
    const del = await call("DELETE", "/api/me", A, { confirm: "DELETE" });
    expect(del.statusCode).toBe(200);

    const res = await call("POST", "/api/me/import", B, exported);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);

    // 恢复计数如实
    expect(body.watchImported).toBe(1);
    expect(body.examFollowsImported).toBe(1);
    expect(body.customSitesImported).toBe(1);
    expect(body.wantedSearchesImported).toBe(1);
    expect(body.publicPagesImported).toBe(1);
    expect(body.sceneSubmissionsImported).toBe(1);
    expect(body.sceneFavoritesImported).toBe(1);
    expect(body.snapshotsImported).toBe(1);
    expect(body.snapshotSharesImported).toBe(1);
    expect(body.sitePricesImported).toBe(1);
    expect(body.installsImported).toBe(1);
    expect(body.votesImported).toBe(1);
    expect(body.authorProfileRestored).toBe(true);
    expect(body.workspacesRestored).toBe(1);
    expect(body.crdtRestored).toBe(true);
    expect(body.llmConfigRestored).toBe(true);
    expect(body.llmConfigNeedsKey).toBe(true);

    // 未恢复的必须申报：派生画像、事件聚合、账号行、金库密文
    expect(body.ignoredFields).toContain("profile");
    expect(body.ignoredFields).toContain("eventsSummary");
    expect(body.ignoredFields).toContain("user");
    expect(body.ignoredFields).toContain("vault");

    const repo = ctx.repo;
    const favs = await repo.listFavorites(B);
    expect(favs).toHaveLength(1);
    expect(favs[0]?.note).toBe("往返备注");
    expect(favs[0]?.tags).toEqual(["往返", "标签"]);
    const folders = await repo.listFavoriteFolders(B);
    expect(folders.map((f) => f.name)).toContain("往返夹");
    expect(favs[0]?.folderId).toBe(folders.find((f) => f.name === "往返夹")?.id);

    const watch = await repo.listWatchEntries(B);
    expect(watch[0]?.episode).toBe(5);
    const exams = await repo.listExamFollows(B);
    expect(exams[0]?.checked).toEqual(["报名", "缴费"]);
    expect((await repo.listCustomSites(B))[0]?.title).toBe("往返自定义");
    expect((await repo.listWantedSearches(B))[0]?.query).toBe("往返待找");

    const page = await repo.getPublishedPublicPageBySlug("roundtrip-page");
    expect(page?.ownerIdentity).toBe(B);
    expect(page?.folderId).toBe(folders.find((f) => f.name === "往返夹")?.id);

    const subRows = await repo.raw("SELECT title, steps FROM scene_submissions WHERE identity = ?", [B]);
    expect(subRows).toHaveLength(1);
    expect(JSON.parse(String(subRows[0]?.steps))).toEqual(["步一", "步二"]);
    const sceneFav = await repo.raw("SELECT scene_id FROM scene_favorites WHERE identity = ?", [B]);
    expect(sceneFav.map((r) => String(r.scene_id))).toEqual(["scene-rt"]);

    const snaps = await repo.listComparisonSnapshotsByOwner(B);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]?.id).toBe(snapshotId);
    const share = await repo.getPublishedComparisonSnapshotShareBySlug("roundtrip-share");
    expect(share?.ownerIdentity).toBe(B);
    expect(share?.snapshotId).toBe(snapshotId);

    const price = await repo.getSitePrice(B, siteId);
    expect(price?.amountMinor).toBe(2999);
    expect(price?.period).toBe("yearly");

    const installs = await repo.listPluginInstallsByIdentity(B);
    expect(installs).toHaveLength(1);
    expect(installs[0]?.install.disabledAt).toBeGreaterThan(0);
    const stars = await repo.raw("SELECT COUNT(*) AS c FROM plugin_stars WHERE identity = ?", [B]);
    expect(Number(stars[0]?.c)).toBe(1);
    const reviews = await repo.raw("SELECT content, helpful_count, author_reply FROM plugin_reviews WHERE identity = ?", [B]);
    expect(reviews).toHaveLength(1);
    expect(String(reviews[0]?.content)).toBe("正文");
    // 互动数据不伪造：别人的票与作者回复不随导入复活
    expect(Number(reviews[0]?.helpful_count)).toBe(0);
    expect(reviews[0]?.author_reply).toBeNull();
    // B 自己投出的票恢复了
    const myVotes = await repo.raw("SELECT COUNT(*) AS c FROM plugin_review_helpful_votes WHERE identity = ?", [B]);
    expect(Number(myVotes[0]?.c)).toBe(1);

    const { pluginOwnerKey } = await import("@navhub/store");
    const profile = await repo.getPluginAuthorProfile(pluginOwnerKey(B));
    expect(profile?.displayName).toBe("往返作者");

    const ws = await repo.getWorkspaceBlob("workspaces:" + B);
    expect(ws?.payload).toContain("ws-rt");
    const crdt = await repo.getUserVault("crdt:" + B);
    expect(crdt?.payload).toContain("op-rt");

    const llm = await repo.getUserLlmConfig(B);
    expect(llm?.provider.model).toBe("roundtrip-model");
    expect(llm?.provider.apiKeyEnc).toBeUndefined();
    expect((await repo.getUserSettings(B)).personalizationEnabled).toBe(false);
    const history = await repo.listSearchHistory(B, 10);
    expect(history.map((h) => h.query)).toContain("往返搜索");
  });

  it("重复导入幂等：不重复造数，跳过如实计数", async () => {
    const res = await call("POST", "/api/me/import", B, exported);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.favoritesImported).toBe(0);
    expect(body.installsImported).toBe(0);
    expect(body.installsSkippedDuplicate).toBe(1);
    expect(body.snapshotsImported).toBe(0);
    expect(body.snapshotsSkippedDuplicate).toBe(1);
    expect(body.publicPagesImported).toBe(0);
    expect(await ctx.repo.listFavorites(B)).toHaveLength(1);
    expect(await ctx.repo.listComparisonSnapshotsByOwner(B)).toHaveLength(1);
  });

  it("备份含未上架插件的安装记录：计数跳过不整单 500", async () => {
    const pending = await ctx.repo.createPlugin({
      manifest: manifestOf({
        manifestVersion: 1,
        kind: "theme",
        name: "未上架主题",
        version: "1.0.0",
        payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
      }),
    });
    const res = await call("POST", "/api/me/import", B, {
      schemaVersion: 2,
      pluginInstalls: [{ slug: pending.slug, version: "1.0.0" }],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().installsSkippedMissing).toBe(1);
    expect(res.json().installsImported).toBe(0);
  });

  it("备份里的未知字段显式申报，不静默剥离", async () => {
    const res = await call("POST", "/api/me/import", B, { ...exported, mysteryField: { x: 1 } });
    expect(res.statusCode).toBe(200);
    expect(res.json().ignoredFields).toContain("mysteryField");
  });

  it("目标已有更新数据时 workspaces/crdt 按 updated_at 决胜负，不无条件覆盖", async () => {
    const repo = ctx.repo;
    await repo.saveWorkspaceBlob("workspaces:" + B, JSON.stringify([{ id: "ws-newer", name: "新台" }]));
    await repo.saveUserVault("crdt:" + B, JSON.stringify({ ops: ["op-newer"] }));
    const res = await call("POST", "/api/me/import", B, exported);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.workspacesSkippedNewer).toBe(1);
    expect(body.crdtRestored).toBe(false);
    const ws = await repo.getWorkspaceBlob("workspaces:" + B);
    expect(ws?.payload).toContain("ws-newer");
    const crdt = await repo.getUserVault("crdt:" + B);
    expect(crdt?.payload).toContain("op-newer");
  });
});
