/**
 * Schema 三源一致性门禁的证伪测试（scripts/check-schema-parity.mjs，后端升级 §3.1）。
 *
 * 守卫性质：三源任意一侧漂移（漏表/漏列/alter 与 DDL 脱节/Drizzle 层漏列）
 * 都不会在开发期报错，要到 PG 线上或存量库升级才暴露——所以每条规则都要用
 * 真实源文件派生的坏夹具证明它确实会红：
 *   1. 当前真实树三源一致 → 绿（豁免清单全部在生效，无过期豁免）；
 *   2. 真实历史漂移（25935ae12 引入 categories.slug 只改 DDL+alter、schema.ts
 *      漏跟）→ 红且点名 categories.slug；
 *   3. 变异：从真实树删掉 DDL_PG 一列 → 红且只报这一处；
 *   4. 变异：schema.ts 删一列建模 → 红（Drizzle 层漏列）；
 *   5. 过期豁免（登记的差异已不存在）→ 红，防止豁免烂账；
 *   6. 源文件缺失 → rc 2（fail-closed，不把「读不了」当「没问题」）。
 *
 * 历史树夹具用 git archive 从真实提交抽取，不手写伪造的「历史」。
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-schema-parity.mjs");
const STORE_SRC = join(REPO_ROOT, "packages/store/src");
const REAL_EXEMPTIONS = join(REPO_ROOT, "scripts/schema-parity-exemptions.json");

const tmpDirs: string[] = [];

function makeTree(fromGitSha?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "schema-parity-"));
  tmpDirs.push(dir);
  const storeDst = join(dir, "packages/store/src");
  mkdirSync(join(storeDst, "migrations"), { recursive: true });
  mkdirSync(join(storeDst, "repository"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  if (fromGitSha) {
    const tar = execFileSync("git", [
      "archive", fromGitSha,
      "packages/store/src/driver.ts",
      "packages/store/src/migrate.ts",
      "packages/store/src/schema.ts",
      "packages/store/src/repository/jobs.ts",
    ], { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 });
    execFileSync("tar", ["-x", "-C", dir], { input: tar });
    try {
      const migTar = execFileSync("git", ["archive", fromGitSha, "packages/store/src/migrations"], {
        cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024,
      });
      execFileSync("tar", ["-x", "-C", dir], { input: migTar });
    } catch {
      // 该历史提交尚无 migrations/ 目录，属正常形态
    }
  } else {
    for (const f of ["driver.ts", "migrate.ts", "schema.ts"]) {
      cpSync(join(STORE_SRC, f), join(storeDst, f));
    }
    cpSync(join(STORE_SRC, "migrations"), join(storeDst, "migrations"), { recursive: true });
    cpSync(join(STORE_SRC, "repository/jobs.ts"), join(storeDst, "repository/jobs.ts"));
    // driver.ts 以模板插值引用 jobs-schema.ts 等 *-schema.ts 建表常量（P14-B/C2 搬移），
    // 守卫展开插值时要读它们；*-table.ts 是拆出去的 Drizzle 建模（P14-C2），
    // 守卫 R4 一并解析。真实树夹具须把这两类文件一并复制。
    for (const f of readdirSync(STORE_SRC).filter((x) => x.endsWith("-schema.ts") || x.endsWith("-table.ts"))) {
      cpSync(join(STORE_SRC, f), join(storeDst, f));
    }
  }
  cpSync(REAL_EXEMPTIONS, join(dir, "scripts/schema-parity-exemptions.json"));
  return dir;
}

function run(root: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, "--root", root], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

describe("check-schema-parity", () => {
  it("当前真实树三源一致 → 绿", () => {
    const r = run(REPO_ROOT);
    expect(r.status).toBe(0);
    expect(r.out).toContain("三源表/列集合一致");
  });

  it("真实历史漂移 25935ae12（categories.slug 只改 DDL+alter）→ 红且点名", () => {
    const tree = makeTree("25935ae12");
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("[R4] categories.slug");
  });

  it("变异：删 DDL_PG 一列 → 红且只报这一处", () => {
    const tree = makeTree();
    const driverPath = join(tree, "packages/store/src/driver.ts");
    const src = readFileSync(driverPath, "utf8");
    const pgStart = src.indexOf("const DDL_PG");
    const mutated = src.slice(0, pgStart)
      + src.slice(pgStart).replace("popularity_pin BOOLEAN NOT NULL DEFAULT FALSE,", "", 1);
    expect(mutated).not.toBe(src);
    writeFileSync(driverPath, mutated);
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("[R3] sites.popularity_pin");
    expect(r.out).toContain("发现 1 处未豁免差异");
  });

  it("变异：删插值来源（jobs-schema.ts）DDL_PG 一列 → 红且点名（插值展开真咬合）", () => {
    const tree = makeTree();
    const jobsSchemaPath = join(tree, "packages/store/src/jobs-schema.ts");
    const src = readFileSync(jobsSchemaPath, "utf8");
    const pgStart = src.indexOf("const JOBS_TABLE_DDL_PG");
    const mutated = src.slice(0, pgStart)
      + src.slice(pgStart).replace("  dedupe_key TEXT\n", "", 1);
    expect(mutated).not.toBe(src);
    writeFileSync(jobsSchemaPath, mutated);
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("jobs.dedupe_key");
    expect(r.out).toContain("发现 1 处未豁免差异");
  });

  it("变异：schema.ts 删一列建模 → 红（Drizzle 层漏列）", () => {
    const tree = makeTree();
    const schemaPath = join(tree, "packages/store/src/schema.ts");
    const src = readFileSync(schemaPath, "utf8");
    const mutated = src.replace('slug: text("slug"),', "", 1);
    expect(mutated).not.toBe(src);
    writeFileSync(schemaPath, mutated);
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("[R4] categories.slug");
  });

  it("变异：*-table.ts 删一列建模 → 红且点名（拆文件建模真咬合）", () => {
    const tree = makeTree();
    const tablePath = join(tree, "packages/store/src/plugin-taps-table.ts");
    const src = readFileSync(tablePath, "utf8");
    const mutated = src.replace('description: text("description"),', "", 1);
    expect(mutated).not.toBe(src);
    writeFileSync(tablePath, mutated);
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("[R4] plugin_taps.description");
    expect(r.out).toContain("发现 1 处未豁免差异");
  });

  it("过期豁免（登记差异已不存在）→ 红", () => {
    const tree = makeTree();
    const exPath = join(tree, "scripts/schema-parity-exemptions.json");
    const parsed = JSON.parse(readFileSync(exPath, "utf8")) as { exemptions: unknown[] };
    parsed.exemptions.push({ rule: "R2", table: "sites", column: "no_such_column", reason: "测试用过期豁免" });
    writeFileSync(exPath, JSON.stringify(parsed));
    const r = run(tree);
    expect(r.status).toBe(1);
    expect(r.out).toContain("过期豁免");
  });

  it("源文件缺失 → rc 2（fail-closed）", () => {
    const tree = makeTree();
    rmSync(join(tree, "packages/store/src/schema.ts"));
    const r = run(tree);
    expect(r.status).toBe(2);
    expect(r.out).toContain("解析失败");
  });
});
