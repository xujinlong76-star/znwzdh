#!/usr/bin/env node
/**
 * 类目父级分叉生产核对（2026-12-29 全量比对审计落地，非 CI、挂每日巡检）。
 *
 * 为什么必须有：生产类目树与注册表（packages/core/src/category-registry.ts）
 * 存在存量分叉——13 叶父级不同（12 新闻叶生产挂 content-creation、
 * inference-and-deployment 生产挂 ai-tools），4 叶 id 是 UUID 而非 reg-<slug>
 * （父级一致）。分叉影响 sitemap 分片、分类页层级与面包屑，约 281 站
 * （2026-12-02 口径）。此前只有 docs §5 手工清单，且已过期（web-novels-reading、
 * 短剧叶收敛后未删）。本脚本把实际分叉集合与白名单
 * （packages/core/src/category-parent-forks.ts）钉成恰好相等：
 * - 多出新分叉 → exit 1 报警（有人在生产搬了叶/建了 UUID 叶）；
 * - 白名单某条已收敛（搬叶完成）→ exit 1 提示删登记，防清单再过期；
 * - 注册表叶生产缺失、生产多出注册表外类目（未分类除外）→ exit 1。
 * CI 不跑本脚本（不应依赖公网）；CI 层白名单自洽断言在
 * packages/core/test/category-registry.test.ts，播种零分叉在
 * packages/store/test/category-parent-fork-seed.test.ts。
 *
 * 用法：
 *   node scripts/check-category-parent-forks.mjs [--url <categories接口>] [--json]
 *   node scripts/check-category-parent-forks.mjs --fixture <categories.json> [--json]
 * 默认拉 https://www.58q8.com/api/hub/categories。比对一律按 slug，不按 id
 * （4 叶 UUID id 按 id 比对会先报 missing，正是本守卫要登记的形态）。
 * 退出码：0 = 与白名单恰好相等；1 = 分叉集合不一致；2 = 取数/用法错误。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 零依赖文本解析而非 import 注册表 TS：category-registry.ts 经 taxonomy-rules
// 牵 pinyin-pro，无 node_modules 的巡检环境 import 即崩（2026-12-29 实测）。
// 解析口径与文件形态绑定（根 slug 4 空格缩进、叶 `{ slug:` 6 空格缩进），
// 解析出 0 根/0 叶或 slug 重复直接抛错 exit 2，绝不拿空注册表判绿。
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UNCATEGORIZED_SLUG = "uncategorized";
const registryId = (slug) => `reg-${slug}`;

/** 解析 category-registry.ts 的 CATEGORY_REGISTRY_ROOTS 为 [{slug, parentSlug?}] */
export function parseRegistry(text) {
  const start = text.indexOf("export const CATEGORY_REGISTRY_ROOTS");
  const end = text.indexOf("export const UNCATEGORIZED_SLUG");
  if (start < 0 || end < 0 || end <= start) throw new Error("注册表文本里找不到 CATEGORY_REGISTRY_ROOTS 段");
  const segment = text.slice(start, end);
  const entries = [];
  let currentRoot = null;
  for (const line of segment.split("\n")) {
    const root = line.match(/^ {4}slug: "([^"]+)",/);
    const leaf = line.match(/^ {6}\{ slug: "([^"]+)",/);
    if (root) {
      currentRoot = root[1];
      entries.push({ slug: currentRoot });
    } else if (leaf) {
      if (!currentRoot) throw new Error(`叶子 ${leaf[1]} 出现在任何根之前，注册表形态已变`);
      entries.push({ slug: leaf[1], parentSlug: currentRoot });
    }
  }
  const roots = entries.filter((e) => !e.parentSlug).length;
  const leaves = entries.length - roots;
  if (roots === 0 || leaves === 0) throw new Error(`注册表解析异常：${roots} 根 ${leaves} 叶，形态已变须更新解析`);
  if (new Set(entries.map((e) => e.slug)).size !== entries.length) throw new Error("注册表解析出重复 slug");
  return entries;
}

