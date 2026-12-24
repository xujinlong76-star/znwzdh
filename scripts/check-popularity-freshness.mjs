#!/usr/bin/env node
/**
 * popularity 数据保鲜检查（线248 提交3，承线226 D5/D6）。
 *
 * 读仓内 apps/api/src/popularity-data.json 的 generatedAt：
 *   - 龄 ≤50 天：exit 0，无前缀行；
 *   - 龄 >50 天：exit 1，只打一行 popularity-data-warning: …（须重建）；
 *   - 龄 >60 天：exit 1，只打一行 popularity-data-stale: …（替代 warning、
 *     互斥不双行；徽标已熄灭）；
 *   - 日期非法/文件不可读：exit 1 warning 行，不静默。
 * 阈值与 api POPULARITY_DATA_WARN_MS/POPULARITY_STALE_MS 同值，源读比对
 * 见 check-popularity-freshness.test.mjs。真实日期检查只在定时 workflow
 * （health-probe）跑，PR CI 全部注入 --now，日历型断言不进 CI。
 *
 * 用法：node scripts/check-popularity-freshness.mjs [--now <ISO>] [--file <path>]
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const POPULARITY_WARN_MS = 50 * 24 * 60 * 60 * 1000;
export const POPULARITY_STALE_MS = 60 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 保鲜分级纯函数：返回 { level, line, ageDays }，line 为稳定前缀单行或 null。 */
export function popularityFreshnessLine(generatedAt, nowMs = Date.now()) {
  const generatedMs = typeof generatedAt === "string" ? Date.parse(generatedAt) : NaN;
  if (!Number.isFinite(generatedMs)) {
    return {
      level: "warning",
      ageDays: null,
      line: "popularity-data-warning: generatedAt=invalid ageDays=unknown（超50天须重建，60天后徽标熄灭）",
    };
  }
  const ageMs = nowMs - generatedMs;
  const ageDays = Math.max(0, Math.floor(ageMs / DAY_MS));
  if (ageMs > POPULARITY_STALE_MS) {
    return {
      level: "stale",
      ageDays,
      line: `popularity-data-stale: generatedAt=${generatedAt} ageDays=${ageDays}（popularity 数据已过期、徽标熄灭，须重建）`,
    };
  }
  if (ageMs > POPULARITY_WARN_MS) {
    return {
      level: "warning",
      ageDays,
      line: `popularity-data-warning: generatedAt=${generatedAt} ageDays=${ageDays}（超50天须重建，60天后徽标熄灭）`,
    };
  }
  return { level: "ok", ageDays, line: null };
}

/** workflow 防刷屏标记：同日只评一次（health-probe 同标题汇入，D5）。 */
export function freshnessCommentMarker(dateText) {
  return `<!-- popularity-freshness:${dateText} -->`;
}

export function hasFreshnessComment(commentBodies, dateText) {
  const marker = freshnessCommentMarker(dateText);
  return (commentBodies ?? []).some((body) => typeof body === "string" && body.includes(marker));
}

function main(argv) {
  let nowMs = Date.now();
  let file = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "api", "src", "popularity-data.json");
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--now") {
      nowMs = Date.parse(argv[++i] ?? "");
      if (!Number.isFinite(nowMs)) {
        console.error("--now 须为可解析的 ISO 时间");
        process.exit(2);
      }
    } else if (argv[i] === "--file") {
      file = argv[++i] ?? file;
    } else {
      console.error(`未知参数: ${argv[i]}`);
      process.exit(2);
    }
  }
  let generatedAt = null;
  try {
    generatedAt = JSON.parse(readFileSync(file, "utf8"))?.generatedAt ?? null;
  } catch {
    generatedAt = null;
  }
  const { level, line } = popularityFreshnessLine(generatedAt, nowMs);
  if (line) console.log(line);
  process.exit(level === "ok" ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
