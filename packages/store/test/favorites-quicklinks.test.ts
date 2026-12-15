import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * Quicklinks 跨设备同步（契约扩展）：quick_prefix / template_url 成对落库。
 * add = 全量覆盖对；update 任一字段出现即按对结算（未传侧取现值、null 清对）；
 * 非法对收敛为双 null（不让一条脏数据卡死整批同步，与 tags 归一同口径）。
 */
describe("收藏 Quicklinks：同步落库", () => {
  let db: Db;
  let repo: Repository;
  const user = "github:u-quicklinks";
  const T0 = Date.now() - 120_000;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("add 携带 quicklink 对落库（前缀归一：去 !、小写）", async () => {
    await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "site-q-1", quickPrefix: "!GH", templateUrl: "https://github.com/search?q={q}", at: T0 + 1000 },
    ]);
    const fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBe("gh");
    expect(fav.templateUrl).toBe("https://github.com/search?q={q}");
  });

  it("增量拉取带回 quicklink 对（另一台设备能拿到）", async () => {
    const slice = await repo.listFavoritesSince(user, 0);
    const fav = slice.items.find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBe("gh");
    expect(fav.templateUrl).toBe("https://github.com/search?q={q}");
  });

  it("update 只改前缀：模板保留；templateUrl=null 清除整对", async () => {
    await repo.applyFavoriteOps(user, [
      { op: "update", siteId: "site-q-1", quickPrefix: "hub", at: T0 + 2000 },
    ]);
    let fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBe("hub");
    expect(fav.templateUrl).toBe("https://github.com/search?q={q}");

    await repo.applyFavoriteOps(user, [
      { op: "update", siteId: "site-q-1", templateUrl: null, at: T0 + 3000 },
    ]);
    fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBeNull();
    expect(fav.templateUrl).toBeNull();
  });

  it("update 未传 quicklink 字段：对保持原值；旧 at 不覆盖新对（LWW）", async () => {
    await repo.applyFavoriteOps(user, [
      { op: "update", siteId: "site-q-1", quickPrefix: "gh", templateUrl: "https://github.com/search?q={q}", at: T0 + 4000 },
    ]);
    await repo.applyFavoriteOps(user, [{ op: "update", siteId: "site-q-1", note: "只改备注", at: T0 + 5000 }]);
    let fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBe("gh");

    await repo.applyFavoriteOps(user, [
      { op: "update", siteId: "site-q-1", quickPrefix: "old", templateUrl: "https://old.example/?q={q}", at: T0 + 4999 },
    ]);
    fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBe("gh");
  });

  it("非法对收敛双 null 且整批不失败（{q} 在域名 / javascript: / 半对）", async () => {
    const r = await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "site-q-2", quickPrefix: "evil", templateUrl: "https://{q}.example.com/", at: T0 + 6000 },
      { op: "add", siteId: "site-q-3", quickPrefix: "js", templateUrl: "javascript:alert({q})", at: T0 + 6001 },
      { op: "add", siteId: "site-q-4", quickPrefix: "half", at: T0 + 6002 },
    ]);
    expect(r.applied).toBe(3);
    const favs = await repo.listFavorites(user);
    for (const id of ["site-q-2", "site-q-3", "site-q-4"]) {
      const fav = favs.find((f) => f.siteId === id)!;
      expect(fav.quickPrefix).toBeNull();
      expect(fav.templateUrl).toBeNull();
    }
  });

  it("add 全量覆盖：重加不带对 = 清除旧对", async () => {
    await repo.applyFavoriteOps(user, [{ op: "add", siteId: "site-q-1", note: "重加", at: T0 + 7000 }]);
    const fav = (await repo.listFavorites(user)).find((f) => f.siteId === "site-q-1")!;
    expect(fav.quickPrefix).toBeNull();
    expect(fav.templateUrl).toBeNull();
  });

  it("addFavorite / updateFavorite（REST 通道）支持对", async () => {
    const added = await repo.addFavorite({
      userId: user,
      siteId: "site-q-5",
      quickPrefix: "mdn",
      templateUrl: "https://developer.mozilla.org/search?q={q}",
    });
    expect(added.favorite.quickPrefix).toBe("mdn");
    expect(added.favorite.templateUrl).toBe("https://developer.mozilla.org/search?q={q}");

    const r1 = await repo.updateFavorite(user, "site-q-5", { quickPrefix: "docs" });
    expect(r1.ok && r1.favorite.quickPrefix).toBe("docs");
    expect(r1.ok && r1.favorite.templateUrl).toBe("https://developer.mozilla.org/search?q={q}");

    const r2 = await repo.updateFavorite(user, "site-q-5", { templateUrl: null });
    expect(r2.ok && r2.favorite.quickPrefix).toBeNull();
    expect(r2.ok && r2.favorite.templateUrl).toBeNull();
  });
});