/** 解析 category-parent-forks.ts 的两张白名单 */
export function parseForks(text) {
  const parentSegment = text.slice(text.indexOf("KNOWN_PARENT_FORKS"), text.indexOf("KNOWN_ID_FORKS"));
  const idSegment = text.slice(text.indexOf("KNOWN_ID_FORKS"));
  const parentForks = [...parentSegment.matchAll(/slug: "([^"]+)",\s*registryParent: "([^"]+)",\s*prodParent: "([^"]+)"/g)]
    .map((m) => ({ slug: m[1], registryParent: m[2], prodParent: m[3] }));
  const idForks = [...idSegment.matchAll(/slug: "([^"]+)",\s*registryParent: "([^"]+)",\s*prodId: "([^"]+)"/g)]
    .map((m) => ({ slug: m[1], registryParent: m[2], prodId: m[3] }));
  if (parentForks.length === 0 && idForks.length === 0) throw new Error("白名单解析为空，形态已变须更新解析");
  return { parentForks, idForks };
}

/** 从仓库文件加载注册表 + 白名单（脚本与单测共用同一口径） */
export function loadRegistryAndForks(root = ROOT) {
  const registry = parseRegistry(readFileSync(join(root, "packages/core/src/category-registry.ts"), "utf8"));
  const { parentForks, idForks } = parseForks(
    readFileSync(join(root, "packages/core/src/category-parent-forks.ts"), "utf8"),
  );
  return { registry, parentForks, idForks };
}

const DEFAULT_URL = "https://www.58q8.com/api/hub/categories";

/**
 * 纯比对：给生产类目行（{id, slug, parentId}[]）与注册表/白名单，
 * 返回问题清单（空 = 恰好相等）。参数可注入，供单测做 R7 证伪
 * （如白名单故意删 inference-and-deployment 一条必须报新分叉）。
 */
