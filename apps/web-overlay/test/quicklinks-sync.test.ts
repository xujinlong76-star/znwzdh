import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mergeThreeWay } from "@/lib/favorites-sync";
import { diffFavoritesToMutations } from "@/hooks/useFavoritesSyncBridge";
import { toFavoriteSyncOp } from "@/lib/favorites-sync-adapter";
import { mergeCloudRows, type CloudFavoriteLike } from "@/lib/favorites-merge";
import type { LocalFavorite } from "@/hooks/useFavorites";

/**
 * Quicklinks 跨设备同步（前端契约扩展）：
 * quickPrefix/templateUrl 成对进 changedFields 与三方合并；
 * 云端对权威（null = 已清除），迁移旧行才允许本地填空。
 */
const GH = { quickPrefix: "gh", templateUrl: "https://github.com/search?q={q}" };

describe("三方合并：quicklink 字段", () => {
  it("本机改 quicklink、云端改备注 → 自动合并两边都保留", () => {
    const base = { title: "GitHub", url: "https://github.com/", folderId: null, note: null, tags: null, quickPrefix: null, templateUrl: null, deleted: false };
    const local = { ...base, ...GH };
    const remote = { ...base, note: "云端备注" };
    const v = mergeThreeWay(base, local, remote);
    expect(v.kind).toBe("auto_merged");
    if (v.kind === "auto_merged") {
      expect(v.merged?.quickPrefix).toBe("gh");
      expect(v.merged?.templateUrl).toBe(GH.templateUrl);
      expect(v.merged?.note).toBe("云端备注");
      expect(v.mergedFields).toContain("quickPrefix");
      expect(v.mergedFields).toContain("templateUrl");
    }
  });

  it("两边改同一模板成不同值 → 字段冲突", () => {
    const base = { title: "GitHub", url: "https://github.com/", folderId: null, note: null, tags: null, ...GH, deleted: false };
    const local = { ...base, templateUrl: "https://github.com/search?q={q}&type=code" };
    const remote = { ...base, templateUrl: "https://github.com/search?q={q}&type=repositories" };
    const v = mergeThreeWay(base, local, remote);
    expect(v.kind).toBe("conflict");
    if (v.kind === "conflict") expect(v.divergedFields).toContain("templateUrl");
  });
});

describe("快照差异 → Outbox：quicklink 变更入队", () => {
  const fav = (patch: Partial<LocalFavorite>): LocalFavorite => ({
    siteId: "a",
    title: "GitHub",
    href: "https://github.com/",
    createdAt: 1000,
    ...patch,
  });

  it("只改 quicklink 产出 mutation，changedFields 与 payload 带对", () => {
    const out = diffFavoritesToMutations([fav({})], [fav({ ...GH })], 5000);
    expect(out).toHaveLength(1);
    expect(out[0]!.changedFields).toContain("quickPrefix");
    expect(out[0]!.changedFields).toContain("templateUrl");
    expect(out[0]!.payload?.quickPrefix).toBe("gh");
    expect(out[0]!.payload?.templateUrl).toBe(GH.templateUrl);
  });

  it("清除 quicklink 产出 mutation，payload 对为 null", () => {
    const out = diffFavoritesToMutations([fav({ ...GH })], [fav({})], 5000);
    expect(out).toHaveLength(1);
    expect(out[0]!.payload?.quickPrefix).toBeNull();
    expect(out[0]!.payload?.templateUrl).toBeNull();
  });

  it("quicklink 没变不产出 mutation", () => {
    expect(diffFavoritesToMutations([fav({ ...GH })], [fav({ ...GH })], 5000)).toHaveLength(0);
  });
});

describe("Outbox → FavoriteSyncOp：quicklink 对透传", () => {
  it("update 型 mutation 带对（只改 quicklink 也走 update 不走 add 覆盖）", () => {
    const op = toFavoriteSyncOp({
      mutationId: "m1",
      itemId: "a",
      op: "upsert",
      baseRevision: 3,
      changedFields: ["quickPrefix", "templateUrl"],
      payload: { title: "GitHub", url: "https://github.com/", folderId: null, note: null, tags: null, ...GH },
      updatedAtMs: 5000,
      retryCount: 0,
    });
    expect(op?.op).toBe("update");
    expect(op?.quickPrefix).toBe("gh");
    expect(op?.templateUrl).toBe(GH.templateUrl);
  });

  it("add 型 mutation 带对", () => {
    const op = toFavoriteSyncOp({
      mutationId: "m2",
      itemId: "a",
      op: "upsert",
      baseRevision: 0,
      changedFields: ["title", "url", "folderId", "note", "tags", "quickPrefix", "templateUrl"],
      payload: { title: "GitHub", url: "https://github.com/", folderId: null, note: null, tags: null, ...GH },
      updatedAtMs: 5000,
      retryCount: 0,
    });
    expect(op?.op).toBe("add");
    expect(op?.quickPrefix).toBe("gh");
    expect(op?.templateUrl).toBe(GH.templateUrl);
  });
});

