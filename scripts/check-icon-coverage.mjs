#!/usr/bin/env node
/**
 * 图标覆盖门禁：仓库内站点种子数据里，每个站点都必须有可用图标，不许字母兜底回升。
 *
 * 背景（2026-12-03 深度研究 P1）：旧 scripts/check-icons.mjs 是 23 行人工探针
 * （fetch 5 个站点打印 link 标签、无断言、catch 后照样 exit 0），站内图标完整性
 * 没有任何自动检查，靠人工巡检。实况库图标清零（494→0）之后，必须有门禁防回升。
 *
 * 口径（仓库内可复现，不依赖实况库）：
 *   - 数据源：apps/web-overlay/src/navsphere/content/navigation.json
 *     + apps/api/src/seed-data.json（主源）+ 同目录 navigation-default.json
 *     （默认模板，第三源，2026-12-24 增量）。实况库的站不在仓库内，
 *     本门禁管的是「种子数据入库口径」：新站进种子数据必须带图标。
 *   - 分源棘轮（2026-12-24）：maxMissing 只管主源（navigation+seed-data），
 *     maxMissingDefault 单管 navigation-default，两源不许互相借额度
 *     （主源补 1、default 涨 1 合计不变的假绿）；pendingQueue 三源共用，
 *     以 source 区分。远程引用计数 maxRemote 只数主源（default 与主源
 *     大面积重叠，计入会双算），只降不升——防回填时把本地引用改回
 *     远程猜测式 favicon 充数。
 *   - 有图标 = icon 字段非空，且：
 *       · 本地引用（/brand-icons/... 等以 / 开头）：文件必须存在于
 *         apps/web-overlay/public 下（引用悬空 = 坏引用，单独判红）；
 *       · 远程引用（http/https）：必须是可解析的 URL（CI 不出网，不验可达性，
 *         可达性由实况巡检负责）。
 *   - 无图标（字段缺失/为空）→ 字母兜底，计数进棘轮：
 *       · 必须逐站登记在 scripts/icon-coverage-baseline.json 的 pendingQueue
 *         （含理由），未登记的无图标站判红；
 *       · 无图标总数不得超过 baseline.maxMissing（只降不升）；
 *       · pendingQueue 里的站若已有图标（陈旧登记）判红——队列只许缩小，
 *         不许留着已解决的条目充数。
 *   - 坏引用（本地文件不存在 / URL 不可解析）不进队列豁免，直接判红：
 *     它比无图标更糟（页面上是裂图而不是字母）。
 *   - 同内容图标棘轮（2026-12-19 深测 N1）：apps/web-overlay/public/brand-icons
 *     下字节完全相同的文件成组统计（先按大小分组、再 sha256，避免全量哈希）。
 *     背景：202 个文件同为 GitHub octocat 通用占位图却全过「文件存在」检查，
 *     36 个具名组织/项目显示通用图而非自身图标。同品牌子站共用同一图标是
 *     合法的存量（腾讯系、百度系等），故不一刀切判红，而是登记棘轮：
 *       · 每组同内容文件逐个登记在 baseline.duplicateIcons.groups
 *         （sha256 + 文件名清单），未登记的同内容组/文件判红；
 *       · 同内容文件总数不得超过 duplicateIcons.maxDuplicateFiles（只降不升）；
 *       · 登记文件已不再同内容（换上真图标）判红——须跑 --update 收紧基线，
 *         不许留着陈旧登记给未来新增占位图留额度。
 *
 * 用法：
 *   node scripts/check-icon-coverage.mjs                 # 校验（默认）
 *   node scripts/check-icon-coverage.mjs --json          # 机器可读
 *   node scripts/check-icon-coverage.mjs --root=<dir>    # 注入替代仓库根（自测用）
 *   node scripts/check-icon-coverage.mjs --update        # 把当前无图标集与同内容组写入基线
 *        （只允许在「确实新增了待取站且已写明理由」或「换掉占位图后收紧棘轮」时用；
 *         总数上升会被评审拦下）
 * 退出码：0 通过；1 覆盖回升 / 未登记无图标 / 坏引用 / 队列陈旧 / 同内容未登记或回升；2 数据源读不了。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const P = "[icon-coverage] ";
const flag = (name) => {
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const ROOT = resolve(flag("--root") ?? resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const BASELINE_PATH = resolve(ROOT, "scripts/icon-coverage-baseline.json");
const PUBLIC_DIR = resolve(ROOT, "apps/web-overlay/public");
const BRAND_ICONS_DIR = resolve(PUBLIC_DIR, "brand-icons");

/**
 * brand-icons 下字节相同的文件组：先按文件大小分组（大小不同不可能同内容），
 * 只对同大小候选算 sha256。目录不存在时返回空组（引用悬空由坏引用检查判红，
 * 基线里若登记了组则会以陈旧登记判红，不静默放行）。
 */
