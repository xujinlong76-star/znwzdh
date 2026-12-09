#!/usr/bin/env node
// 27 条快讯选题复核 · 抽样 10 条来源 URL 实测（HTTP 状态码）
// 从 news-pilot-batch2-2026-12-08.json 的 26 条外部新闻里按固定步长抽 10 条，
// 对每条 sourceUrl 发 HTTP GET，记录 httpStatus / finalUrl / title / 是否可访问。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const json = JSON.parse(
  readFileSync(fileURLToPath(new URL("./news-pilot-batch2-2026-12-08.json", import.meta.url)), "utf8"),
);
const external = json.filter((it) => it.kind === "article" && it.sourceUrl);
const STEP = Math.max(1, Math.round(external.length / 10));
const sampled = [];
for (let i = 0; i < external.length && sampled.length < 10; i += STEP) sampled.push(external[i]);
if (sampled.length < 10) {
  // 步长取整可能不足 10，补尾部
  for (let i = external.length - 1; i >= 0 && sampled.length < 10; i--) {
    if (!sampled.includes(external[i])) sampled.push(external[i]);
  }
}

const UA = "Mozilla/5.0 (content-qa; NavHub/1.0) +https://navhub.example";
const rows = [];
for (const it of sampled) {
  const r = { srcId: it.srcId, url: it.sourceUrl };
  try {
    const res = await fetch(it.sourceUrl, {
      headers: { "user-agent": UA },
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
    const body = await res.text();
    const m = body.match(/<title[^>]*>([^<]{1,160})/i);
    r.httpStatus = res.status;
    r.ok = res.ok;
    r.finalUrl = res.url;
    r.bytes = body.length;
    r.pageTitle = m ? m[1].replace(/\s+/g, " ").trim() : "";
  } catch (e) {
    r.httpStatus = 0;
    r.ok = false;
    r.error = e && e.message ? String(e.message).slice(0, 120) : String(e);
  }
  rows.push(r);
}
const passed = rows.filter((r) => r.ok && r.httpStatus === 200).length;
console.log(`sampled=${rows.length} passed_http200=${passed}/${rows.length}`);
for (const r of rows) {
  console.log(
    `${r.ok ? "OK " : "ERR"} ${r.srcId.padEnd(30)} ${r.httpStatus} bytes=${r.bytes ?? "-"} ` +
      (r.pageTitle ? "title=" + r.pageTitle.slice(0, 60) : "") +
      (r.error ? " err=" + r.error : ""),
  );
}
process.exit(passed === rows.length ? 0 : 1);
