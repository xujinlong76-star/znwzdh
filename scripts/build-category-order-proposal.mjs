#!/usr/bin/env node
/**
 * 分类聚合序生成器（方案 A，2026-12-01）：由站点知名度生成 L2/L1 聚合序提案。
 *
 * 本线只产出生成器与提案文件（证据目录），不改注册表与 navigation.json；
 * 实际重排由后续数据线按提案执行（注册表叶序/根 sort 置换 + categories.sort
 * 全量重编号回填）。
 *
 * 聚合公式（二选一取 sum(log1p) 加站数对数阻尼）：
 *   L2 聚合分 = Σ log1p(score_i) / (1 + ln(n))，n = 叶内站数
 *   L1 聚合分 = Σ log1p(L2聚合分_j) / (1 + ln(m))，m = 根下有分叶数
 * 理由：log1p 压缩头部单站的统治力（82 分与 40 分的边际差被压到约 1.7 倍
 * 而非 2 倍）；分母 (1+ln n) 对站数做对数阻尼——广度仍被奖励但次线性，
 * 1 站叶（Todoist/哔哩哔哩/Shopify）凭单站高分越不过 10 站叶的整体
 * （01 §4.2 的抗极小类要求）；相比 mean(top-3)，sum(log1p) 用上了全叶信息，
 * 不丢弃第 4 名之后的长尾质量。
 *
 * L1 滞回：以现显示序（navigation.json 根序）为锚，只做相邻交换，
 * 且下位根聚合分须高出上位根 20% 以上（相对差）才交换，反复扫描至稳定；
 * 短剧根（short-drama）是产品定位（顶级专区垫底），不参与交换、恒定末位。
 *
 * categories.sort 全量重编号（单一量纲，消除 01 §1.4 的双量纲混杂）：
 *   根 sort = 新根序 × 1000；叶 sort = 根 sort + 叶序（1 起）。
 *   有分叶按聚合分降序；无分叶（注册表独有、基线无站）保持注册表声明序接在有分叶之后。
 *
 * 用法：node scripts/build-category-order-proposal.mjs [--out <证据目录>]
 * 输入：apps/api/src/popularity-data.json、navigation.json、category-registry.ts
 * 输出：<out>/category-order-proposal.json + category-order-proposal.md
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAV_PATH = join(ROOT, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");
const POP_PATH = join(ROOT, "apps", "api", "src", "popularity-data.json");
const REGISTRY_PATH = join(ROOT, "packages", "core", "src", "category-registry.ts");

export const PINNED_LAST_ROOT = "short-drama";
export const L1_HYSTERESIS = 0.2;

/** L2 聚合分：Σ log1p(score) / (1 + ln n) */
export function aggregateLeaf(scores) {
  const n = scores.length;
  if (n === 0) return 0;
  const sum = scores.reduce((acc, s) => acc + Math.log1p(Math.max(0, s)), 0);
  return sum / (1 + Math.log(n));
}

/** L1 聚合分：Σ log1p(L2聚合分) / (1 + ln m) */
export function aggregateRoot(leafAggregates) {
  const m = leafAggregates.length;
  if (m === 0) return 0;
  const sum = leafAggregates.reduce((acc, s) => acc + Math.log1p(Math.max(0, s)), 0);
  return sum / (1 + Math.log(m));
}

export const L1_MAX_DISPLACEMENT = 2;

/**
 * L1 滞回排序：相邻交换、相对分差 >20% 才动、pinnedLast 恒定末位。
 * 单根位移上限（协调者裁决 2026-12-02）：任一根相对其锚点位置（currentOrder
 * 中的下标，pinnedLast 除外）的位移不得超过 maxDisplacement；会突破上限的
 * 交换不执行。锚点由调用方给出（现导航根序 + 新激活根按注册表 sort 插入）。
 * 返回 { order, swaps: [{a,b,aggA,aggB}] }。
 */
