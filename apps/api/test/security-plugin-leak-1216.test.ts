import { describe, expect, it } from "vitest";
import { searchPluginsSemantic } from "../src/plugins-search.ts";
import { publicPlugin, publicPluginReview } from "../src/routes/plugin-presentation.ts";

/**
 * 安全审计 2026-12-16 线C 守卫：插件公开面三处整行外发泄漏。
 * 1) 搜索/相似 toSearchItem `{...p}` 整行展开：reviewNote 原文、ownerIdentity、
 *    pending/rejected 快照匿名可批量收割（绕过 publicPlugin 白名单）。
 * 2) 作者名回退为 identity 时 author 字段公开内部身份（可能邮箱形态）。
 * 3) 公开评价列表整行外发：identity/moderationNote/moderatedBy/reportCount。
 */

const SENSITIVE = [
  "ownerIdentity",
  "pendingVersion",
  "pendingManifest",
  "pendingChangelog",
  "rejectedVersion",
  "rejectedManifest",
  "rejectedChangelog",
  "rejectedNote",
  "futureInternalColumn",
];

const record = {
  id: "p1",
  slug: "demo-pack",
  kind: "theme",
  name: "演示",
  description: "d",
  icon: null,
  tags: [],
  author: "owner@example.com",
  authorKind: "user",
  ownerIdentity: "owner@example.com",
  ownerKey: "hash",
  license: null,
  homepage: null,
  version: "1.0.0",
  manifest: { kind: "theme", tags: [], payload: {} },
  status: "published",
  reviewNote: "隔离理由原文-SECRET",
  reviewedAt: 1,
  pendingVersion: "2.0.0",
  pendingManifest: { payload: { secret: true } },
  pendingChangelog: "待审",
  rejectedVersion: "1.5.0",
  rejectedManifest: { payload: {} },
  rejectedChangelog: "驳回",
  rejectedNote: "驳回备注-SECRET",
  authorVerified: false,
  forkedFromSlug: null,
  remixCount: 0,
  source: "user",
  installCount: 1,
  starCount: 0,
  reportCount: 3,
  featured: false,
  featuredRank: 0,
  ratingAvg: 0,
  reviewCount: 0,
  createdAt: 1,
  updatedAt: 2,
  publishedAt: 3,
  futureInternalColumn: "不应外泄",
};

describe("插件公开面泄漏守卫（2026-12-16）", () => {
  it("搜索结果走白名单：内部字段不外泄、reviewNote 置 null、summary 保留", async () => {
    const ctx = {
      repo: { listPlugins: async () => ({ items: [{ ...record }], total: 1 }) },
      capabilities: { notes: [] },
    } as never;
    const res = await searchPluginsSemantic(ctx, { q: "" });
    const item = res.items[0] as unknown as Record<string, unknown>;
    for (const key of SENSITIVE) expect(item).not.toHaveProperty(key);
    expect(item.reviewNote).toBeNull();
    expect(JSON.stringify(item)).not.toContain("SECRET");
    expect(item.slug).toBe("demo-pack");
    expect(item.summary).toBeTruthy();
  });

  it("author 等于 ownerIdentity 时公共视图掩码为匿名作者（存量数据）", () => {
    const out = publicPlugin({ ...record });
    expect(out.author).toBe("匿名作者");
    const named = publicPlugin({ ...record, author: "真作者名" });
    expect(named.author).toBe("真作者名");
  });

  it("公开评价白名单：identity 与治理字段不外泄，展示字段保留", () => {
    const out = publicPluginReview({
      id: "r1",
      pluginId: "p1",
      identity: "reviewer@example.com",
      rating: 5,
      title: "好",
      content: "内容",
      installedVersion: "1.0.0",
      status: "visible",
      reportCount: 2,
      moderationNote: "治理备注-SECRET",
      moderatedAt: 9,
      moderatedBy: "admin-1",
      authorReply: "谢谢",
      authorRepliedAt: 10,
      helpfulCount: 4,
      installedNow: true,
      helpfulByMe: false,
      createdAt: 1,
      updatedAt: 2,
      futureInternalColumn: "不应外泄",
    } as never);
    for (const key of ["identity", "status", "reportCount", "moderationNote", "moderatedAt", "moderatedBy", "futureInternalColumn"]) {
      expect(out).not.toHaveProperty(key);
    }
    expect(JSON.stringify(out)).not.toContain("SECRET");
    expect(out.rating).toBe(5);
    expect(out.authorReply).toBe("谢谢");
    expect(out.helpfulCount).toBe(4);
    expect(out.installedNow).toBe(true);
  });
});
