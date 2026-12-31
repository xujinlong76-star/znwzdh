#!/usr/bin/env node
/**
 * 描述待补清单：列出活跃站点里 description 少于 20 字的条目。
 *
 * 用法：
 *   node scripts/seo-short-descriptions.mjs                 # 按访问量排序
 *   node scripts/seo-short-descriptions.mjs --json          # 机器可读
 *   node scripts/seo-short-descriptions.mjs --limit=100     # 只看前 100 条
 *
 * 环境：NAVHUB_API_URL（默认 http://127.0.0.1:8787）
 * 只读审计，不修改任何数据；优先补有访问量和外链需求的站点。
 *
 * 口径：pending / byCategory 始终是全量待补数，--limit 只截断展示条目
 * （shown）；扫描封顶 5000 条被截断时 truncated=true 并显式警告，
 * 不把截断后的子集冒充全量。--limit 非法值直接报错不静默改数；
 * 分类名拉取失败时 categoriesUnavailable=true 并警告，分类分布
 * 退化为 categoryId 不冒充名称；脏字段（非字符串）清洗不崩报告。
 */

import { pathToFileURL } from "node:url";

const MIN_DESCRIPTION = 20;
const MAX_SCAN_PAGES = 5;
const SCAN_PAGE_SIZE = 1000;

// --limit 解析：缺省 Infinity；给了就必须是正整数，非法值抛错
// fail-closed，不静默钳成 1 条让人误以为清单只有一条。
export function parseLimitArg(args) {
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  if (!limitArg) return Infinity;
  const raw = limitArg.slice("--limit=".length);
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`--limit 必须是正整数，收到 "${raw}"`);
  }
  return value;
}

const asText = (value) => (typeof value === "string" ? value : "");

// 纯汇总：全量计数与展示切片分离，截断/分类降级状态透传。
export function summarizeShortDescriptions({ sites, categoryNames, limit, truncated, categoriesUnavailable }) {
  const pendingAll = sites
    .map((site) => {
      const description = asText(site.description).trim();
      const categoryName = asText(categoryNames.get(site.categoryId));
      return {
        id: site.id,
        title: asText(site.title),
        url: site.url,
        categoryId: site.categoryId ?? "",
        category: categoryName || (typeof site.categoryId === "string" && site.categoryId ? site.categoryId : "未分类"),
        visitCount: Number(site.visitCount) || 0,
        length: description.length,
        description,
      };
    })
    .filter((site) => site.length < MIN_DESCRIPTION)
    .sort(
      (a, b) =>
        b.visitCount - a.visitCount ||
        a.category.localeCompare(b.category, "zh-CN") ||
        a.title.localeCompare(b.title, "zh-CN"),
    );

  const byCategory = {};
  for (const site of pendingAll) byCategory[site.category] = (byCategory[site.category] ?? 0) + 1;

  const items = pendingAll.slice(0, limit);
  return {
    activeSites: sites.length,
    truncated: Boolean(truncated),
    categoriesUnavailable: Boolean(categoriesUnavailable),
    pending: pendingAll.length,
    shown: items.length,
    minLength: MIN_DESCRIPTION,
    byCategory,
    items,
  };
}

async function main() {
  const API = (process.env.NAVHUB_API_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const limit = parseLimitArg(args);

  // 调本地 API 取 JSON：30 秒超时，非 2xx 直接抛错。
  async function getJson(path) {
    const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
    return res.json();
  }

  // 分页拉活跃站点：每页 1000，最多 5 页（5000 条封顶防 API 忽略 offset 死循环）。
  // 5 页跑满且末页满页 = 可能还有未扫到的站点，标记 truncated 不冒充全量。
  async function loadActiveSites() {
    const rows = [];
    let lastChunkLength = 0;
    for (let page = 0; page < MAX_SCAN_PAGES; page += 1) {
      const chunk = await getJson(
        `/api/sites?status=active&limit=${SCAN_PAGE_SIZE}&offset=${page * SCAN_PAGE_SIZE}`,
      );
      if (!Array.isArray(chunk)) throw new Error("/api/sites 返回的不是数组");
      rows.push(...chunk);
      lastChunkLength = chunk.length;
      if (chunk.length < SCAN_PAGE_SIZE) break;
    }
    return { rows, truncated: lastChunkLength === SCAN_PAGE_SIZE };
  }

  // 分类名只是标签：拉取失败不丢整份待补清单，但必须显式声明降级，
  // 不能让 categoryId 冒充分类名进分布统计还不吭声。
  const [{ rows: sites, truncated }, categoriesResult] = await Promise.all([
    loadActiveSites(),
    getJson("/api/categories").then(
      (rows) => ({ rows, unavailable: false }),
      () => ({ rows: [], unavailable: true }),
    ),
  ]);
  const categories = categoriesResult.rows;
  const categoryNames = new Map(
    (Array.isArray(categories) ? categories : []).map((category) => [category.id, category.title]),
  );

  const report = summarizeShortDescriptions({
    sites,
    categoryNames,
    limit,
    truncated,
    categoriesUnavailable: categoriesResult.unavailable,
  });

  if (json) {
    console.log(JSON.stringify({ api: API, ...report }, null, 2));
  } else {
    console.log(
      `描述待补清单 · 活跃站点 ${report.activeSites} 个，少于 ${MIN_DESCRIPTION} 字 ${report.pending} 个` +
        (report.shown < report.pending ? `（仅显示前 ${report.shown} 条）` : ""),
    );
    if (report.categoriesUnavailable) {
      console.log("⚠ 分类名拉取失败，分类分布按 categoryId 显示，可能与后台分类名不一致");
    }
    if (report.truncated) {
      console.log(
        `⚠ 已达 ${MAX_SCAN_PAGES * SCAN_PAGE_SIZE} 条扫描上限，结果可能不完整，待补数只是已扫描范围内的下限`,
      );
    }
    console.log(
      `分类分布：${Object.entries(report.byCategory)
        .sort((a, b) => b[1] - a[1])
        .map(([name, count]) => `${name} ${count}`)
        .join(" · ") || "无"}`,
    );
    console.log("");
    for (const site of report.items) {
      const summary = site.description || "(空)";
      console.log(`${String(site.visitCount).padStart(6)}  ${site.category}  ${site.title}  [${site.length} 字]  ${summary}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`✖ ${error.message}`);
    process.exit(1);
  });
}