export function hysteresisOrder(currentOrder, aggregates, pinnedLast = PINNED_LAST_ROOT, maxDisplacement = L1_MAX_DISPLACEMENT) {
  const order = currentOrder.filter((slug) => slug !== pinnedLast);
  const anchor = new Map(order.map((slug, i) => [slug, i]));
  // 判断把某根移到 nextIndex 是否在最大位移上限内（滞回约束）
  const withinCap = (slug, nextIndex) => Math.abs(nextIndex - anchor.get(slug)) <= maxDisplacement;
  const swaps = [];
  let moved = true;
  let guard = 0;
  while (moved && guard++ < 100) {
    moved = false;
    for (let i = 0; i + 1 < order.length; i++) {
      const a = order[i];
      const b = order[i + 1];
      const aggA = aggregates.get(a) ?? 0;
      const aggB = aggregates.get(b) ?? 0;
      const rel = aggA > 0 ? (aggB - aggA) / aggA : aggB > 0 ? Infinity : 0;
      if (rel > L1_HYSTERESIS && withinCap(b, i) && withinCap(a, i + 1)) {
        order[i] = b;
        order[i + 1] = a;
        swaps.push({ up: b, down: a, aggUp: aggB, aggDown: aggA, relativeGap: rel });
        moved = true;
      }
    }
  }
  if (currentOrder.includes(pinnedLast)) order.push(pinnedLast);
  return { order, swaps };
}

/** 解析注册表：根 slug→sort、根→叶声明序。注册表是 TS 字面量，按结构正则+括号计数解析。 */
export function parseRegistry(text) {
  const roots = [];
  // 根对象以两空格缩进的 "{" 开头，slug 前可能有注释行（short-drama 根即如此）
  const rootRe = /\n  \{\n(?:[ \t]*\/\/[^\n]*\n)*[ \t]*slug: "([^"]+)",/g;
  let m;
  const starts = [];
  while ((m = rootRe.exec(text)) !== null) starts.push({ slug: m[1], index: m.index });
  // 根块以 "\n  },\n  {" 或数组结尾划分；用 sort 字段与 leaves 数组定位即可，不需精确切块
  for (let i = 0; i < starts.length; i++) {
    const from = starts[i].index;
    const to = i + 1 < starts.length ? starts[i + 1].index : text.length;
    const block = text.slice(from, to);
    const sortMatch = block.match(/\n\s*sort: (\d+),/);
    const leavesMatch = block.match(/leaves: \[([\s\S]*?)\n\s*\],/);
    const leaves = leavesMatch ? [...leavesMatch[1].matchAll(/slug: "([^"]+)"/g)].map((x) => x[1]) : [];
    roots.push({ slug: starts[i].slug, sort: sortMatch ? Number(sortMatch[1]) : null, leaves });
  }
  return roots;
}

/**
 * 按热度聚合分生成分类排序提案：叶内按聚合分降序，根序用滞回排序防抖动。
 * @param navDoc 导航文档
 * @param popData 热度数据
 * @param registryRoots 注册表里的根分类
 * @returns 提案对象（含根序、叶序、sort 提案与交换记录）
 */
