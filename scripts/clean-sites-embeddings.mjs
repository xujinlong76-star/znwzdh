#!/usr/bin/env node
/**
 * 站点脏数据清洗 & 失效向量清理脚本（默认 --dry-run 只读审计，传 --apply 才落盘）。
 *
 * 用法：
 *   node scripts/clean-sites-embeddings.mjs [--db data/navhub.db] [--dry-run | --apply]
 */
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const apiPkgPath = resolve(HERE, "../apps/api/package.json");
const require = createRequire(existsSync(apiPkgPath) ? apiPkgPath : import.meta.url);
const BetterSqlite3 = require("better-sqlite3");

const ANTI_CRAWL_PATTERNS = [
  /疑似反爬/i,
  /\bhttp\s*403\b/i,
  /\b403\s+forbidden\b/i,
  /just\s+a\s+moment\.{0,3}.*(javascript|cookies)/i,
  /attention\s+required!?\s*\|\s*cloudflare/i,
  /checking\s+your\s+browser\s+before\s+accessing/i,
  /enable\s+javascript\s+and\s+cookies\s+to\s+continue/i,
];

const DEAD_SITE_PATTERNS = [
  /\bhttp\s*(404|410|500|502|503|504)\b/i,
  /\b(404\s+not\s+found|502\s+bad\s+gateway|503\s+service\s+unavailable|504\s+gateway\s+timeout)\b/i,
  /(站点已关闭|网站已停止服务|域名已过期|源站无响应|无法访问此网站)/i,
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripHtmlAndWs(s) {
  return String(s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function detectDirty(desc) {
  const text = stripHtmlAndWs(desc);
  if (!text) return "ok";
  for (const re of ANTI_CRAWL_PATTERNS) if (re.test(text)) return "anti_crawl_403";
  for (const re of DEAD_SITE_PATTERNS) if (re.test(text)) return "dead";
  return "ok";
}

function stripTitlePrefix(title, desc) {
  const cleaned = stripHtmlAndWs(desc);
  if (!cleaned) return "";
  const cleanTitle = stripHtmlAndWs(title);
  if (!cleanTitle) return cleaned;
  const re = new RegExp(`^${escapeRegExp(cleanTitle)}(?:[\\s:：\\-—–·|｜/／,，、]+)`, "i");
  let stripped = cleaned.replace(re, "").trim();
  if (stripped !== cleaned) {
    if (/^是\s*/.test(stripped)) {
      stripped = stripped.replace(/^是\s*/, "").trim();
    } else if (/^为\s*/.test(stripped) && !/^为[^，。；]{1,18}(?:提供|打造|带来|赋予|构建)/.test(stripped)) {
      stripped = stripped.replace(/^为\s*/, "").trim();
    }
  }
  return stripped.length < 4 ? cleaned : stripped;
}

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dbArgIdx = args.indexOf("--db");
const dbPath = resolve(process.cwd(), dbArgIdx >= 0 && args[dbArgIdx + 1] ? args[dbArgIdx + 1] : "data/navhub.db");

if (!existsSync(dbPath)) {
  console.error(`[clean-sites-embeddings] DB not found: ${dbPath}`);
  process.exit(1);
}

const db = new BetterSqlite3(dbPath, { readonly: !apply });
try {
  const rows = db
    .prepare(`SELECT id, title, description, status, health_ok, http_status, deleted_at FROM sites WHERE deleted_at IS NULL`)
    .all();

  const dirtyAntiCrawl = [];
  const dirtyDead = [];
  const titleRepeated = [];

  for (const r of rows) {
    const dirty = detectDirty(r.description);
    if (dirty === "anti_crawl_403") {
      dirtyAntiCrawl.push(r);
      continue;
    }
    if (dirty === "dead") {
      dirtyDead.push(r);
      continue;
    }
    const stripped = stripTitlePrefix(r.title, r.description);
    if (stripped !== stripHtmlAndWs(r.description)) {
      titleRepeated.push({ ...r, nextDescription: stripped });
    }
  }

  const embCount = db.prepare(`SELECT COUNT(*) AS c FROM embeddings`).get()?.c ?? 0;
  const summary = {
    mode: apply ? "APPLY" : "DRY_RUN",
    dbPath,
    scannedActiveSites: rows.length,
    existingEmbeddings: embCount,
    dirtyAntiCrawl403: dirtyAntiCrawl.length,
    dirtyDead: dirtyDead.length,
    titleRepetitionFixes: titleRepeated.length,
    sampleDirty403: dirtyAntiCrawl.slice(0, 5).map((r) => ({ id: r.id, title: r.title, description: r.description })),
    sampleDirtyDead: dirtyDead.slice(0, 5).map((r) => ({ id: r.id, title: r.title, description: r.description })),
    sampleTitleFixes: titleRepeated.slice(0, 5).map((r) => ({
      id: r.id,
      title: r.title,
      before: String(r.description ?? "").slice(0, 48),
      after: r.nextDescription.slice(0, 48),
    })),
  };

  if (apply) {
    let vecLoaded = false;
    try {
      const sqliteVec = require("sqlite-vec");
      sqliteVec.load(db);
      vecLoaded = true;
    } catch {
      vecLoaded = false;
    }

    const updateDesc = db.prepare(`UPDATE sites SET description = ?, updated_at = ? WHERE id = ?`);
    const quarantineSite = db.prepare(
      `UPDATE sites SET description = '', health_ok = 0, health_error = ?, updated_at = ? WHERE id = ?`,
    );
    const delEmb = db.prepare(`DELETE FROM embeddings WHERE site_id = ?`);
    const hasVecTable =
      vecLoaded &&
      Boolean(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='sites_vec'`).get());
    const delVec = hasVecTable ? db.prepare(`DELETE FROM sites_vec WHERE site_id = ?`) : null;

    const now = Date.now();
    const tx = db.transaction(() => {
      for (const r of dirtyAntiCrawl) {
        quarantineSite.run("anti_crawl_403", now, r.id);
        delEmb.run(r.id);
        if (delVec) delVec.run(r.id);
      }
      for (const r of dirtyDead) {
        quarantineSite.run("dead", now, r.id);
        delEmb.run(r.id);
        if (delVec) delVec.run(r.id);
      }
      for (const r of titleRepeated) {
        updateDesc.run(r.nextDescription, now, r.id);
      }
    });
    tx();
    summary.applied = true;
    summary.vecTableCleaned = hasVecTable;
  }

  console.log(JSON.stringify(summary, null, 2));
} finally {
  db.close();
}
