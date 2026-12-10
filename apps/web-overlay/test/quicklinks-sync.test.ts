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