export function buildProposal({ navDoc, popData, registryRoots }) {
  const scoreById = new Map(popData.entries.map((e) => [e.id, e.score]));
  const registryBySlug = new Map(registryRoots.map((r) => [r.slug, r]));

  const roots = [];
  for (const cat of navDoc.navigationItems ?? []) {
    const rootSlug = String(cat.id).replace(/^reg-/, "");
    const leaves = [];
    for (const sub of cat.subCategories ?? []) {
      const leafSlug = String(sub.id).replace(/^reg-/, "");
      const scores = (sub.items ?? []).map((it) => scoreById.get(it.id) ?? 0);
      leaves.push({
        slug: leafSlug,
        title: sub.title,
        siteCount: scores.length,
        aggregate: aggregateLeaf(scores),
        topScore: scores.length ? Math.max(...scores) : 0,
      });
    }
    const proposedLeaves = [...leaves].sort((a, b) => b.aggregate - a.aggregate || (a.slug < b.slug ? -1 : 1));
    roots.push({
      slug: rootSlug,
      title: cat.title,
      registrySort: registryBySlug.get(rootSlug)?.sort ?? null,
      siteCount: leaves.reduce((a, l) => a + l.siteCount, 0),
      aggregate: aggregateRoot(leaves.map((l) => l.aggregate)),
      currentLeafOrder: leaves.map((l) => l.slug),
      proposedLeafOrder: proposedLeaves.map((l) => l.slug),
      leaves: proposedLeaves,
    });
  }

  const aggregates = new Map(roots.map((r) => [r.slug, r.aggregate]));
  const { order: proposedRootOrder, swaps } = hysteresisOrder(roots.map((r) => r.slug), aggregates);
  const proposedRootIndex = new Map(proposedRootOrder.map((slug, i) => [slug, i]));

  // 根 sort 置换：14 个基线根按滞回序；未进基线根（如有）保持注册表相对位，
  // 按旧 sort 插入合并后统一编号 1..14（注册表断言要求根 sort 恰为 1–14 的置换）。
  const absentRoots = registryRoots.filter((r) => !proposedRootIndex.has(r.slug));
  const merged = [];
  const presentQueue = [...proposedRootOrder];
  const allByOldSort = [...registryRoots].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  for (const r of allByOldSort) {
    if (proposedRootIndex.has(r.slug)) merged.push(presentQueue.shift());
    else merged.push(r.slug);
  }
  const rootSortProposal = merged.map((slug, i) => ({
    slug,
    title: registryBySlug.get(slug)?.title ?? roots.find((r) => r.slug === slug)?.title ?? slug,
    oldSort: registryBySlug.get(slug)?.sort ?? null,
    newSort: i + 1,
    inBaseline: proposedRootIndex.has(slug),
    aggregate: aggregates.get(slug) ?? null,
  }));

  // categories.sort 全量重编号：根 = newSort×1000；叶 = 根 + 叶序（有分叶按聚合序，
  // 无分叶保持注册表声明序接在后面）。
  const categorySortProposal = [];
  for (const root of rootSortProposal) {
    categorySortProposal.push({ id: `reg-${root.slug}`, slug: root.slug, kind: "root", sort: root.newSort * 1000 });
    const regLeaves = registryBySlug.get(root.slug)?.leaves ?? [];
    const navRoot = roots.find((r) => r.slug === root.slug);
    const scoredOrder = navRoot ? navRoot.proposedLeafOrder : [];
    const unscored = regLeaves.filter((s) => !scoredOrder.includes(s));
    const leafOrder = [...scoredOrder, ...unscored];
    leafOrder.forEach((leafSlug, i) => {
      categorySortProposal.push({
        id: `reg-${leafSlug}`,
        slug: leafSlug,
        kind: "leaf",
        parentSlug: root.slug,
        sort: root.newSort * 1000 + (i + 1),
        aggregate: navRoot?.leaves.find((l) => l.slug === leafSlug)?.aggregate ?? null,
      });
    });
  }

  return {
    generatedFrom: { popularityVersion: popData.version, generatedAt: popData.generatedAt },
    formula: {
      leaf: "Σ log1p(score_i) / (1 + ln n)",
      root: "Σ log1p(L2聚合分_j) / (1 + ln m)",
      hysteresis: `L1 相邻交换且相对分差 > ${L1_HYSTERESIS * 100}% 才动；${PINNED_LAST_ROOT} 恒定末位`,
      categorySort: "根 = newSort×1000；叶 = 根 + 叶序（单一量纲）",
    },
    roots: roots.map((r) => ({
      slug: r.slug,
      title: r.title,
      registrySort: r.registrySort,
      siteCount: r.siteCount,
      aggregate: Number(r.aggregate.toFixed(4)),
      currentLeafOrder: r.currentLeafOrder,
      proposedLeafOrder: r.proposedLeafOrder,
      leaves: r.leaves.map((l) => ({
        slug: l.slug,
        title: l.title,
        siteCount: l.siteCount,
        aggregate: Number(l.aggregate.toFixed(4)),
        topScore: l.topScore,
      })),
    })),
    l1Swaps: swaps.map((s) => ({
      up: s.up,
      down: s.down,
      aggUp: Number(s.aggUp.toFixed(4)),
      aggDown: Number(s.aggDown.toFixed(4)),
      relativeGap: Number(s.relativeGap.toFixed(4)),
    })),
    proposedRootOrder,
    rootSortProposal,
    categorySortProposal,
    backfillPlan: [
      "1. 注册表：按 rootSortProposal 置换 14 根 sort（保持 1–14 置换，category-registry.test 断言不变）；每根 leaves 按 proposedLeafOrder 重排声明序（无分叶保持原声明序接后）。",
      "2. DB 回填：走仓储写方法（updateCategory）在单事务内按 categorySortProposal 全量写 categories.sort（单一量纲 根×1000+叶序），只写 sort 一列；写前导出旧 sort 清单作回滚快照；categories UPDATE 触发器自动递增 data_version 使快照缓存失效。",
      "3. navigation.json：按 proposedRootOrder/proposedLeafOrder 重排文件顺序作新冷启动基线（叶内站序由 S2 知名度键运行时决定，文件内站序同步为知名度序仅为兜底一致性）；同步更新 adaptive-ranking-coldstart 夹具顺序。",
      "4. 验收：空库冷启动首页序 = 提案序；live 回填前后快照 diff 只含顺序变化；/category 目录带前 8 与侧栏序符合提案。",
      "本线不执行以上任何一步（注册表/navigation.json/DB 实际重排由后续数据线执行）。",
    ],
  };
}

