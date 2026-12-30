/**
 * backup.mjs / backup-pg.mjs / backup-loop.sh 脏参数 fail-closed 守卫。
 *
 * 这组脚本会轮换删除历史备份，参数脏值曾静默变义：
 *   --keep -7 被 clamp 到 1，轮换删掉除最新外全部备份且退出码 0；
 *   --keep abc/0 静默回退 35、Infinity 永不轮换；
 *   --db/--url/--docker 末尾缺值静默回退默认库/默认模式，备份错目标报成功；
 *   backup-loop 周期 env 脏值让 sleep 立即失败，while 变无间隔忙循环。
 * 脏值必须在开库/删文件前报错退出并点名参数。
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): { code: number; out: string } {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, ...env },
      timeout: 10_000,
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

const BAD_KEEP = ["-7", "0", "abc", "2.9", "Infinity", "3651", "1e3"];

describe("backup.mjs 参数校验", () => {
  const script = resolve(ROOT, "scripts", "backup.mjs");
  it.each(BAD_KEEP)("--keep %s 报错退出并点名", (v) => {
    const r = run(process.execPath, [script, "--keep", v]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("--keep");
  });
  it.each([["--db"], ["--out"], ["--keep"], ["--out", "--keep", "5"]])("缺值 %j 报错退出", (...args) => {
    const r = run(process.execPath, [script, ...args]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("缺少取值");
  });
  it("--help 正常退出", () => {
    expect(run(process.execPath, [script, "--help"]).code).toBe(0);
  });
});

describe("backup-pg.mjs 参数校验", () => {
  const script = resolve(ROOT, "scripts", "backup-pg.mjs");
  it.each(BAD_KEEP)("--keep %s 报错退出并点名", (v) => {
    const r = run(process.execPath, [script, "--keep", v]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("--keep");
  });
  it.each([["--url"], ["--out"], ["--docker"], ["--keep"]])("缺值 %j 报错退出", (...args) => {
    const r = run(process.execPath, [script, ...args]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("缺少取值");
  });
});

describe("backup-loop.sh env 校验", () => {
  const script = resolve(ROOT, "scripts", "backup-loop.sh");
  it.each([
    [{ NAVHUB_BACKUP_KEEP: "-1" }, "NAVHUB_BACKUP_KEEP"],
    [{ NAVHUB_BACKUP_KEEP: "abc" }, "NAVHUB_BACKUP_KEEP"],
    [{ NAVHUB_BACKUP_INTERVAL_SECONDS: "abc" }, "NAVHUB_BACKUP_INTERVAL_SECONDS"],
    [{ NAVHUB_BACKUP_INTERVAL_SECONDS: "0" }, "NAVHUB_BACKUP_INTERVAL_SECONDS"],
    [{ NAVHUB_BACKUP_INITIAL_DELAY_SECONDS: "-5" }, "NAVHUB_BACKUP_INITIAL_DELAY_SECONDS"],
  ])("脏 env %j 立即退出不忙循环", (env, name) => {
    const r = run("sh", [script], env);
    expect(r.code).toBe(1);
    expect(r.out).toContain(name);
  });
});
