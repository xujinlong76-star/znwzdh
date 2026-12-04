#!/usr/bin/env node
/**
 * 类目对齐数据文件生成器（2026-12-02 全集打分线）。
 *
 * 把 navigation.json 的种子策展类目（William 已确认口径）编译为版本化
 * 数据文件 apps/api/src/category-align-data.json：逐站给出目标根/叶
 * slug 与标题。实况库中按 URL 命中存量站的种子站（419 站）此前只打分
 * 未迁类目，153 站实况类目与种子类目不一致（如研招网落在考研与留学、
 * 中国教育考试网落在考证与资格，致考试备考叶只剩 6 站）；对齐回填
 * （packages/store/src/repository/category-align.ts）按本文件把这些站
 * 迁回种子策展类目，写前打回滚快照。
 *
 * 校验（任一失败即非零退出，不写文件）：id 唯一非空、url 非空、
 * 根/叶 slug 非空。
 *
 * 用法：
 *   node scripts/build-category-align-data.mjs [--version 2026-12-02.1] [--date 2026-12-02] [--check]
 *   --check 只校验并与现文件比对（不一致退出 1），不写盘。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const NAV_PATH = join(ROOT, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");
export const OUT_PATH = join(ROOT, "apps", "api", "src", "category-align-data.json");

// 去掉分类 id 的 reg- 前缀得到 slug
const slugOf = (id) => String(id ?? "").replace(/^reg-/, "");

/**
 * 纯校验+编译（不写盘）。返回 { errors: string[], data }；errors 非空时 data 为 null。
 */
export function buildCategoryAlignData(navDoc, { version, generatedAt }) {
  const errors = [];
  const entries = [];
  const seen = new Set();
  // 校验并收录一条种子站：空 id、重复 id、空 url、空 slug 记入 errors，不中断
  const push = (item, root, leaf) => {
    const id = String(item?.id ?? "").trim();
    const url = String(item?.href ?? item?.url ?? "").trim();
    if (!id) { errors.push("存在空 id 的种子站"); return; }
    if (seen.has(id)) { errors.push(`id 重复: ${id}`); return; }
    seen.add(id);
    if (!url) errors.push(`${id}: url 为空`);
    const rootSlug = slugOf(root?.id);
    const leafSlug = slugOf(leaf?.id);
    if (!rootSlug || !leafSlug) errors.push(`${id}: 根/叶 slug 为空`);
    entries.push({
      id,
      url,
      rootSlug,
      rootTitle: String(root?.title ?? ""),
      leafSlug,
      leafTitle: String(leaf?.title ?? ""),
    });
  };
  for (const cat of navDoc?.navigationItems ?? []) {
    for (const it of cat?.items ?? []) push(it, cat, cat);
    for (const sc of cat?.subCategories ?? []) {
      for (const it of sc?.items ?? []) push(it, cat, sc);
    }
  }
  if (entries.length === 0) errors.push("navigation.json 无种子站");
  if (errors.length > 0) return { errors, data: null };
  entries.sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    errors,
    data: {
      version,
      generatedAt,
      source: "navigation.json 种子策展类目（根/叶 slug+标题），供实况库类目对齐回填",
      entries,
    },
  };
}

/**
 * 入口：读 navigation.json 生成分类对齐数据；--check 只校验不写盘，默认写 category-align-data.json。
 * 校验失败退出 1，不写盘。
 */
function main(argv) {
  const args = { version: "2026-12-02.1", date: "2026-12-02", check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--version") args.version = argv[++i];
    else if (argv[i] === "--date") args.date = argv[++i];
    else if (argv[i] === "--check") args.check = true;
  }
  const navDoc = JSON.parse(readFileSync(NAV_PATH, "utf8"));
  const { errors, data } = buildCategoryAlignData(navDoc, { version: args.version, generatedAt: args.date });
  if (errors.length > 0) {
    console.error(`校验失败（${errors.length} 项）：`);
    for (const e of errors) console.error("  - " + e);
    process.exit(1);
  }
  const rendered = JSON.stringify(data, null, 2) + "\n";
  if (args.check) {
    const current = existsSync(OUT_PATH) ? readFileSync(OUT_PATH, "utf8") : "";
    if (current !== rendered) {
      console.error("category-align-data.json 与 navigation.json 生成结果不一致，请重跑生成器");
      process.exit(1);
    }
    console.log(`check 通过：${data.entries.length} 站，与现文件一致`);
    return;
  }
  writeFileSync(OUT_PATH, rendered);
  console.log(`已写 ${OUT_PATH}：${data.entries.length} 站，version=${data.version}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
