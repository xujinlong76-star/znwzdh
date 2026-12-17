/**
 * docs/metrics 生成器（scripts/gen-docs-metrics.mjs）的判红自测。
 *
 * 2026-12-03 深研 M-14/M-15 的两个真实旧错在这里回放：
 *   1. testFiles 按磁盘计数随 vendor 状态漂移（干净检出 1,345 vs vendor 后 3,343），
 *      干净检出触发「>10% 回退」假红 —— 修复后只数 git 已跟踪文件，
 *      未跟踪的镜像测试（apps/web/test）不得改变计数；
 *   2. 结构性数字漂移（tables 55→59）未同步生成物 —— --check 必须判红；
 *   3. 规模数字真实回退 >10%（测试文件被删）—— --check 必须判红。
 * 每个方向都用临时 git 仓库派生夹具，证明门禁「改坏就红、修好就绿」。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = join(REPO_ROOT, "scripts/gen-docs-metrics.mjs");

let dir: string;

function git(args: string[]) {
  execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function write(rel: string, text: string) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text, "utf8");
}

function runGen(args: string[] = []) {
  try {
    const out = execFileSync(process.execPath, [join(dir, "scripts/gen-docs-metrics.mjs"), ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function readMetrics() {
  return JSON.parse(readFileSync(join(dir, "docs/metrics.json"), "utf8"));
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "docs-metrics-test-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "docs"), { recursive: true });
  copyFileSync(GENERATOR, join(dir, "scripts/gen-docs-metrics.mjs"));
  write("packages/store/src/schema.ts", "export const a = sqliteTable('a', {});\n");
  write("packages/store/src/driver.ts", "export const DDL_SQLITE = `CREATE TABLE IF NOT EXISTS a (id TEXT);\nCREATE TABLE IF NOT EXISTS b (id TEXT);`;\n");
  write("apps/web-overlay/src/app/page.tsx", "export default function Page() { return null; }\n");
  write(".github/workflows/ci.yml", "jobs:\n  build:\n    steps:\n      - run: echo hi\n");
  write("vitest.config.ts", "// 不收集 apps/web-overlay/test\n");
  write("apps/api/test/one.test.ts", "import { it } from 'vitest';\nit('x', () => {});\n");
  write("packages/core/test/two.test.ts", "import { it } from 'vitest';\nit('y', () => {});\n");
  git(["init", "-q"]);
  git(["add", "-A"]);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("gen-docs-metrics", () => {
  it("testFiles 只数 git 已跟踪文件，未跟踪镜像测试不改变计数（M-15 旧错回放）", () => {
    expect(runGen().status).toBe(0);
    const before = readMetrics().testFiles;
    expect(before).toBe(2);
    // 模拟 vendor：apps/web/test 出现大量未跟踪镜像测试，磁盘口径会膨胀，git 口径不应动
    for (let i = 0; i < 30; i += 1) {
      write(`apps/web/test/mirror-${i}.test.ts`, "import { it } from 'vitest';\n");
    }
    expect(runGen(["--check"]).status).toBe(0);
    expect(runGen().status).toBe(0);
    expect(readMetrics().testFiles).toBe(before);
    // 清理镜像夹具，避免后续用例的 git add -A 把它们误纳入已跟踪口径
    rmSync(join(dir, "apps/web/test"), { recursive: true, force: true });
  });

  it("结构性数字漂移（tables 新增）未同步生成物时 --check 判红（M-14 旧错回放）", () => {
    // DS-07：tables 已是物理口径（driver DDL ∪ 迁移建表），只改 schema.ts 的
    // drizzle 声明不再触动 tables；夹具改为给 driver DDL 加一张表。
    expect(runGen().status).toBe(0);
    expect(readMetrics().tables).toBe(2);
    write("packages/store/src/driver.ts", "export const DDL_SQLITE = `CREATE TABLE IF NOT EXISTS a (id TEXT);\nCREATE TABLE IF NOT EXISTS b (id TEXT);\nCREATE TABLE IF NOT EXISTS c (id TEXT);`;\n");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("tables");
    // 重出生成物后恢复绿
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("tablesDrizzle 由磁盘动态枚举 packages/store/src 全部 .ts（不是硬编码只扫 schema.ts + plugin-taps-table.ts）", () => {
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(1); // 夹具仅有 schema.ts 的 a 表
    // 在子目录新增一个 drizzle 声明文件：旧硬编码只扫两个固定路径会漏掉它
    write("packages/store/src/schema-extra.ts", "export const c = sqliteTable(\"c\", {});\n");
    // 变异：新增声明后未重出索引 → --check 判红并点名 tablesDrizzle
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("tablesDrizzle");
    // 重出后恢复绿且计数包含新文件
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(2);
    expect(runGen(["--check"]).status).toBe(0);
    // 清理夹具并重出恢复原状
    rmSync(join(dir, "packages/store/src/schema-extra.ts"));
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(1);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("变异：在 packages/store/src 子目录新增 drizzle 声明文件（如 migrations/）→ tablesDrizzle 必须计入", () => {
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(1);
    write("packages/store/src/sub/deep-table.ts", "export const d = pgTable(\"d\", {});\n");
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(2);
    rmSync(join(dir, "packages/store/src/sub"), { recursive: true, force: true });
    expect(runGen().status).toBe(0);
    expect(readMetrics().tablesDrizzle).toBe(1);
  });
  it("测试文件真实回退 >10% 时 --check 判红", () => {
    for (let i = 0; i < 20; i += 1) {
      write(`apps/api/test/bulk-${i}.test.ts`, "import { it } from 'vitest';\n");
    }
    git(["add", "-A"]);
    expect(runGen().status).toBe(0);
    expect(readMetrics().testFiles).toBe(22);
    for (let i = 0; i < 20; i += 1) {
      git(["rm", "-q", "--cached", `apps/api/test/bulk-${i}.test.ts`]);
      rmSync(join(dir, `apps/api/test/bulk-${i}.test.ts`));
    }
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("testFiles");
  });
});

describe("generatedAt 确定性（C 去时间戳）", () => {
  it("两次重出 generatedAt 恒等（运行时钟已移除）", async () => {
    expect(runGen().status).toBe(0);
    const first = readMetrics().generatedAt;
    await new Promise((r) => setTimeout(r, 1100));
    expect(runGen().status).toBe(0);
    const second = readMetrics().generatedAt;
    expect(first).toBe(second);
  });
});
