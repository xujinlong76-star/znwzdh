import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// 只读审计不得以读写方式打开 DB：路径不存在时 DatabaseSync 会先建 0 字节
// 空文件再抛「no such table」，把 DB 缺席伪装成表结构问题且残留空库；
// 必须 fail-closed 点名路径且不建文件。DB 存在时只读打开，
// 只读权限副本也应能正常读 universe。
describe("scripts/link-graph.mjs --from-db 只读打开", () => {
  it("DB 不存在时退出 1 点名路径，且不创建空文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "link-graph-db-"));
    const dbPath = join(dir, "missing.db");
    const result = await runLinkGraph([`--from-db=${dbPath}`, "--no-probe"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("[fatal] --from-db");
    expect(result.stderr).toContain(dbPath);
    expect(existsSync(dbPath)).toBe(false);
  });

  it("只读权限的 DB 副本可正常读取 universe", async () => {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = await import("node:sqlite"));
    } catch {
      return; // Node < 22 无 node:sqlite，脚本本身也会跳过 --from-db
    }
    const dir = mkdtempSync(join(tmpdir(), "link-graph-db-"));
    const dbPath = join(dir, "navhub.db");
    const db = new DatabaseSync(dbPath);
    db.exec(
      "create table sites(id text,status text,deleted_at text,enabled int);" +
        "create table collections(slug text,enabled int);" +
        "create table plugins(slug text,status text);" +
        "create table tags(id int,slug text);" +
        "create table site_tags(site_id text,tag_id int);" +
        "insert into sites values('a1','active',null,1);",
    );
    db.close();
    chmodSync(dbPath, 0o444);
    const result = await runLinkGraph([
      "--base=http://127.0.0.1:9",
      `--from-db=${dbPath}`,
      "--no-probe",
      "--max-urls=1",
      `--out=${join(dir, "out.json")}`,
    ]);
    expect(result.stderr).not.toContain("[fatal]");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("应有页面");
  });
});