function scanDuplicateIcons() {
  if (!existsSync(BRAND_ICONS_DIR)) return [];
  const bySize = new Map();
  for (const name of readdirSync(BRAND_ICONS_DIR)) {
    const p = resolve(BRAND_ICONS_DIR, name);
    const st = statSync(p);
    if (!st.isFile()) continue;
    if (!bySize.has(st.size)) bySize.set(st.size, []);
    bySize.get(st.size).push(name);
  }
  const byHash = new Map();
  for (const names of bySize.values()) {
    if (names.length < 2) continue;
    for (const name of names) {
      const sha256 = createHash("sha256").update(readFileSync(resolve(BRAND_ICONS_DIR, name))).digest("hex");
      if (!byHash.has(sha256)) byHash.set(sha256, []);
      byHash.get(sha256).push(name);
    }
  }
  return [...byHash.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([sha256, files]) => ({ sha256, files: files.sort() }))
    .sort((a, b) => b.files.length - a.files.length || a.sha256.localeCompare(b.sha256));
}

function readJson(path, label) {
  // 直接读、按 errno 分流，不做 existsSync 检查后读取（TOCTOU：
  // 检查与读取之间文件可被替换/删除，CodeQL js/file-system-race）。
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") {
      console.error(`${P}找不到${label}：${path}（不做「文件不在就跳过」的推断）`);
    } else {
      console.error(`${P}${label}读取失败：${e.message}`);
    }
    process.exit(2);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error(`${P}${label}解析失败：${e.message}`);
    process.exit(2);
  }
}

/** navigation*.json：递归收集带 href 的站点条目（分类节点只有 icon 字形名，不是站点） */
function navSites(nav, source = "navigation") {
  const out = [];
  const walk = (items) => {
    for (const it of items ?? []) {
      if (it && typeof it.href === "string" && it.href) {
        out.push({ source, id: String(it.id ?? it.href), title: String(it.title ?? ""), url: it.href, icon: it.icon, enabled: it.enabled !== false });
      }
      walk(it?.items);
      walk(it?.subCategories);
    }
  };
  walk(nav?.navigationItems);
  return out;
}

function seedSites(seed) {
  return (seed?.sites ?? []).map((s) => ({
    source: "seed-data",
    id: String(s.url ?? ""),
    title: String(s.title ?? ""),
    url: String(s.url ?? ""),
    icon: s.icon,
    enabled: true,
  }));
}

/** 图标引用判定：ok / missing（无图标）/ broken（坏引用） */
function classifyIcon(icon) {
  if (typeof icon !== "string" || icon.trim() === "") return { kind: "missing" };
  const v = icon.trim();
  if (v.startsWith("/")) {
    const p = resolve(PUBLIC_DIR, `.${v}`);
    return existsSync(p) ? { kind: "ok" } : { kind: "broken", why: `本地图标文件不存在：apps/web-overlay/public${v}` };
  }
  if (/^https?:\/\//.test(v)) {
    try {
      new URL(v);
      return { kind: "ok" };
    } catch {
      return { kind: "broken", why: `图标 URL 不可解析：${v}` };
    }
  }
  return { kind: "broken", why: `图标引用形态不明（既非本地路径也非 http(s) URL）：${v}` };
}

