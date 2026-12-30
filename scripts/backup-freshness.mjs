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

/**
 * 从文件清单挑最新备份并判定新鲜度（纯函数，供测试；
 * entries: [{name, mtimeMs, size?, isFile?}]）。
 * 空文件/目录不是备份：拷贝中断留下的 0 字节文件不得顶掉真实旧备份
 * 掩盖超龄；未来 mtime（时钟回拨/tar 保留时间戳）不得把告警推迟。
 */
export function evaluateFreshness(entries, { nowMs, maxAgeHours, requireManifest = false }) {
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    return { ok: false, reason: "invalid_max_age_hours", latest: null, ageHours: null };
  }
  const named = entries.filter((e) => /\.(db|dump)$/.test(e.name));
  const backups = named
    .filter((e) => e.isFile !== false && !(typeof e.size === "number" && e.size <= 0))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (backups.length === 0) {
    return {
      ok: false,
      reason: named.length > 0 ? "backup_empty_or_invalid" : "no_backup_found",
      latest: null,
      ageHours: null,
    };
  }
  const latest = backups[0];
  const ageHours = (nowMs - latest.mtimeMs) / 3_600_000;
  if (ageHours < -1) return { ok: false, reason: "backup_future_dated", latest: latest.name, ageHours };
  if (ageHours > maxAgeHours) return { ok: false, reason: "backup_stale", latest: latest.name, ageHours };
  if (requireManifest && !entries.some((e) => e.name === `${latest.name}.sha256`)) {
    return { ok: false, reason: "manifest_missing", latest: latest.name, ageHours };
  }
  return { ok: true, reason: "fresh", latest: latest.name, ageHours };
}

function parseArgs(argv) {
  const args = { dir: process.env.NAVHUB_BACKUP_DIR ?? "data/backups", maxAgeHours: 48, pattern: "navhub-", requireManifest: false };
  const needValue = (flag, i) => {
    const v = argv[i + 1];
    if (v === undefined || v === "") {
      console.error(`${flag} 需要一个值（--help 查看用法）`);
      process.exit(2);
    }
    return v;
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") args.dir = needValue(a, i++);
    else if (a === "--max-age-hours") {
      const raw = needValue(a, i++);
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) {
        console.error(`--max-age-hours 需要正有限数，收到: ${raw}（--help 查看用法）`);
        process.exit(2);
      }
      args.maxAgeHours = n;
    } else if (a === "--pattern") args.pattern = needValue(a, i++);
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
      .flatMap((name) => {
        try {
          const st = statSync(path.join(args.dir, name));
          return [{ name, mtimeMs: st.mtimeMs, size: st.size, isFile: st.isFile() }];
        } catch {
          return []; // 断链 symlink 等不可 stat 条目跳过，不崩栈
        }
      });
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
