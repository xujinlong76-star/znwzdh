#!/usr/bin/env node
/**
 * 备份新鲜度检查（docs/BACKUP-RUNBOOK.md §1/§3 待演练项落地）：
 * 备份静默失败是最常见的备份事故——本脚本核对备份目录里最新一份备份的
 * 年龄与 .sha256 清单，超龄或缺清单即输出结构化告警事件并退出码 1，
 * 供 cron / 定时 workflow 升级成 issue 或通知。
 *
 * 用法：
 *   node scripts/backup-freshness.mjs [--dir data/backups] [--max-age-hours 48]
 *     [--pattern navhub-] [--require-manifest]
 * 退出码：0 新鲜；1 超龄/无备份/缺清单；2 参数错误。
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/** 从文件清单挑最新备份并判定新鲜度（纯函数，供测试；entries: [{name, mtimeMs}]） */
export function evaluateFreshness(entries, { nowMs, maxAgeHours, requireManifest = false }) {
  const backups = entries.filter((e) => /\.(db|dump)$/.test(e.name)).sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (backups.length === 0) return { ok: false, reason: "no_backup_found", latest: null, ageHours: null };
  const latest = backups[0];
  const ageHours = (nowMs - latest.mtimeMs) / 3_600_000;
  if (ageHours > maxAgeHours) return { ok: false, reason: "backup_stale", latest: latest.name, ageHours };
  if (requireManifest && !entries.some((e) => e.name === `${latest.name}.sha256`)) {
    return { ok: false, reason: "manifest_missing", latest: latest.name, ageHours };
  }
  return { ok: true, reason: "fresh", latest: latest.name, ageHours };
}

function parseArgs(argv) {
  const args = { dir: process.env.NAVHUB_BACKUP_DIR ?? "data/backups", maxAgeHours: 48, pattern: "navhub-", requireManifest: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") args.dir = argv[++i];
    else if (a === "--max-age-hours") args.maxAgeHours = Math.max(1, Number(argv[++i]) || 48);
    else if (a === "--pattern") args.pattern = argv[++i];
    else if (a === "--require-manifest") args.requireManifest = true;
    else if (a === "--help" || a === "-h") {
      console.log("用法: node scripts/backup-freshness.mjs [--dir <dir>] [--max-age-hours n] [--pattern <prefix>] [--require-manifest]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${a}（--help 查看用法）`);
      process.exit(2);
    }
  }
  return args;
}

const isMain = process.argv[1] && process.argv[1].endsWith("backup-freshness.mjs");
if (isMain) {
  const args = parseArgs(process.argv);
  let entries = [];
  if (existsSync(args.dir)) {
    entries = readdirSync(args.dir)
      .filter((name) => name.startsWith(args.pattern))
      .map((name) => ({ name, mtimeMs: statSync(path.join(args.dir, name)).mtimeMs }));
  }
  const verdict = evaluateFreshness(entries, {
    nowMs: Date.now(),
    maxAgeHours: args.maxAgeHours,
    requireManifest: args.requireManifest,
  });
  console.log(
    JSON.stringify({
      event: verdict.ok ? "backup_fresh" : "backup_freshness_failed",
      dir: args.dir,
      maxAgeHours: args.maxAgeHours,
      ...verdict,
      ageHours: verdict.ageHours === null ? null : Math.round(verdict.ageHours * 10) / 10,
      at: new Date().toISOString(),
    }),
  );
  process.exit(verdict.ok ? 0 : 1);
}
