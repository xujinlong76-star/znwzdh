#!/usr/bin/env node
/**
 * 快讯首批 10 条 · 审核入库脚本（W356 / 批 A 专用）
 *
 * 脚本只做一件事：把 deliverables/content/news-pilot-batch1-2026-12-05.json
 * 的 10 条，按 A 管道投递（POST /api/news，写 pending）→ 再逐条审核
 * （POST /api/admin/news/:id/review，转 approved）。
 *
 * ── 鉴权（本次实读 server.ts:630-653 核实）──
 *   admin 面只认 Bearer token，命中条件（server.ts:642-653）：
 *     (bootstrapToken && secureEqual(token)) || (adminToken && secureEqual(token))
 *   adminToken 来自环境变量 NAVHUB_ADMIN_TOKEN（apps/api/src/config.ts:627）。
 *   命中后 auth.kind='static'、scopes=['read','write','admin']，scope:'admin' 路由放行。
 *   → 脚本从 env.NAVHUB_ADMIN_TOKEN 读，**不落盘、不打印、不写进任何文件**。
 *
 * ── 为什么投递也要 admin token ──
 *   POST /api/news 声明 scope:'public' + 处理器内身份闸（routes/news.ts:60-70）：
 *     identityTrusted(ctx, req) && requestIdentityOf(req) 两者都非空才放行。
 *   持 adminToken 的请求在 server.ts:650 被挂上 kind='static' 与全量 scopes，
 *   requestIdentityOf 回落到 identityOf(req) → actor='admin_token'，非空 → 通过。
 *   所以一条 admin token 能同时完成投递与审核，无需登录会话。
 *
 * ── 幂等 ──
 *   投递前先 GET /api/news?limit=50 取已存在 id；已存在则跳过投递，只做审核。
 *   审核端点自身幂等（routes/news.ts:95-99）：已审条目返回 note，不改终态。
 *   重跑整脚本安全。
 *
 * ── 用法 ──
 *   # 只读预演（不发任何写请求，只打印将要做什么）
 *   NAVHUB_API_BASE=http://127.0.0.1:8787 node scripts/ops/news-pilot-seed.mjs --dry-run
 *
 *   # 真实执行（需要 admin token，由用户亲手注入环境变量，脚本不询问不保存）
 *   NAVHUB_API_BASE=http://127.0.0.1:8787 NAVHUB_ADMIN_TOKEN=*** \
 *     node scripts/ops/news-pilot-seed.mjs --apply
 *
 *   # 只审不投（内容已在库，只差审核）
 *   ... node scripts/ops/news-pilot-seed.mjs --apply --review-only
 *
 * ── 退出码 ──
 *   0 = 全部成功（或 dry-run 完成）
 *   1 = 有失败条目（逐条打印）
 *   2 = 前置条件不满足（无 token / 服务不可达 / JSON 读不到）
 *
 * ── 边界 ──
 *   只读本地 JSON，只调两个 HTTP 端点；不碰数据库文件、不碰源码、不 commit。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const dryRun = has("--dry-run") || !has("--apply");
const reviewOnly = has("--review-only");

const BASE = (process.env.NAVHUB_API_BASE || "http://127.0.0.1:8787").replace(/\/+$/, "");
const TOKEN = process.env.NAVHUB_ADMIN_TOKEN || "";
const JSON_PATH = resolve("deliverables/content/news-pilot-batch1-2026-12-05.json");

function die(msg, code = 2) {
  console.error("✖ " + msg);
  process.exit(code);
}

let items;
try {
  items = JSON.parse(readFileSync(JSON_PATH, "utf8"));
} catch (err) {
  die("读不到快讯 JSON：" + JSON_PATH + "（" + (err instanceof Error ? err.message : String(err)) + "）");
}
if (!Array.isArray(items) || items.length === 0) die("快讯 JSON 不是非空数组");
if (!dryRun && !TOKEN) die("缺少 NAVHUB_ADMIN_TOKEN 环境变量（admin 面唯一凭据，见 server.ts:642-653）");

const headers = { "content-type": "application/json" };
if (TOKEN) headers.authorization = "Bearer " + TOKEN;

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON 响应按原文报 */ }
  return { status: res.status, ok: res.ok, json, text };
}

