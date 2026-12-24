/**
 * 复扫新发现守卫（2026-12-12）：
 * 1. 插件 reviewNote 是内部审核备注，匿名列表/详情（非 ownerView）不得外泄；
 *    作者/管理员视图保留，aiAudit 公开标签仍可提取。
 * 8. assets 图标缓存：未来时刻 updatedAt 判过期；原子落盘临时后缀带随机，
 *    同毫秒并发写不撞同一临时文件。
 */
import { describe, expect, it } from "vitest";
import { publicPlugin } from "../src/routes/plugin-presentation.ts";
import {
  ICON_CACHE_TTL_MS,
  ICON_FALLBACK_TTL_MS,
  iconCacheTmpSuffix,
  isFreshIconCache,
} from "../src/routes/assets.ts";

const plugin = {
  id: "p1",
  slug: "demo",
  name: "Demo",
  ownerIdentity: "github:secret-owner",
  reviewNote: JSON.stringify({ score: 92, level: "safe", auditedAt: 123, rationale: "内部研判" }),
  pendingVersion: "2.0.0",
  pendingManifest: { secret: true },
};

describe("publicPlugin reviewNote 可见性", () => {
  it("匿名（默认）视图：reviewNote 置 null 不外泄，aiAudit 标签保留", () => {
    const out = publicPlugin({ ...plugin });
    expect(out.reviewNote).toBeNull(); // 整合口径：内容剥离、契约字段置 null
    expect(JSON.stringify(out)).not.toContain("内部研判");
    expect(out.aiAudit).toEqual({ score: 92, level: "safe", auditedAt: 123 });
    expect(out).not.toHaveProperty("ownerIdentity");
  });

  it("纯文本审核备注（驳回理由）匿名同样不外泄", () => {
    const out = publicPlugin({ ...plugin, reviewNote: "描述太简短，疑似引流" });
    expect(out.reviewNote).toBeNull(); // 整合口径：内容剥离、契约字段置 null
    expect(JSON.stringify(out)).not.toContain("疑似引流");
  });

  it("ownerView（作者/管理员）：reviewNote 保留", () => {
    const out = publicPlugin({ ...plugin }, { ownerView: true });
    expect(out.reviewNote).toBe(plugin.reviewNote);
  });
});

describe("isFreshIconCache", () => {
  const now = 1_800_000_000_000;
  it("真实图标 7 天内新鲜、到期过期", () => {
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now - ICON_CACHE_TTL_MS + 1 }, now)).toBe(true);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now - ICON_CACHE_TTL_MS }, now)).toBe(false);
  });
  it("兜底 SVG 1 小时过期", () => {
    expect(isFreshIconCache({ contentType: "image/svg+xml", updatedAt: now - ICON_FALLBACK_TTL_MS + 1 }, now)).toBe(true);
    expect(isFreshIconCache({ contentType: "image/svg+xml", updatedAt: now - ICON_FALLBACK_TTL_MS }, now)).toBe(false);
  });
  it("未来时刻判过期（时钟回拨/伪造 meta 不得永鲜）", () => {
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now + 1 }, now)).toBe(false);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now + 365 * 24 * 3600 * 1000 }, now)).toBe(false);
  });
  it("缺失/非法 updatedAt 判过期", () => {
    expect(isFreshIconCache({ contentType: "image/png" }, now)).toBe(false);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: "x" }, now)).toBe(false);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: Number.NaN }, now)).toBe(false);
  });
});

describe("iconCacheTmpSuffix", () => {
  it("同毫秒多次生成互不相同（带随机熵）", () => {
    const suffixes = new Set(Array.from({ length: 200 }, () => iconCacheTmpSuffix()));
    expect(suffixes.size).toBe(200);
    for (const s of suffixes) expect(s.startsWith(".tmp-")).toBe(true);
  });
});
