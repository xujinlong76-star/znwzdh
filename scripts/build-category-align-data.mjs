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
 *   参数 fail-closed：未知/缺值/空值/重复/非法日期一律在读文件前退出 1
 *   （拼错 --chek 若静默忽略会落入写盘；--version 缺值会写出丢键的 JSON）。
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
/**
 * 严格解析参数（fail-closed）：只接受 --check、--version <v>|--version=<v>、
 * --date <YYYY-MM-DD>|--date=<YYYY-MM-DD>。未知参数、缺值、空值、重复参数、
 * 值以 -- 开头、日期非真实日历日一律抛错——调用方在读任何文件前判定，
 * 避免拼错 --chek 落入写盘、缺值把 undefined 写进生成物（JSON 静默丢键）。
 */
export function parseBuildCategoryAlignArgs(argv) {
  const args = { version: "2026-12-02.1", date: "2026-12-02", check: false };
  const seen = new Set();
  const takeValue = (name, inline, i) => {
    if (seen.has(name)) throw new Error(`参数重复: --${name}`);
    seen.add(name);
    const value = inline !== undefined ? inline : argv[i + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new Error(`参数 --${name} 缺值`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    const inline = eq === -1 ? undefined : token.slice(eq + 1);
    if (name === "--check") {
      if (inline !== undefined) throw new Error("--check 不接受值");
      if (seen.has("check")) throw new Error("参数重复: --check");
      seen.add("check");
      args.check = true;
    } else if (name === "--version" || name === "--date") {
      const key = name.slice(2);
      const value = takeValue(key, inline, i);
      if (inline === undefined) i++;
      if (key === "version" && /\s/.test(value)) throw new Error(`--version 非法: ${value}`);
      if (key === "date") {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
        if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
          throw new Error(`--date 非法（须为真实 YYYY-MM-DD）: ${value}`);
        }
      }
      args[key] = value;
    } else {
      throw new Error(`未知参数: ${token}`);
    }
  }
  return args;
}

function main(argv) {
  let args;
  try {
    args = parseBuildCategoryAlignArgs(argv);
  } catch (err) {
    console.error(`[build-category-align-data] ${err.message}（用法: [--version <v>] [--date <YYYY-MM-DD>] [--check]）`);
    process.exit(1);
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