async function main() {
  console.log("目标：" + BASE);
  console.log("模式：" + (dryRun ? "dry-run（只预演，不发写请求）" : reviewOnly ? "apply / 只审核" : "apply / 投递+审核"));
  console.log("条数：" + items.length);
  console.log("");

  // 0. 服务可达性 + 已存在条目
  let existing = new Set();
  const probe = await call("GET", "/api/news?limit=50");
  if (!probe.ok) {
    if (dryRun) {
      console.log("⚠ 预演拿不到现有列表（GET /api/news → " + probe.status + "），跳过存在性检查：");
      console.log("  " + (probe.text || "").slice(0, 200));
    } else {
      die("GET /api/news 失败（" + probe.status + "）：" + (probe.text || "").slice(0, 300));
    }
  } else {
    existing = new Set((probe.json?.items ?? []).map((x) => x.id));
    console.log("库中已 approved 条目：" + existing.size + " 条");
  }

  const report = [];
  for (const it of items) {
    const payload = {
      title: it.title,
      summary: it.summary,
      sourceUrl: it.sourceUrl ?? null,
      publishedAt: it.publishedAt,
      tags: it.tags ?? [],
    };
    const state = { id: it.id, submit: "-", review: "-" };

    // 1. 投递（跳过已存在）
    if (reviewOnly || existing.has(it.id)) {
      state.submit = reviewOnly ? "跳过(--review-only)" : "跳过(已存在)";
    } else if (dryRun) {
      state.submit = "将投递";
    } else {
      const r = await call("POST", "/api/news", payload);
      if (r.status === 201) {
        const realId = r.json?.item?.id ?? null;
        state.submit = "201";
        state.serverId = realId;
        // 服务端 id 是 news-user-<ts>-<rand>，与本地 id 不同；记下来供审核用
      } else {
        state.submit = "失败 " + r.status + " " + (r.text || "").slice(0, 120);
        report.push(state);
        continue;
      }
    }

    // 2. 审核
    const reviewId = state.serverId ?? it.id;
    if (dryRun) {
      state.review = existing.has(it.id) ? "将审核(已在库)" : "将审核(投递后)";
    } else if (state.submit.startsWith("失败")) {
      state.review = "未执行(投递失败)";
    } else if (state.submit === "跳过(已存在)" || state.stat === "跳过(--review-only)") {
      const r = await call("POST", "/api/admin/news/" + reviewId + "/review", { decision: "approved" });
      state.review = r.ok ? "200" + (r.json?.note ? "(已是终态)" : "") : "失败 " + r.status + " " + (r.text || "").slice(0, 120);
    } else {
      const r = await call("POST", "/api/admin/news/" + reviewId + "/review", { decision: "approved" });
      state.review = r.ok ? "200" + (r.json?.note ? "(已是终态)" : "") : "失败 " + r.status + " " + (r.text || "").slice(0, 120);
    }
    report.push(state);
  }

  console.log("");
  console.log("id".padEnd(26) + "投递".padEnd(20) + "审核");
  for (const r of report) {
    console.log(r.id.padEnd(26) + String(r.submit).padEnd(20) + String(r.review));
  }

  const failed = report.filter((r) => String(r.submit).startsWith("失败") || String(r.review).startsWith("失败"));
  console.log("");
  if (failed.length) {
    console.error("✖ " + failed.length + " 条失败");
    process.exit(1);
  }
  console.log("✓ " + (dryRun ? "预演完成（未发写请求）" : "全部条目已投递并审核通过"));

  // 3. 收尾复核：列表里应能看到 N 条 approved
  if (!dryRun) {
    const after = await call("GET", "/api/news?limit=50");
    if (after.ok) {
      const list = after.json?.items ?? [];
      const titles = list.map((x) => x.title);
      console.log("收尾复核：GET /api/news 返回 " + list.length + " 条 approved");
      for (const it of items) {
        const found = titles.some((t) => t === it.title);
        console.log((found ? "  ✓ " : "  ✖ ") + it.id + " " + it.title);
      }
    }
  }
}

main().catch((err) => die("脚本中断：" + (err instanceof Error ? err.message : String(err)), 2));
