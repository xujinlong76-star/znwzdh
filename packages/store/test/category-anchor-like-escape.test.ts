/**
 * R16 回归：类目 anchor 里的 LIKE 通配符（% / _）必须转义。
 *
 * 复现：父类目 id 含 %（如 "a%b"，anchor 为 "a%b"），另有一个无关根类目
 * "axb"（anchor "axb"）。未转义时 `LIKE 'a%b/%'` 的 % 会命中 "axb/…"，
 * 移动/删除 "a%b" 会按错误前缀改写 "axb" 子树的 anchor，损坏类目树。
 * 修复后三处 anchor LIKE 查询（replaceAnchorPrefix / mergeCategories /
 * deleteCategory）一律 escapeLike + ESCAPE '!'，无关子树必须原样不动。
 *
 * 路由层核查结论（见修复笔记）：HTTP POST /api/categories 的
 * CategoryCreateInput 根本没有 id 字段，外部调用方指定不了 id；
 * 显式 id 只来自备份恢复 / registry 播种等仓储层调用方——所以修复点
 * 放在仓储层（纵深防御），而不是只堵路由。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

let dir: string;
let db: Db;
let repo: Repository;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-cat-like-"));
  db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "like.db") });
  repo = new Repository(db);
});

afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("R16：anchor LIKE 通配符转义", () => {
  it("移动含 % 的类目时，不改写 % 通配命中的无关子树", async () => {
    const target = await repo.createCategory({ id: "r16-target", title: "目标根" });
    const wild = await repo.createCategory({ id: "a%b", title: "通配符父" });
    const wildChild = await repo.createCategory({ id: "a%b-c1", title: "通配符子", parentId: wild.id });
    const lookalike = await repo.createCategory({ id: "axb", title: "形似根" });
    const lookalikeChild = await repo.createCategory({ id: "axb-c1", title: "形似子", parentId: lookalike.id });

    expect(wildChild.anchor).toBe("a%b/a%b-c1");
    expect(lookalikeChild.anchor).toBe("axb/axb-c1");

    await repo.moveCategory(wild.id, target.id);

    expect((await repo.getCategory(wildChild.id))?.anchor).toBe("r16-target/a%b/a%b-c1");
    // 未转义时这条会被改成 r16-target/a%b/axb-c1（按错误前缀改写）
    expect((await repo.getCategory(lookalikeChild.id))?.anchor).toBe("axb/axb-c1");
    expect((await repo.getCategory(lookalike.id))?.anchor).toBe("axb");
  });

  it("删除含 _ 的根类目时，不提升 _ 通配命中的无关子树", async () => {
    const wild = await repo.createCategory({ id: "x_y", title: "下划线父" });
    const wildChild = await repo.createCategory({ id: "x_y-c1", title: "下划线子", parentId: wild.id });
    const lookalike = await repo.createCategory({ id: "xay", title: "形似根2" });
    const lookalikeChild = await repo.createCategory({ id: "xay-c1", title: "形似子2", parentId: lookalike.id });

    await repo.deleteCategory(wild.id);

    // 下划线子的 anchor 应去掉 "x_y/" 这一级，挂到根
    expect((await repo.getCategory(wildChild.id))?.anchor).toBe("x_y-c1");
    // 未转义时 LIKE 'x_y/%' 的 _ 会命中 "xay/…"，形似子会被错误提升
    expect((await repo.getCategory(lookalikeChild.id))?.anchor).toBe("xay/xay-c1");
  });

  it("合并含 % 的类目时，子树判定不把通配命中算成后代", async () => {
    const wild = await repo.createCategory({ id: "m%n", title: "合并源" });
    await repo.createCategory({ id: "m%n-c1", title: "合并源子", parentId: wild.id });
    // 形似子树：未转义时 LIKE 'm%n/%' 的 % 会命中 "mxn/mxn-c1"，把它误删
    const lookalike = await repo.createCategory({ id: "mxn", title: "形似目标" });
    const lookalikeChild = await repo.createCategory({ id: "mxn-c1", title: "形似子3", parentId: lookalike.id });
    const target = await repo.createCategory({ id: "m-target", title: "合并目标" });

    const result = await repo.mergeCategories(wild.id, target.id);
    expect(result.removedCategories).toBe(2); // 只删源 + 源子，不多删形似子树
    expect((await repo.getCategory(lookalikeChild.id))?.anchor).toBe("mxn/mxn-c1");
    expect(await repo.getCategory(wild.id)).toBeNull();
  });
});
