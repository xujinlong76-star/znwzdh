// 自 search.ts 抽出（file-line-ratchet 止增殖）：检索词形/方言纯函数，行为不变。
import type { Dialect } from "./driver.ts";

/**
 * 「启用中」的**值**写法（供 `enabled = <值>` 使用）。
 * SQLite 里 enabled 是 INTEGER(0/1)，PostgreSQL 里是 BOOLEAN；
 * 直接写 `enabled = 1` 在 PG 上会报 "operator does not exist: boolean = integer"。
 */
export function enabledValue(dialect: Dialect): string {
  return dialect === "pg" ? "TRUE" : "1";
}

/**
 * trigram 子串索引能服务的最短查询是 3 个码点：SQLite 的 trigram 分词器
 * 只把长度 ≥3 的片段切三元组，更短的词 MATCH 恒为空。短词必须继续走 LIKE。
 */
export function trigramEligible(term: string): boolean {
  return Array.from(term).length >= 3;
}

/**
 * FTS5 字符串字面量：双引号包裹、内部双引号翻倍。
 * 用户输入的 `"`、`*`、`-`、`OR` 等都不能被当成查询语法。
 */
export function ftsPhrase(term: string): string {
  return '"' + term.replace(/"/g, '""') + '"';
}

/**
 * pinyin_full / pinyin_initials 只含 `[a-z0-9]`（见 @navhub/core/pinyin.ts），
 * 含空格、符号或中文的查询词与它们必然不匹配——跳过这两个 LIKE 分支
 * 结果不变，但中文查询每次能省掉一次 `sites` 全表扫描。
 */
export function pinyinMatchable(term: string): boolean {
  return /^[a-z0-9]+$/.test(term);
}

/**
 * 把检索算子还原成字面词：`#tag` / `@分类` / `tag:` / `pricing:` 等前缀剥掉，
 * 保留用户真正输入的词。仅用于「算子过滤后一无所获」的字面回落。
 */
export function stripSearchOperators(raw: string): string {
  return raw
    .replace(/(^|\s)[#@](?=[A-Za-z0-9_\u4e00-\u9fa5-])/g, "$1")
    .replace(/(^|\s)(?:tag|标签|cat|category|类目|分类|pricing|platform|form|language|lang|计费|平台|形态|语言):/gi, "$1")
    .replace(/["“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 拼写建议词表：整条标题/标签名 + 其中的英文词元。
 *
 * 只切英文词元：中文串做「编辑距离 ≤2」的纠错没有意义（两字之差就是另一个词），
 * 而产品名几乎都写在英文段里（「Docker 官方文档」→ docker）。
 * 旧实现只取**无序前 100 行**标题当词表，"dockr" 之类的拼写错误能否被纠
 * 取决于数据库返回顺序——这里改为全量 + 词元，结果对同一份数据稳定可复现。
 */
export function buildSpellingDictionary(terms: string[]): string[] {
  const out = new Set<string>();
  for (const term of terms) {
    const clean = term.trim();
    if (!clean) continue;
    out.add(clean);
    for (const word of clean.split(/[^A-Za-z0-9+#]+/)) {
      if (word.length >= 3) out.add(word);
    }
  }
  return [...out];
}


