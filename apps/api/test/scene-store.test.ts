/**
 * 场景收藏 / AI 生成清单：建表 + 服务层往返（SQLite 真库，不用 mock）。
 *
 * 这两张表只服务「轻量可重建」数据，重点是幂等（重复收藏不炸、重复保存
 * 各拿独立 id）与坏数据兜底（steps 不是合法 JSON 时不返回半截清单）。
 */
import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { migrateSceneFavorites } from "../../../packages/store/src/migrations/scene-favorites";
import { migrateSceneGenerated } from "../../../packages/store/src/migrations/scene-generated";
import {
  addSceneFavorite,
  listSceneFavorites,
  MAX_SCENE_FAVORITES_PER_IDENTITY,
  removeSceneFavorite,
} from "../src/scene-favorites";
import { getGeneratedScene, saveGeneratedScene } from "../src/scene-generated";

function repoWith(sqlite: Database.Database) {
  return { db: { dialect: "sqlite", sqlite } } as never;
}

describe("scene favorites store", () => {
  it("add 幂等、list 去重、remove 只删指定场景", async () => {
    const sqlite = new Database(":memory:");
    await migrateSceneFavorites({ dialect: "sqlite", sqlite });
    const repo = repoWith(sqlite);
    await addSceneFavorite(repo, "user:a", "make-ppt");
    await addSceneFavorite(repo, "user:a", "make-ppt");
    await addSceneFavorite(repo, "user:a", "write-novel");
    await addSceneFavorite(repo, "user:b", "make-ppt");

    expect(await listSceneFavorites(repo, "user:a")).toEqual(["write-novel", "make-ppt"]);
    expect(await listSceneFavorites(repo, "user:b")).toEqual(["make-ppt"]);

    await removeSceneFavorite(repo, "user:a", "make-ppt");
    expect(await listSceneFavorites(repo, "user:a")).toEqual(["write-novel"]);
    expect(await listSceneFavorites(repo, "user:b")).toEqual(["make-ppt"]);
    sqlite.close();
  });

  it("达单身份上限后新增被拒、已收藏幂等重加不受限、其他身份不受影响", async () => {
    const sqlite = new Database(":memory:");
    await migrateSceneFavorites({ dialect: "sqlite", sqlite });
    const repo = repoWith(sqlite);
    const insert = sqlite.prepare(
      "INSERT INTO scene_favorites (identity, scene_id, created_at) VALUES (?, ?, ?)",
    );
    for (let i = 0; i < MAX_SCENE_FAVORITES_PER_IDENTITY; i++) {
      insert.run("user:full", `scene-${i}`, i + 1);
    }
    expect(await addSceneFavorite(repo, "user:full", "scene-new")).toBe(false);
    expect(await listSceneFavorites(repo, "user:full")).toHaveLength(MAX_SCENE_FAVORITES_PER_IDENTITY);
    expect(await addSceneFavorite(repo, "user:full", "scene-0")).toBe(true);
    expect(await addSceneFavorite(repo, "user:other", "scene-new")).toBe(true);
    sqlite.close();
  });
});

describe("scene generated store", () => {
  const plan = {
    title: "给猫做生日海报",
    description: "找模板、做图、导出",
    steps: [
      { label: "第一步：找模板", queries: ["海报模板"] },
      { label: "第二步：做图", queries: ["在线设计", "海报制作"] },
    ],
  };

  it("保存后可读回同一份计划，且每次保存拿新 id", async () => {
    const sqlite = new Database(":memory:");
    await migrateSceneGenerated({ dialect: "sqlite", sqlite });
    const repo = repoWith(sqlite);
    const first = await saveGeneratedScene(repo, { query: "给猫做生日海报", plan, mode: "ai", createdBy: "user:a" });
    const second = await saveGeneratedScene(repo, { query: "给猫做生日海报", plan, mode: "ai" });
    expect(first).toMatch(/^gen-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);

    const stored = await getGeneratedScene(repo, first);
    expect(stored?.plan).toEqual(plan);
    expect(stored?.mode).toBe("ai");
    expect(stored?.query).toBe("给猫做生日海报");
    sqlite.close();
  });

  it("坏 steps 不返回半截清单", async () => {
    const sqlite = new Database(":memory:");
    await migrateSceneGenerated({ dialect: "sqlite", sqlite });
    const repo = repoWith(sqlite);
    sqlite
      .prepare(
        `INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("gen-broken0001", "x", "t", "d", "{not json", "ai", null, Date.now());
    expect(await getGeneratedScene(repo, "gen-broken0001")).toBeNull();
    expect(await getGeneratedScene(repo, "gen-missing0001")).toBeNull();
    sqlite.close();
  });
});
