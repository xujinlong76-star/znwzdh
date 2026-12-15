import { describe, expect, it } from "vitest";
import { publicPlugin } from "../src/routes/plugin-presentation.ts";

/**
 * L3 守卫（2026-12-11 全站深扫）：publicPlugin 此前剔除少数内部字段后
 * `...rest` 全量外发——原始 reviewNote（含 AI 审核 JSON 原文）随公共
 * 响应泄漏，且新增内部列会自动外泄。改为字段白名单：公共视图只带
 * 契约字段，reviewNote 原文仅 ownerView 可见（公共视图置 null 保契约）。
 */

const plugin = {
  id: "p1",
  slug: "demo",
  kind: "theme",
  name: "演示主题",
  description: "d",
  icon: null,
  tags: [],
  author: "作者",
  authorKind: null,
  ownerIdentity: "user:secret",
  ownerKey: "hash",
  license: null,
  homepage: null,
  version: "1.0.0",
  manifest: { payload: {} },
  status: "published",
  reviewNote: JSON.stringify({ score: 92, level: "safe", auditedAt: 123, internalReason: "内部推理" }),
  reviewedAt: 456,
  pendingChangelog: "待审说明",
  pendingVersion: "2.0.0",
  pendingManifest: { payload: { secret: true } },
  rejectedVersion: "1.5.0",
  rejectedManifest: { payload: {} },
  rejectedChangelog: "驳回说明",
  rejectedPrevStatus: "published",
  rejectedAt: 789,
  rejectedNote: "驳回备注",
  authorVerified: true,
  forkedFromSlug: null,
  remixCount: 2,
  source: "user",
  installCount: 10,
  starCount: 3,
  reportCount: 0,
  featured: false,
  featuredRank: 0,
  ratingAvg: 4.5,
  reviewCount: 2,
  createdAt: 1,
  updatedAt: 2,
  publishedAt: 3,
  futureInternalColumn: "不应外泄",
};

describe("publicPlugin 白名单序列化", () => {
  it("公共视图：reviewNote 原文不外泄（置 null），aiAudit 解析标签保留", () => {
    const out = publicPlugin({ ...plugin });
    expect(out.reviewNote).toBeNull();
    expect(out.aiAudit).toEqual({ score: 92, level: "safe", auditedAt: 123 });
    expect(JSON.stringify(out)).not.toContain("内部推理");
  });

  it("公共视图：未知内部列不外泄，待审/驳回字段不出现", () => {
    const out = publicPlugin({ ...plugin });
    expect(out).not.toHaveProperty("futureInternalColumn");
    expect(out).not.toHaveProperty("ownerIdentity");
    expect(out).not.toHaveProperty("pendingVersion");
    expect(out).not.toHaveProperty("pendingManifest");
    expect(out).not.toHaveProperty("rejectedNote");
    expect(out).not.toHaveProperty("rejectedManifest");
  });

  it("公共视图：契约字段齐全", () => {
    const out = publicPlugin({ ...plugin });
    for (const key of ["id", "slug", "kind", "name", "version", "manifest", "status", "installCount", "ratingAvg", "publishedAt"]) {
      expect(out).toHaveProperty(key);
    }
  });

  it("ownerView：reviewNote 原文与待审/驳回快照可见，rejectedManifest 仍剥离", () => {
    const out = publicPlugin({ ...plugin }, { ownerView: true });
    expect(out.reviewNote).toBe(plugin.reviewNote);
    expect(out.pendingVersion).toBe("2.0.0");
    expect(out.rejectedNote).toBe("驳回备注");
    expect(out).not.toHaveProperty("rejectedManifest");
    expect(out).not.toHaveProperty("futureInternalColumn");
  });
});