// 把排序提案渲染成 Markdown 报告：根序表、叶序表与回填方案
function renderMarkdown(p) {
  const lines = [];
  lines.push("# 分类聚合序提案（方案 A 生成器产出）");
  lines.push("");
  lines.push(`- 数据版本：${p.generatedFrom.popularityVersion}（${p.generatedFrom.generatedAt}）`);
  lines.push(`- L2 聚合：${p.formula.leaf}；L1 聚合：${p.formula.root}`);
  lines.push(`- L1 滞回：${p.formula.hysteresis}`);
  lines.push(`- categories.sort：${p.formula.categorySort}`);
  lines.push("");
  lines.push("## L1 根序提案");
  lines.push("");
  lines.push("| 新序 | 根 | 旧注册表 sort | 聚合分 | 站数 |");
  lines.push("|---|---|---|---|---|");
  const rootBySlug = new Map(p.roots.map((r) => [r.slug, r]));
  for (const r of p.rootSortProposal) {
    const agg = r.aggregate == null ? "—（未进基线）" : r.aggregate.toFixed(3);
    const sites = rootBySlug.get(r.slug)?.siteCount ?? 0;
    lines.push(`| ${r.newSort} | ${r.title}（${r.slug}） | ${r.oldSort ?? "—"} | ${agg} | ${sites} |`);
  }
  lines.push("");
  lines.push(`L1 相邻交换 ${p.l1Swaps.length} 次：` + (p.l1Swaps.length ? p.l1Swaps.map((s) => `${s.up}↑/${s.down}↓（差 ${(s.relativeGap * 100).toFixed(1)}%）`).join("；") : "无"));
  lines.push("");
  lines.push("## L2 叶序提案（每根内按聚合分降序）");
  for (const r of p.roots) {
    lines.push("");
    lines.push(`### ${r.title}（${r.slug}，聚合 ${r.aggregate.toFixed(3)}，${r.siteCount} 站）`);
    lines.push("");
    lines.push("| 新序 | 叶 | 聚合分 | 站数 | 最高站分 | 现序位 |");
    lines.push("|---|---|---|---|---|---|");
    r.leaves.forEach((l, i) => {
      lines.push(`| ${i + 1} | ${l.title}（${l.slug}） | ${l.aggregate.toFixed(3)} | ${l.siteCount} | ${l.topScore} | ${r.currentLeafOrder.indexOf(l.slug) + 1} |`);
    });
  }
  lines.push("");
  lines.push("## 回填方案（后续数据线执行，本线不执行）");
  lines.push("");
  for (const step of p.backfillPlan) lines.push(`- ${step}`);
  lines.push("");
  return lines.join("\n");
}

/**
 * 入口：读导航文档、热度数据与注册表，生成排序提案 JSON 与 Markdown 写到输出目录。
 * 只写提案输出目录，不改源数据。
 */
function main(argv) {
  let outDir = join(ROOT, "..", "verify-logs", "category-popularity-1201", "impl");
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--out") outDir = argv[++i];
  const navDoc = JSON.parse(readFileSync(NAV_PATH, "utf8"));
  const popData = JSON.parse(readFileSync(POP_PATH, "utf8"));
  const registryRoots = parseRegistry(readFileSync(REGISTRY_PATH, "utf8"));
  const proposal = buildProposal({ navDoc, popData, registryRoots });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "category-order-proposal.json"), JSON.stringify(proposal, null, 2) + "\n");
  writeFileSync(join(outDir, "category-order-proposal.md"), renderMarkdown(proposal));
  console.log(`提案已写 ${outDir}：根 ${proposal.rootSortProposal.length}、类目 sort ${proposal.categorySortProposal.length} 条、L1 交换 ${proposal.l1Swaps.length} 次`);
  console.log("L1 提案序：" + proposal.proposedRootOrder.join(" > "));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
