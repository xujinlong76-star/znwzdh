/**
 * 备份原子落盘守卫：失败不得留下正式名的半成品。
 * 半成品若以正式名留在目录里，会被新鲜度检查误判 fresh，
 * 并被轮换计入保留窗口挤掉真实旧备份。
 */
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "navhub-backup-atomic-"));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("backup atomic partial", () => {
  it("pg_dump 写半成品后失败：目录无正式名、无 .partial 残留", () => {
    const dir = tempDir();
    const bin = tempDir();
    // 假 pg_dump：往 -f 目标写部分字节后非零退出，模拟磁盘满/连接断
    writeFileSync(join(bin, "pg_dump"), '#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "-f" ]; then shift; printf partial > "$1"; fi; shift; done\nexit 1\n');
    chmodSync(join(bin, "pg_dump"), 0o755);
    const res = spawnSync(process.execPath, [join(ROOT, "scripts/backup-pg.mjs"), "--url", "postgres://x", "--out", dir], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(res.status).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("sqlite 源库损坏：目录无正式名、无 .partial 残留", () => {
    const dir = tempDir();
    const bad = join(tempDir(), "bad.db");
    writeFileSync(bad, "not a sqlite database");
    const res = spawnSync(process.execPath, [join(ROOT, "scripts/backup.mjs"), "--db", bad, "--out", dir], { encoding: "utf8" });
    expect(res.status).toBe(1);
    expect(readdirSync(dir).filter((f) => f.endsWith(".db") || f.includes(".partial"))).toEqual([]);
  });
});