export function assessCategoryParentForks(rows, registry, knownParentForks, knownIdForks) {
  const problems = [];
  const bySlug = new Map();
  const byId = new Map();
  for (const row of rows) {
    if (row?.slug) bySlug.set(row.slug, row);
    if (row?.id) byId.set(row.id, row);
  }
  const registrySlugs = new Set(registry.map((e) => e.slug));

  const actualParentForks = new Map(); // slug -> prodParent slug
  const actualIdForks = new Map(); // slug -> prod id
  for (const entry of registry) {
    const row = bySlug.get(entry.slug);
    if (!row) {
      problems.push(`生产缺注册表类目：${entry.slug}（注册表父级 ${entry.parentSlug ?? "根"}）`);
      continue;
    }
    if (row.id !== registryId(entry.slug)) actualIdForks.set(entry.slug, row.id);
    const prodParentSlug = row.parentId
      ? (byId.get(row.parentId)?.slug ?? String(row.parentId).replace(/^reg-/, ""))
      : null;
    const registryParent = entry.parentSlug ?? null;
    if (prodParentSlug !== registryParent) {
      actualParentForks.set(entry.slug, prodParentSlug);
    }
  }
  for (const row of rows) {
    if (row?.slug && !registrySlugs.has(row.slug) && row.slug !== UNCATEGORIZED_SLUG) {
      problems.push(`生产多出注册表外类目：${row.slug}（id ${row.id}，parentId ${row.parentId ?? "null"}）`);
    }
  }

  const knownParent = new Map(knownParentForks.map((f) => [f.slug, f]));
  for (const [slug, prodParent] of actualParentForks) {
    const known = knownParent.get(slug);
    if (!known) {
      problems.push(`新父级分叉未登记：${slug} 生产父级 ${prodParent}，须登记白名单或搬叶对齐注册表`);
    } else if (known.prodParent !== prodParent) {
      problems.push(`父级分叉登记与生产不符：${slug} 登记 prodParent=${known.prodParent}，生产实际 ${prodParent}`);
    }
  }
  for (const fork of knownParentForks) {
    if (!actualParentForks.has(fork.slug)) {
      problems.push(`父级分叉已收敛但登记未删：${fork.slug}（登记 ${fork.registryParent}→${fork.prodParent}），删白名单对应条`);
    }
  }

  const knownId = new Map(knownIdForks.map((f) => [f.slug, f]));
  for (const [slug, prodId] of actualIdForks) {
    const known = knownId.get(slug);
    if (!known) {
      problems.push(`新 id 分叉未登记：${slug} 生产 id ${prodId}（期望 ${registryId(slug)}），须登记白名单或收敛 id`);
    } else if (known.prodId !== prodId) {
      problems.push(`id 分叉登记与生产不符：${slug} 登记 prodId=${known.prodId}，生产实际 ${prodId}`);
    }
  }
  for (const fork of knownIdForks) {
    if (!actualIdForks.has(fork.slug)) {
      problems.push(`id 分叉已收敛但登记未删：${fork.slug}（登记 prodId=${fork.prodId}），删白名单对应条`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    actualParentForks: [...actualParentForks.entries()].map(([slug, prodParent]) => ({ slug, prodParent })),
    actualIdForks: [...actualIdForks.entries()].map(([slug, prodId]) => ({ slug, prodId })),
    rowCount: rows.length,
  };
}

function parseArgs(argv) {
  const args = { url: DEFAULT_URL, fixture: null, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--url") args.url = argv[++i];
    else if (a === "--fixture") args.fixture = argv[++i];
    else throw new Error(`未知参数：${a}`);
  }
  if (args.fixture !== null && !args.fixture) throw new Error("--fixture 缺路径");
  if (!args.url) throw new Error("--url 缺地址");
  return args;
}

function rowsFromPayload(payload) {
  const rows = Array.isArray(payload) ? payload : (payload?.categories ?? payload?.data);
  if (!Array.isArray(rows)) throw new Error("类目响应不是数组（期望 [] 或 {categories:[]}）");
  return rows;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`check-category-parent-forks: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log("用法：node scripts/check-category-parent-forks.mjs [--url <接口>] [--fixture <json>] [--json]");
    console.log(`默认接口：${DEFAULT_URL}；退出码 0=与白名单恰好相等 1=不一致 2=取数/用法错误`);
    return;
  }

  let rows;
  let source;
  try {
    if (args.fixture) {
      source = `fixture ${args.fixture}`;
      rows = rowsFromPayload(JSON.parse(readFileSync(resolve(args.fixture), "utf8")));
    } else {
      source = args.url;
      const res = await fetch(args.url, { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rows = rowsFromPayload(await res.json());
    }
  } catch (err) {
    console.error(`check-category-parent-forks: 取数失败（${source ?? args.url}）：${err.message}`);
    process.exit(2);
  }

  let loaded;
  try {
    loaded = loadRegistryAndForks();
  } catch (err) {
    console.error(`check-category-parent-forks: 注册表/白名单解析失败：${err.message}`);
    process.exit(2);
  }
  const result = assessCategoryParentForks(rows, loaded.registry, loaded.parentForks, loaded.idForks);
  if (args.json) {
    console.log(JSON.stringify({ source, ...result }, null, 2));
  } else if (result.ok) {
    console.log(
      `OK 类目父级分叉与白名单恰好相等（${source}，${result.rowCount} 行；父级分叉 ${result.actualParentForks.length} 叶、id 分叉 ${result.actualIdForks.length} 叶，均为已登记存量）`,
    );
  } else {
    console.error(`FAIL 类目父级分叉与白名单不一致（${source}，${result.rowCount} 行）：`);
    for (const p of result.problems) console.error(`  - ${p}`);
  }
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
