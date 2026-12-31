/**
 * 首页 flight 预算守卫自测（scripts/lib/html-flight.mjs + html-budget --file）。
 *
 * 2026-12-03 首页分片（P0-1）：全量直出时 flight 约 2.9MB（实况量测
 * home-before.html：flightBytes 2,902,081），分片后只剩首屏分类 +
 * 轻量索引。守卫必须在旧全量形态上判红（R7），在分片形态上判绿。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS lib，无类型声明
import { flightWithinBudget, measureFlightBytes } from "./lib/html-flight.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function flightChunk(payload: string): string {
  return `<script>self.__next_f.push([1,${JSON.stringify(payload)}])</script>`;
}

describe("measureFlightBytes", () => {
  it("数全部 flight 块的解转义字节", () => {
    const html = `<html>${flightChunk('{"a":1}')}${flightChunk("中文载荷")}</html>`;
    const { bytes, chunks } = measureFlightBytes(html);
    expect(chunks).toBe(2);
    expect(bytes).toBe(Buffer.byteLength('{"a":1}', "utf8") + Buffer.byteLength("中文载荷", "utf8"));
  });

  it("载荷内含 \"]) 字面量时不截断", () => {
    const payload = 'x"])y\\"z';
    const { bytes, chunks } = measureFlightBytes(flightChunk(payload));
    expect(chunks).toBe(1);
    expect(bytes).toBe(Buffer.byteLength(payload, "utf8"));
  });

  it("无 flight 时为 0", () => {
    expect(measureFlightBytes("<html></html>")).toEqual({ bytes: 0, chunks: 0 });
  });
});

describe("flightWithinBudget（R7 旧错回放）", () => {
  it("全量直出形态（flight 2.9MB 量级）判红", () => {
    const full = flightChunk("x".repeat(2_900_000));
    const r = flightWithinBudget(full, 1536);
    expect(r.ok).toBe(false);
    expect(r.bytes).toBeGreaterThan(1024 * 1024);
  });

  it("分片形态（首屏分类 + 索引，flight 数百 KB）判绿", () => {
    const sharded = flightChunk("x".repeat(600_000));
    expect(flightWithinBudget(sharded, 1536).ok).toBe(true);
  });
});

describe("html-budget --file CLI", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "html-budget-test-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(file: string, extra: string[] = [], env: Record<string, string> = {}) {
    try {
      const out = execFileSync(
        process.execPath,
        [join(REPO_ROOT, "scripts/html-budget.mjs"), `--file=${file}`, ...extra],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } },
      );
      return { status: 0, out };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  }

  it("旧全量首页文件 ⇒ exit 1 且点名 flight 超预算", () => {
    const f = join(dir, "full.html");
    writeFileSync(f, `<html>${flightChunk("x".repeat(2_900_000))}</html>`);
    const r = run(f, ["--max-kb=8192"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("flight 超预算");
  });

  it("分片首页文件 ⇒ exit 0", () => {
    const f = join(dir, "sharded.html");
    writeFileSync(f, `<html>${flightChunk("x".repeat(600_000))}</html>`);
    const r = run(f);
    expect(r.status).toBe(0);
    expect(r.out).toContain("flight 载荷");
  });

  it("文件不存在 ⇒ exit 1 不静默放行", () => {
    expect(run(join(dir, "nope.html")).status).toBe(1);
  });

  // 2026-12-12 首页截断事故：响应 200 但恰好截在 1,572,864 B、无 </html>，
  // 只看状态码/体积的巡检全绿。完整性必须独立判红（R7：截断形态回放）。
  it("截断 HTML（无 </html>）⇒ exit 1 且点名不完整，哪怕体积在预算内", () => {
    const f = join(dir, "truncated.html");
    writeFileSync(f, `<html><body>${"x".repeat(100_000)}`);
    const r = run(f);
    expect(r.status).toBe(1);
    expect(r.out).toContain("</html>");
  });

  it("完整 HTML（</html> 结尾，允许尾随空白）⇒ exit 0", () => {
    const f = join(dir, "complete.html");
    writeFileSync(f, `<html><body>ok</body></html>\n`);
    expect(run(f).status).toBe(0);
  });

  // 2026-12-31 实测假绿：--flight-max-kb=Infinity 时 bytes <= Infinity 恒真，
  // 2.9MB flight 也 exit 0；env HOME_FLIGHT_BUDGET_KB=Infinity 同样绕过。
  // maxKb/minSites 已校验有限正数，flight 预算与超时此前漏检。
  it("flight 预算脏值（Infinity/NaN/负数/空）⇒ exit 1 点名参数，不假绿", () => {
    const f = join(dir, "full2.html");
    writeFileSync(f, `<html>${flightChunk("x".repeat(2_900_000))}</html>`);
    for (const bad of ["Infinity", "abc", "-1", ""]) {
      const r = run(f, ["--max-kb=8192", `--flight-max-kb=${bad}`]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("--flight-max-kb 必须是正数");
    }
    const envRun = run(f, ["--max-kb=8192"], { HOME_FLIGHT_BUDGET_KB: "Infinity" });
    expect(envRun.status).toBe(1);
    expect(envRun.out).toContain("--flight-max-kb 必须是正数");
  });

  it("超时 env 脏值（Infinity/NaN/负数）⇒ exit 1 点名参数", () => {
    const f = join(dir, "complete2.html");
    writeFileSync(f, `<html><body>ok</body></html>\n`);
    for (const bad of ["Infinity", "abc", "-1"]) {
      const r = run(f, [], { HTML_BUDGET_TIMEOUT_MS: bad });
      expect(r.status).toBe(1);
      expect(r.out).toContain("HTML_BUDGET_TIMEOUT_MS 必须是正数");
    }
  });
});