const nav = readJson(resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation.json"), "navigation.json");
const navDefault = readJson(resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation-default.json"), "navigation-default.json");
const seed = readJson(resolve(ROOT, "apps/api/src/seed-data.json"), "seed-data.json");
const mainSites = [...navSites(nav), ...seedSites(seed)].filter((s) => s.enabled);
const defaultSites = navSites(navDefault, "navigation-default").filter((s) => s.enabled);
const sites = [...mainSites, ...defaultSites];

const missing = [];
const broken = [];
let remoteCount = 0;
for (const s of sites) {
  const c = classifyIcon(s.icon);
  if (c.kind === "missing") missing.push(s);
  else if (c.kind === "broken") broken.push({ ...s, why: c.why });
  // 远程计数只数主源：default 与 navigation 大面积重叠，计入会双算。
  if (s.source !== "navigation-default" && typeof s.icon === "string" && /^https?:\/\//.test(s.icon.trim())) remoteCount += 1;
}
const missingMain = missing.filter((s) => s.source !== "navigation-default");
const missingDefault = missing.filter((s) => s.source === "navigation-default");

const keyOf = (s) => `${s.source}:${s.id}`;

const duplicateGroups = scanDuplicateIcons();
const duplicateFileCount = duplicateGroups.reduce((sum, g) => sum + g.files.length, 0);

if (argv.includes("--update")) {
  // 同上：不先 existsSync 再 writeFileSync 同一路径（check-then-write
  // 竞态，CodeQL #358）。直接读旧基线：ENOENT 视为首次生成；解析/读取
  // 失败 exit 2 且不覆盖原基线（与旧 readJson 口径一致）。
  let prev = { pendingQueue: [] };
  try {
    prev = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  } catch (e) {
    if (e?.code !== "ENOENT") {
      console.error(`${P}图标覆盖基线${e instanceof SyntaxError ? "解析" : "读取"}失败：${e.message}（不覆盖原基线）`);
      process.exit(2);
    }
  }
  const prevReasons = new Map((prev.pendingQueue ?? []).map((q) => [`${q.source}:${q.id}`, q.reason]));
  const baseline = {
    _note: "图标覆盖棘轮基线（scripts/check-icon-coverage.mjs）。maxMissing（主源 navigation+seed-data）与 maxMissingDefault（navigation-default）分源只降不升、不许互借额度；maxRemote（主源远程引用计数）只降不升；pendingQueue 逐站登记三源无图标站与理由，站补上图标后必须移出（陈旧登记判红）。新站进种子数据必须带图标，确实取不到的先进队列并写明理由，总数上升须在评审里说明。duplicateIcons 登记 brand-icons 下字节相同的文件组（sha256 + 文件名清单），maxDuplicateFiles 只降不升；新增同内容文件未登记判红，换掉占位图后须跑 --update 收紧（陈旧登记判红）。",
    maxMissing: missingMain.length,
    maxMissingDefault: missingDefault.length,
    maxRemote: remoteCount,
    pendingQueue: missing.map((s) => ({
      source: s.source,
      id: s.id,
      title: s.title,
      url: s.url,
      reason:
        prevReasons.get(keyOf(s)) ??
        (s.source === "navigation-default"
          ? "navigation-default 默认模板存量无图标，与 navigation 同步回填待取；补上图标后须移出队列"
          : "待取图标（新登记，理由待补）"),
    })),
    duplicateIcons: {
      maxDuplicateFiles: duplicateFileCount,
      groups: duplicateGroups,
    },
    // 2026-12-17：去运行时间戳——同输入两次 --update 必须逐字节一致（并行会话重生成不冲突）。
    // 追溯看 git log。
    updatedAt: "见 git 提交记录（本文件为确定性生成物，不写运行时钟）",
  };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf8");
  console.log(`${P}已刷新基线：主源无图标 ${missingMain.length} 站（maxMissing=${missingMain.length}）、default 无图标 ${missingDefault.length} 站（maxMissingDefault=${missingDefault.length}）、主源远程引用 ${remoteCount}（maxRemote=${remoteCount}）；同内容图标 ${duplicateFileCount} 个文件 / ${duplicateGroups.length} 组（maxDuplicateFiles=${duplicateFileCount}）`);
  process.exit(0);
}

const baseline = readJson(BASELINE_PATH, "图标覆盖基线");
if (typeof baseline.maxMissing !== "number" || !Array.isArray(baseline.pendingQueue)) {
  console.error(`${P}基线形状非法：需要 maxMissing（number）与 pendingQueue（array）`);
  process.exit(2);
}
const queue = new Map(baseline.pendingQueue.map((q) => [`${q.source}:${q.id}`, q]));
const missingKeys = new Set(missing.map(keyOf));

const problems = [];
for (const b of broken) {
  problems.push(`坏引用：${b.title}（${b.url}）— ${b.why}`);
}
for (const m of missing) {
  if (!queue.has(keyOf(m))) {
    problems.push(`未登记的无图标站：${m.title}（${m.url}，来源 ${m.source}）— 补图标，或登记进 pendingQueue 并写明理由`);
  }
}
for (const [k, q] of queue) {
  if (!missingKeys.has(k)) {
    problems.push(`队列陈旧登记：${q.title ?? k}（${q.url ?? ""}）已不在无图标集里——补上图标后须移出队列（跑 --update）`);
  }
  if (!String(q.reason ?? "").trim()) {
    problems.push(`队列条目缺理由：${q.title ?? k}`);
  }
}
// 分源棘轮：基线缺 maxMissingDefault / maxRemote 时按 0 处理（fail-closed，
// 与 duplicateIcons 同口径——删字段立刻判红，不静默放行）。
const maxMissingDefault = typeof baseline.maxMissingDefault === "number" ? baseline.maxMissingDefault : 0;
const maxRemote = typeof baseline.maxRemote === "number" ? baseline.maxRemote : 0;
if (missingMain.length > baseline.maxMissing) {
  problems.push(`字母兜底回升：主源无图标 ${missingMain.length} 站 > 基线 maxMissing ${baseline.maxMissing}（棘轮只降不升）`);
}
if (missingDefault.length > maxMissingDefault) {
  problems.push(`字母兜底回升（navigation-default）：无图标 ${missingDefault.length} 站 > 基线 maxMissingDefault ${maxMissingDefault}（分源棘轮只降不升，不许借主源额度）`);
}
if (remoteCount > maxRemote) {
  problems.push(`远程图标引用回升：主源远程引用 ${remoteCount} > 基线 maxRemote ${maxRemote}（棘轮只降不升；新站图标转本地 brand-icons，不许用远程猜测式 favicon 充数）`);
}

// 同内容图标棘轮：基线缺 duplicateIcons 时按 0 登记处理（fail-closed，
// 真实仓库删掉该字段会立刻因总数超限判红，不静默放行）。
const dupBaseline = baseline.duplicateIcons ?? { maxDuplicateFiles: 0, groups: [] };
if (typeof dupBaseline.maxDuplicateFiles !== "number" || !Array.isArray(dupBaseline.groups)) {
  console.error(`${P}基线形状非法：duplicateIcons 需要 maxDuplicateFiles（number）与 groups（array）`);
  process.exit(2);
}
const registeredGroups = new Map(dupBaseline.groups.map((g) => [g.sha256, new Set(g.files ?? [])]));
const currentGroups = new Map(duplicateGroups.map((g) => [g.sha256, new Set(g.files)]));
for (const g of duplicateGroups) {
  const registered = registeredGroups.get(g.sha256);
  if (!registered) {
    problems.push(
      `未登记的同内容图标组：${g.files.length} 个文件字节相同（sha256 ${g.sha256.slice(0, 12)}…：${g.files.slice(0, 5).join("、")}${g.files.length > 5 ? " 等" : ""}）— 换上各站自身图标，或登记进 duplicateIcons 并在评审里说明`,
    );
    continue;
  }
  for (const f of g.files) {
    if (!registered.has(f)) {
      problems.push(`未登记的新增同内容图标：brand-icons/${f} 与已登记组（sha256 ${g.sha256.slice(0, 12)}…）字节相同 — 换上该站自身图标，不许再添占位图副本`);
    }
  }
}
for (const [sha256, registered] of registeredGroups) {
  const current = currentGroups.get(sha256);
  for (const f of registered) {
    if (!current?.has(f)) {
      problems.push(`同内容登记陈旧：brand-icons/${f} 已不在登记组（sha256 ${sha256.slice(0, 12)}…）里——换掉占位图后须跑 --update 收紧基线，不许留额度`);
    }
  }
}
if (duplicateFileCount > dupBaseline.maxDuplicateFiles) {
  problems.push(`同内容图标回升：同内容文件 ${duplicateFileCount} 个 > 基线 maxDuplicateFiles ${dupBaseline.maxDuplicateFiles}（棘轮只降不升）`);
}

if (argv.includes("--json")) {
  console.log(JSON.stringify({
    total: mainSites.length,
    defaultTotal: defaultSites.length,
    withIcon: mainSites.length - missingMain.length - broken.filter((b) => b.source !== "navigation-default").length,
    missing: missing.map((s) => ({ source: s.source, id: s.id, title: s.title, url: s.url })),
    broken: broken.map((s) => ({ source: s.source, id: s.id, title: s.title, url: s.url, why: s.why })),
    maxMissing: baseline.maxMissing,
    maxMissingDefault,
    remote: remoteCount,
    maxRemote,
    duplicateIcons: {
      duplicateFiles: duplicateFileCount,
      groups: duplicateGroups.length,
      maxDuplicateFiles: dupBaseline.maxDuplicateFiles,
    },
    problems,
  }, null, 2));
}

if (problems.length > 0) {
  for (const p of problems) console.error(`::error::${P}${p}`);
  console.error(`\n${P}❌ 图标覆盖未通过（${problems.length} 项）：\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}
console.log(
  `${P}✅ 主源 ${mainSites.length} 站：有图标 ${mainSites.length - missingMain.length}、无图标 ${missingMain.length}（基线 maxMissing=${baseline.maxMissing}，均已登记待取）；navigation-default ${defaultSites.length} 站无图标 ${missingDefault.length}（基线 maxMissingDefault=${maxMissingDefault}，均已登记待取）；主源远程引用 ${remoteCount}（基线 maxRemote=${maxRemote}）；坏引用 0、同内容图标 ${duplicateFileCount} 个文件 / ${duplicateGroups.length} 组（基线 maxDuplicateFiles=${dupBaseline.maxDuplicateFiles}，均已登记）`,
);
process.exit(0);
