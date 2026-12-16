/**
 * 巨石文件冻结守卫（ARCH-07 止血，R3-47）。
 *
 * 背景：`packages/store/src/repository.ts` 自二轮以来又 +18 行（2,901 → 2,919），
 * 与 `repository/` 分文件目录同名并存；另有 5 个文件在 2,090–3,164 行之间继续长。
 * 行数棘轮（file-line-ratchet-baseline.json）暂未接线，越线全程静默——本守卫先把
 * 增长最快的 6 个文件冻在当前行数上，新增代码请拆分到同名目录或新文件。
 *
 * 上限 = 2026-12-08 main 实测行数（wc -l 口径，与 gen-file-index.mjs 的 lineCount
 * 同口径）。只许收紧；放宽须在提交说明里写清理由并同批更新本表。
 * 注意：apps/web 的 navigation-content.tsx 是 vendor 生成的镜像，不单冻，
 * 冻 overlay 源文件即冻住它。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FROZEN = [
  { file: "packages/store/src/repository.ts", lines: 2919 },
  { file: "packages/store/src/repository/plugins.ts", lines: 3164 },
  { file: "packages/store/src/repository/sites.ts", lines: 2148 },
  { file: "apps/api/src/jobs.ts", lines: 2818 },
  { file: "apps/web-overlay/src/components/navigation-content.tsx", lines: 2724 },
  { file: "apps/web-overlay/src/components/navigation-category-section.tsx", lines: 2090 },
] as const;

function lineCount(rel: string): number {
  const text = readFileSync(join(ROOT, rel), "utf8");
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

describe("巨石文件冻结（ARCH-07）", () => {
  for (const { file, lines } of FROZEN) {
    it(`${file} 不超过 ${lines} 行`, () => {
      expect(lineCount(file)).toBeLessThanOrEqual(lines);
    });
  }
});


// ── 2026-12-16 C 项：gen-file-index.mjs 去运行时间戳/确定性输出 ──
// 旧实现第 74 行写 `> 生成时间：${new Date().toISOString()}`，两份并行会话
// 各自重生成时语义一样也会在这一行冲突（21cbd6c3f 实测三份生成物全 CONFLICT）。
// 把守卫折叠进本文件（而非新建 .test.ts），避免新增受跟踪测试文件使 metrics.testFiles
// 漂移、连带重出 docs/metrics.json 撞上文档工程师在途改动。
let genDir: string;
const GEN = join(ROOT, "scripts/gen-file-index.mjs");
function ggit(args: string[]) {
  execFileSync("git", args, { cwd: genDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function gwrite(rel: string, text: string) {
  const f = join(genDir, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, text, "utf8");
}
function grun(args: string[] = []) {
  try {
    const out = execFileSync(process.execPath, [join(genDir, "scripts/gen-file-index.mjs"), ...args], {
      cwd: genDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}
const gread = () => readFileSync(join(genDir, "docs/CODEBASE_FILE_INDEX.md"), "utf8");
const gsleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  genDir = mkdtempSync(join(tmpdir(), "gen-file-index-guard-"));
  mkdirSync(join(genDir, "scripts"), { recursive: true });
  copyFileSync(GEN, join(genDir, "scripts/gen-file-index.mjs"));
  gwrite("apps/web-overlay/package.json", JSON.stringify({ dependencies: { next: "16.5.1", react: "19.3.1" } }));
  gwrite("apps/api/src/server.ts", "await app.register(fooRoutes);\n");
  gwrite("docs/metrics.json", JSON.stringify({ tables: 96 }));
  gwrite("readme.txt", "hello\n");
  ggit(["init", "-q"]);
  ggit(["add", "-A"]);
});
afterAll(() => { rmSync(genDir, { recursive: true, force: true }); });

describe("gen-file-index 确定性（去运行时间戳）", () => {
  it("同一输入连续两次生成（相隔 >1s）输出逐字节一致", async () => {
    expect(grun().status).toBe(0);
    const first = gread();
    await gsleep(1200);
    expect(grun().status).toBe(0);
    expect(gread()).toBe(first);
  });
  it("输出不含运行期 ISO 时间戳（旧的 生成时间:YYYY-…Z 行必须消失）", () => {
    expect(grun().status).toBe(0);
    const text = gread();
    expect(text).not.toMatch(/生成时间：\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  });
  it("--check 重生成后绿；手改索引行数后红，再重生成恢复绿", () => {
    expect(grun().status).toBe(0);
    expect(grun(["--check"]).status).toBe(0);
    const before = gread();
    expect(before).toContain("| `readme.txt` | 1 |");
    writeFileSync(join(genDir, "docs/CODEBASE_FILE_INDEX.md"),
      before.replace("| `readme.txt` | 1 |", "| `readme.txt` | 999 |"), "utf8");
    expect(grun(["--check"]).status).toBe(1);
    expect(grun().status).toBe(0);
    expect(grun(["--check"]).status).toBe(0);
  });
});
