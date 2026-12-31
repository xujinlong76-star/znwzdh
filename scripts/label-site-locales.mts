#!/usr/bin/env node
/**
 * INT-03 存量批量标注 CLI（离线，不连生产、不写库）。
 *
 * 用法：
 *   node scripts/label-site-locales.mts [--input navigation.json]
 *     [--existing records.json] [--out-dir dir] [--batch pilot-1294]
 *     [--limit 1294] [--checked-at 2026-12-23]
 *
 * 输出（--out-dir 指定时落盘，否则只打印汇总）：
 *   site-locales.json   合并后标注记录（verified 不被覆盖）
 *   conflicts.json      与既有记录的冲突清单（人工裁定）
 *   review-sample.json  20% 抽检样本（低可信/unknown 全入）
 * 汇总打印 scope/status 分布；无证据标 unknown，不假填 global。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  labelSiteLocale,
  mergeLocaleLabels,
  selectReviewSample,
} from "../packages/core/src/site-locale-label.ts";
import {
  validateSiteLocaleRecord,
  type SiteLocaleRecord,
} from "../packages/core/src/site-locale.ts";
// @ts-expect-error 纯 .mjs 库无类型声明，与 scripts/lib 其他守卫同口径
import { parseLabelSiteLocalesArgs } from "./lib/label-site-locales-args.mjs";

let parsed;
try {
  parsed = parseLabelSiteLocalesArgs(
    process.argv.slice(2),
    new Date().toISOString().slice(0, 10),
  );
} catch (err) {
  console.error(`参数错误：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
const { inputPath, existingPath, outDir, batchId, limit, checkedAt } = parsed;

interface NavItem {
  id: string;
  href: string;
  languages?: string[];
}

function collectItems(node: unknown, out: NavItem[]): void {
  if (Array.isArray(node)) {
    for (const v of node) collectItems(v, out);
  } else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (typeof o.id === "string" && typeof o.href === "string") {
      out.push({
        id: o.id,
        href: o.href,
        languages: Array.isArray(o.languages)
          ? (o.languages as string[])
          : undefined,
      });
    }
    for (const v of Object.values(o)) collectItems(v, out);
  }
}

const items: NavItem[] = [];
collectItems(JSON.parse(readFileSync(inputPath, "utf8")), items);
const seen = new Set<string>();
const pilot = items
  .filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)))
  .slice(0, limit);

if (pilot.length === 0) {
  console.error("输入中没有可标注站点（id+href），拒绝空跑报成功");
  process.exit(1);
}

const labeled = pilot.map((i) =>
  labelSiteLocale(
    { siteId: i.id, href: i.href, languages: i.languages },
    { batchId, checkedAt },
  ),
);
const invalid = labeled.flatMap((r) =>
  validateSiteLocaleRecord(r).map((issue) => `${r.siteId}: ${issue}`),
);
if (invalid.length > 0) {
  console.error(`校验失败 ${invalid.length} 条:\n${invalid.slice(0, 10).join("\n")}`);
  process.exit(1);
}

const existingRaw: unknown = existingPath
  ? JSON.parse(readFileSync(existingPath, "utf8"))
  : [];
if (!Array.isArray(existingRaw)) {
  console.error("--existing 文件必须是 JSON 数组");
  process.exit(2);
}
const existing = existingRaw as SiteLocaleRecord[];
const { records, conflicts } = mergeLocaleLabels(existing, labeled);
const sample = selectReviewSample(records, 0.2);

const dist = (key: (r: SiteLocaleRecord) => string) =>
  Object.fromEntries(
    [...records.reduce((m, r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1), new Map<string, number>())].sort(),
  );
console.log(
  JSON.stringify(
    {
      batchId,
      checkedAt,
      inputItems: items.length,
      pilot: pilot.length,
      records: records.length,
      scope: dist((r) => r.scope),
      status: dist((r) => r.status),
      conflicts: conflicts.length,
      reviewSample: sample.length,
    },
    null,
    2,
  ),
);

if (outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "site-locales.json"), JSON.stringify(records, null, 2));
  writeFileSync(join(outDir, "conflicts.json"), JSON.stringify(conflicts, null, 2));
  writeFileSync(join(outDir, "review-sample.json"), JSON.stringify(sample, null, 2));
  console.log(`已落盘 ${outDir}/site-locales.json|conflicts.json|review-sample.json`);
}