describe("云端行合并：quicklink 对权威语义", () => {
  const cloud = (patch: Partial<CloudFavoriteLike>): CloudFavoriteLike => ({
    siteId: "a",
    folderId: null,
    note: null,
    tags: null,
    createdAt: 1000,
    site: { title: "GitHub", url: "https://github.com/" },
    ...patch,
  });
  const local = (patch: Partial<LocalFavorite>): LocalFavorite => ({
    siteId: "a",
    title: "GitHub",
    href: "https://github.com/",
    createdAt: 1000,
    ...patch,
  });

  it("云端对落到本地（换设备能拿到模板）", () => {
    const merged = mergeCloudRows("a", [cloud({ ...GH })], local({}));
    expect(merged?.quickPrefix).toBe("gh");
    expect(merged?.templateUrl).toBe(GH.templateUrl);
  });

  it("云端对为 null = 已清除：同 id 本地旧对不复活", () => {
    const merged = mergeCloudRows("a", [cloud({ quickPrefix: null, templateUrl: null })], local({ ...GH }));
    expect(merged?.quickPrefix).toBeUndefined();
    expect(merged?.templateUrl).toBeUndefined();
  });

  it("半对云端行不产出半截 quicklink", () => {
    const merged = mergeCloudRows("a", [cloud({ quickPrefix: "gh", templateUrl: null })], local({}));
    expect(merged?.quickPrefix).toBeUndefined();
    expect(merged?.templateUrl).toBeUndefined();
  });

  it("旧服务端整键缺席（undefined）不洗掉本地对；显式 null 才算清除", () => {
    const merged = mergeCloudRows("a", [cloud({})], local({ ...GH }));
    expect(merged?.quickPrefix).toBe("gh");
    expect(merged?.templateUrl).toBe(GH.templateUrl);
  });
});

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("回归守卫：冲突字段展示名与 E2E 种子站标识", () => {
  it("冲突抽屉 FIELD_LABEL 覆盖 ConflictFieldKey 全部成员（含 quickPrefix/templateUrl）", () => {
    // 根因：ConflictFieldKey 新增 quickPrefix/templateUrl 后，conflict-drawer 的
    // Record<ConflictFieldKey, string> 漏两键，next build 类型检查 TS2739 致
    // ISR 抽查 / E2E 分片 3/4 / mobile-narrow 三红同源。Record 类型本应拦住，
    // 此守卫在 vitest 层先行失败，避免再靠构建期才暴露。
    const syncSrc = overlaySource("src/lib/favorites-sync.ts");
    const unionBlock = syncSrc.match(/export type ConflictFieldKey =([\s\S]*?);/)?.[1] ?? "";
    const unionKeys = [...unionBlock.matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]).sort();
    expect(unionKeys).toContain("quickPrefix");
    expect(unionKeys).toContain("templateUrl");

    const drawerSrc = overlaySource("src/components/favorites/conflict-drawer.tsx");
    const labelBlock = drawerSrc.match(/const FIELD_LABEL: Record<ConflictFieldKey, string> = \{([\s\S]*?)\n\}/)?.[1] ?? "";
    const labelKeys = [...labelBlock.matchAll(/^\s*([A-Za-z]+):/gm)].map((m) => m[1]).sort();
    expect(labelKeys).toEqual(unionKeys);
    expect(labelBlock).toContain("quickPrefix: '快捷链接前缀'");
    expect(labelBlock).toContain("templateUrl: '快捷链接模板'");
  });

  it("E2E 云端回读按本轮种子站 id 精确匹配，不取相似 URL 或唯一行兜底", () => {
    const spec = readFileSync(resolve(HERE, "..", "..", "..", "e2e", "quicklinks-sync.spec.ts"), "utf8");
    expect(spec).toContain("const siteId = await seedFavorite(a.request)");
    expect(spec).toContain("body.items?.find((i) => i.siteId === siteId)");
    expect(spec).not.toContain("startsWith(SITE_URL)");
    expect(spec).not.toContain("items.length === 1");
  });
});
