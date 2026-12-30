/**
 * `scripts/backup-freshness.mjs` 假成功守卫。
 *
 * 备份静默失败告警脚本本身不得假成功：
 *   1. 0 字节文件/同名目录冒充最新备份，顶掉真实旧备份掩盖超龄；
 *   2. `--max-age-hours Infinity/1e999` 得 Infinity，永不判超龄；
 *   3. 未来 mtime 无下限判 fresh，把告警推迟；
 *   4. 参数缺值/断链 symlink 崩栈而非结构化退出。
 *
 * 全部用例只在临时目录造文件，不碰真实备份。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(process.cwd(), "scripts", "backup-freshness.mjs");
const dirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "backup-freshness-"));
  dirs.push(dir);
  return dir;
}

function put(dir: string, name: string, content: string, ageHours: number): void {
  const p = join(dir, name);
  writeFileSync(p, content);
  const t = new Date(Date.now() - ageHours * 3_600_000);
  utimesSync(p, t, t);
}

function run(args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("空文件/目录不冒充备份", () => {
  it("0 字节最新 + 有效旧备份（未超龄）→ 选旧备份判 fresh", () => {
    const dir = makeDir();
    put(dir, "navhub-old.db", "real-backup", 10);
    put(dir, "navhub-new.db", "", 0);
    const { code, out } = run(["--dir", dir]);
    expect(code).toBe(0);
    expect(out).toContain('"latest":"navhub-old.db"');
  });

  it("只有 0 字节 → 退出 1 backup_empty_or_invalid", () => {
    const dir = makeDir();
    put(dir, "navhub-empty.db", "", 0);
    const { code, out } = run(["--dir", dir]);
    expect(code).toBe(1);
    expect(out).toContain("backup_empty_or_invalid");
  });

  it("同名目录不算备份 → 退出 1", () => {
    const dir = makeDir();
    mkdirSync(join(dir, "navhub-dir.db"));
    const { code, out } = run(["--dir", dir]);
    expect(code).toBe(1);
    expect(out).toContain("backup_empty_or_invalid");
  });

  it("断链 symlink 不崩栈 → 退出 1 结构化事件", () => {
    const dir = makeDir();
    symlinkSync(join(dir, "no-such-target"), join(dir, "navhub-broken.db"));
    const { code, out } = run(["--dir", dir]);
    expect(code).toBe(1);
    expect(out).toContain("backup_freshness_failed");
  });
});

describe("--max-age-hours 脏值 fail-closed", () => {
  it.each(["Infinity", "1e999", "NaN", "abc", "0", "-5"])("%s → 退出 2 点名参数", (v) => {
    const dir = makeDir();
    put(dir, "navhub-a.db", "x", 1);
    const { code, out } = run(["--dir", dir, "--max-age-hours", v]);
    expect(code).toBe(2);
    expect(out).toContain("--max-age-hours");
  });

  it("缺值 → 退出 2；--dir/--pattern 缺值同样退出 2", () => {
    expect(run(["--max-age-hours"]).code).toBe(2);
    expect(run(["--dir"]).code).toBe(2);
    expect(run(["--pattern"]).code).toBe(2);
  });
});

describe("未来 mtime 与回归", () => {
  it("mtime 未来 30 天 → 退出 1 backup_future_dated", () => {
    const dir = makeDir();
    put(dir, "navhub-future.db", "x", -24 * 30);
    const { code, out } = run(["--dir", dir]);
    expect(code).toBe(1);
    expect(out).toContain("backup_future_dated");
  });

  it("mtime 未来 30 分钟（时钟偏差容忍）→ 仍 fresh", () => {
    const dir = makeDir();
    put(dir, "navhub-a.db", "x", -0.5);
    expect(run(["--dir", dir]).code).toBe(0);
  });

  it("正常新鲜 + manifest → 0；超龄 → 1；缺 manifest → 1", () => {
    const dir = makeDir();
    put(dir, "navhub-a.db", "x", 1);
    put(dir, "navhub-a.db.sha256", "hash", 1);
    expect(run(["--dir", dir, "--require-manifest"]).code).toBe(0);

    const stale = makeDir();
    put(stale, "navhub-a.db", "x", 100);
    const s = run(["--dir", stale]);
    expect(s.code).toBe(1);
    expect(s.out).toContain("backup_stale");

    const noManifest = makeDir();
    put(noManifest, "navhub-a.db", "x", 1);
    const m = run(["--dir", noManifest, "--require-manifest"]);
    expect(m.code).toBe(1);
    expect(m.out).toContain("manifest_missing");
  });
});
