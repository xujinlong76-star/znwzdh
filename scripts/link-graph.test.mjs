import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(new URL("./link-graph.mjs", import.meta.url));

async function runLinkGraph(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      timeout: 30_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

// 数值参数写错必须在任何抓取前 fatal 并点名参数：负数族下限恒 PASS 是假绿，
// NaN 把参数错误伪装成 sitemap 族丢失，裸 flag 静默顶替为 1，
// --max-urls=abc 无界抓取、--concurrency=0 分批死循环。
describe("scripts/link-graph.mjs 数值参数 fail-closed", () => {
  it.each([
    ["--from-sitemap", "--sitemap-min-site=-5"],
    ["--from-sitemap", "--sitemap-min-site=abc"],
    ["--from-sitemap", "--sitemap-min-site=2.5"],
    ["--from-sitemap", "--sitemap-min-site"],
    ["--max-urls=abc"],
    ["--concurrency=0"],
    ["--timeout=-1"],
  ])("非法参数 %j 退出 1 并点名参数", async (...args) => {
    const result = await runLinkGraph([...args, "--from-db=none", "--no-probe"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("[fatal] --");
    expect(result.stderr).toContain("不是 >=");
  });

  it("合法参数不被参数校验拦截（不可达 base 仍正常走完采集）", async () => {
    const result = await runLinkGraph([
      "--base=http://127.0.0.1:9",
      "--from-db=none",
      "--no-probe",
      "--max-urls=1",
      "--out=/tmp/link-graph-test-out.json",
    ]);
    expect(result.stderr).not.toContain("[fatal]");
    expect(result.code).toBe(0);
  });
});
