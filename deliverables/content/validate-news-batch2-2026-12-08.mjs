#!/usr/bin/env node
// 快讯第二批选题表校验：条数、字段长度（对齐 POST /api/news 的 zod 上限）、
// 是否有 substrate 占位（派生的「子系统」类条目不允许带外部 article 作 sourceUrl）、
// 分类合法性、发布口径是否为 RSS 原文 UTC 时间。只读文件，不碰数据库与 API。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("./news-pilot-batch2-2026-12-08.json", import.meta.url));
const audit = JSON.parse(
  readFileSync(fileURLToPath(new URL("./news-source-audit-2026-12-08.json", import.meta.url)), "utf8"),
);
const items = JSON.parse(readFileSync(file, "utf8"));
const auditById = new Map(audit.rows.map((r) => [r.id.replace(/^src-/, ""), r]));

const CATEGORIES = new Set(["AI 模型", "开发工具", "安全与密码学", "产品与生态", "科学前沿", "站内公示"]);
const problems = [];
const seenIds = new Set();
const seenUrls = new Set();

for (const [i, it] of items.entries()) {
  const where = `#${i + 1} ${it.id}`;
  if (!/^news-2026-12-08-[a-z0-9-]+$/.test(it.id)) problems.push(`${where}: id 不符合 news-2026-12-08-*`);
  if (seenIds.has(it.id)) problems.push(`${where}: id 重复`);
  seenIds.add(it.id);
  const titleLen = [...it.title].length;
  if (titleLen < 2 || titleLen > 80) problems.push(`${where}: 标题 ${titleLen} 字，超出 2..80`);
  const sumLen = [...it.summary].length;
  if (sumLen > 240) problems.push(`${where}: 摘要 ${sumLen} 字，超出 ≤240`);
  if (!CATEGORIES.has(it.category)) problems.push(`${where}: 分类 ${it.category} 不在枚举内`);
  if (!Array.isArray(it.tags) || it.tags.length > 8 || it.tags.some((t) => [...t].length > 24))
    problems.push(`${where}: tags 超过 8 个或单标签 >24 字`);
  if (!Number.isInteger(it.publishedAt) || it.publishedAt <= 0) problems.push(`${where}: publishedAt 非正整数`);
  if (it.kind === "substrate") {
    if (it.sourceUrl !== null || it.sourceTitle !== null || it.sourcePublishedISO !== null)
      problems.push(`${where}: 派生类条目 sourceUrl/sourceTitle/sourcePublishedISO 必须为 null`);
  } else if (it.publishedAt !== Date.parse(it.sourcePublishedISO)) {
    problems.push(`${where}: publishedAt 与 sourcePublishedISO 不一致`);
  }
  if (it.status !== "pending" || it.derivedFrom !== null) problems.push(`${where}: 必须 status=pending 且 derivedFrom=null`);
  if (it.kind === "substrate") {
    if (it.sourceUrl !== null) problems.push(`${where}: 派生类条目不得挂原文 sourceUrl（防张冠李戴）`);
  } else {
    if (!/^https:\/\//.test(it.sourceUrl ?? "")) problems.push(`${where}: sourceUrl 非 https`);
    if (seenUrls.has(it.sourceUrl)) problems.push(`${where}: sourceUrl 重复`);
    seenUrls.add(it.sourceUrl);
    const a = auditById.get(it.srcId);
    if (!a) problems.push(`${where}: 找不到对应来源核验记录 ${it.srcId}`);
    else {
      if (a.rssDate !== it.sourcePublishedISO) problems.push(`${where}: 时间与来源核验不一致（${a.rssDate} vs ${it.sourcePublishedISO}）`);
      if (!a.pass) problems.push(`${where}: 来源核验未通过`);
      if (a.pageTitle.trim() !== it.sourceTitle.trim()) problems.push(`${where}: 原文标题与核验记录不一致`);
    }
  }
}

const byCategory = {};
for (const it of items) byCategory[it.category] = (byCategory[it.category] ?? 0) + 1;
const titleLens = items.map((it) => [...it.title].length);
const sumLens = items.map((it) => [...it.summary].length);
const banned = /实时|秒级|最新动态|每小时/;

console.log(`items=${items.length}`);
console.log(`categories=${JSON.stringify(byCategory)}`);
console.log(`titleLen min=${Math.min(...titleLens)} max=${Math.max(...titleLens)}`);
console.log(`summaryLen min=${Math.min(...sumLens)} max=${Math.max(...sumLens)}`);
console.log(`bannedWordHits=${items.filter((it) => banned.test(it.title + it.summary)).map((it) => it.id).join(",") || 0}`);
console.log(`withSourceUrl=${items.filter((it) => it.sourceUrl).length} substrate=${items.filter((it) => !it.sourceUrl).length}`);
console.log(`校验问题=${problems.length}`);
for (const p of problems) console.log(`  - ${p}`);
process.exit(problems.length === 0 ? 0 : 1);
