#!/usr/bin/env node
/**
 * 知名度打分器（P1：Python 03_score.py 的 Node 等价移植，154 规格 §2）。
 *
 * 等价阶段原样保留硬编码常量与 umbrella/crux_global/CC 解析路径，
 * 口径改造（删 umbrella、manifest 入参、overrides、迁移矩阵）全部留 P1b，
 * 防对拍无法归因。PSL 不在此移植（03_score.py 未 import psl.py，
 * inventory 的 host/pld_icann/registrable_domain 为预计算列；PSL 归 P8）。
 *
 * 方法（与 Python 同）：
 *   G(r) = max(0, 100 - (100/7) * log10(r_eff))
 *   C    = 同公式作用于 CrUX-CN 桶几何均值虚拟名次
 *   S    = 0.7*G + 0.3*C（双有）/ G（global_only）/ C（cn_only）/ null（无证据）
 * r_eff 解析序：Tranco host/pld -> Majestic -> Umbrella -> CrUX global；
 * 路径服务继承证据再 x10，平台目录租户再 x10，总罚封顶 x100。
 *
 * 对拍：scripts/score-popularity.test.mjs + fixtures/popularity-golden-6040.json
 * （金标反推 reverse-154-v1，6,040 行全字段零差异）。
 *
 * Usage: node scripts/score-popularity.mjs --data-dir data-raw --out-dir .
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

// Pinned dataset versions（等价阶段原样保留，P1b 改 manifest 入参）。
export const TRANCO_PLD_ID = "N2V3W"; // daily 2026-11-30, window 2026-11-01..2026-11-30
export const TRANCO_SUB_ID = "Q2ZG4"; // same date, with subdomains
export const CRUX_MONTH = "202610";
export const CC_RELEASE = "cc-main-2026-sep-oct-nov";

export const CRUX_BUCKETS = [1000, 5000, 10000, 50000, 100000, 500000, 1000000];
export const SUBDOMAIN_PENALTY = 10;
export const PATH_PENALTY = 10;
export const CATALOG_PENALTY = 10;
export const W_GLOBAL = 0.7;
export const W_CN = 0.3;

// --- Platform-catalog rules (2026-12-02 addendum, 逐字移植) ----------------
// Reserved first path segments = platform-owner pages. Any other first
// segment on these hosts is a tenant namespace (catalog content).
export const GITHUB_RESERVED = new Set([
  "features", "pricing", "enterprise", "team", "about", "topics",
  "explore", "sponsors", "security", "open-source", "customer-stories",
  "readme", "collections", "trending", "search", "events", "community",
  "marketplace", "orgs", "users", "account", "login", "signup", "new",
  "codespaces", "copilot", "settings", "notifications", "pulls", "issues",
  "actions", "packages", "stars", "watching", "followers", "following",
  "repositories", "projects", "gists", "apps", "organizations",
  "dashboard", "home", "sitemap", "contact", "support", "press",
  "careers", "blog", "changelog", "education", "nonprofit", "gov",
  "solutions", "resources", "accessibility", "site", "tos", "privacy",
  "mobile", "desktop", "cli", "api", "oauth", "password_reset",
  "join", "sessions", "logout",
]);
export const HF_RESERVED = new Set([
  "spaces", "datasets", "papers", "models", "chat", "blog", "learn",
  "docs", "pricing", "enterprise", "join", "login", "settings",
  "organizations", "api", "oauth", "password_reset", "sso", "huggingface",
]);

/** True when the URL is a tenant item inside a multi-tenant catalog platform. */
export function isPlatformCatalogItem(row) {
  const host = row.host;
  let pathname;
  try {
    pathname = new URL(row.href).pathname;
  } catch {
    pathname = String(row.href ?? "").split(/[?#]/)[0];
  }
  const segs = pathname.split("/").filter(Boolean);
  if (segs.length === 0) return false;
  const first = segs[0].toLowerCase();
  if (host === "github.com") {
    if (first === "marketplace") return segs.length >= 3;
    return !GITHUB_RESERVED.has(first);
  }
  if (host === "huggingface.co") {
    if (first === "spaces" || first === "datasets") return segs.length >= 3;
    return !HF_RESERVED.has(first);
  }
  if (host === "www.youtube.com" || host === "youtube.com") {
    return first.startsWith("@") || (["channel", "c", "user"].includes(first) && segs.length >= 2);
  }
  if (host === "pypi.org") return first === "project";
  if (host === "www.npmjs.com") return first === "package";
  if (host === "crates.io") return first === "crates";
  if (host === "chromewebstore.google.com") return first === "detail";
  return false;
}

export function decadeScore(rank) {
  return Math.max(0.0, 100.0 - (100.0 / 7.0) * Math.log10(rank));
}

/** Geometric mean of bucket boundaries (Tranco's bucket normalization). */
export function bucketVirtualRank(bucket, universe = null) {
  const idx = CRUX_BUCKETS.indexOf(bucket);
  if (idx < 0) throw new Error(`unknown CrUX bucket: ${bucket}`);
  const lo = idx === 0 ? 1 : CRUX_BUCKETS[idx - 1];
  let hi = bucket;
  if (universe != null) hi = Math.min(hi, universe);
  return Math.sqrt(lo * hi);
}

/**
 * Python round(x, digits) 等价：round-half-even 作用于二进制值。
 * JS Math.round 是 half-up，金标舍入字段对拍必须用本函数（154 §2.4）。
 */
export function pyRound(x, digits = 0) {
  if (x == null) return null;
  if (!Number.isFinite(x) || x === 0) return x;
  // 精确二进制分解 x = m * 2^e（BigInt 有理数），对 x*10^digits 做
  // round-half-even。浮点缩放（x*100）会把 2.675 变成恰 267.5，
  // 与 Python round(2.675, 2) = 2.67 不符，故不用缩放法。
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & ((1n << 52n) - 1n);
  let exp;
  if (expBits === 0) {
    exp = -1074;
  } else {
    mantissa |= 1n << 52n;
    exp = expBits - 1075;
  }
  let num = mantissa * 10n ** BigInt(digits);
  let den = 1n;
  if (exp >= 0) num <<= BigInt(exp);
  else den <<= BigInt(-exp);
  let q = num / den;
  const rem = num % den;
  const twice = rem * 2n;
  if (twice > den || (twice === den && q % 2n === 1n)) q += 1n;
  const result = Number(q) / 10 ** digits;
  return x < 0 ? -result : result;
}

export function isMainHost(host, pld) {
  return host === pld || host === "www." + pld;
}

// 榜单入参冻结为普通对象（Map 亦可，测试与 CLI 共用同一读取口径）。
function get(table, key) {
  if (table == null) return undefined;
  const v = table instanceof Map ? table.get(key) : table[key];
  return v === undefined ? undefined : v;
}
function majesticRankOf(table, key) {
  const rec = get(table, key);
  if (rec == null) return undefined;
  return typeof rec === "number" ? rec : (rec.global_rank ?? rec.globalRank);
}

/**
 * 全球 r_eff 解析（与 Python resolve_global 同序同罚）。
 * lists: {trancoPld, trancoSub, majestic, umbrella, cruxGlobal}
 * 返回 {raw, rEff, evidenceTier, penalty, pathDiscountApplied}。
 */
export function resolveGlobal(row, lists = {}) {
  const host = row.host;
  const pld = row.pld_icann;
  const isPath = row.is_path_service === "true" || row.is_path_service === true;
  const main = isMainHost(host, pld);
  const raw = {
    trancoSubRank: get(lists.trancoSub, host) ?? null,
    trancoPldRank: get(lists.trancoPld, pld) ?? null,
    majesticRank: majesticRankOf(lists.majestic, host) ?? majesticRankOf(lists.majestic, pld) ?? null,
    umbrellaRank: get(lists.umbrella, host) ?? get(lists.umbrella, pld) ?? null,
    cruxGlobalBucket: get(lists.cruxGlobal, host) ?? get(lists.cruxGlobal, pld) ?? null,
  };
  // Main hosts: PLD rank is the main site's rank; www host ranks in the
  // subdomains list are far worse and must not be used for main sites.
  let rEff = null;
  let tier = null;
  let penalty = 1;
  if (main && raw.trancoPldRank != null) {
    rEff = Number(raw.trancoPldRank); tier = "pld_main_tranco";
  } else if (!main && raw.trancoSubRank != null) {
    rEff = Number(raw.trancoSubRank); tier = "host_exact_tranco_sub";
  } else if (main && raw.trancoSubRank != null) {
    rEff = Number(raw.trancoSubRank); tier = "host_exact_tranco_sub";
  } else if (raw.trancoPldRank != null) {
    rEff = raw.trancoPldRank * SUBDOMAIN_PENALTY; tier = "pld_subdomain_x10_tranco"; penalty = SUBDOMAIN_PENALTY;
  } else if (raw.majesticRank != null) {
    if (!main && majesticRankOf(lists.majestic, host) != null) {
      rEff = Number(raw.majesticRank); tier = "host_exact_majestic";
    } else if (main) {
      rEff = Number(raw.majesticRank); tier = "pld_main_majestic";
    } else {
      rEff = raw.majesticRank * SUBDOMAIN_PENALTY; tier = "pld_subdomain_x10_majestic"; penalty = SUBDOMAIN_PENALTY;
    }
  } else if (raw.umbrellaRank != null) {
    if (!main && get(lists.umbrella, host) != null) {
      rEff = Number(raw.umbrellaRank); tier = "host_exact_umbrella";
    } else if (main) {
      rEff = Number(raw.umbrellaRank); tier = "pld_main_umbrella";
    } else {
      rEff = raw.umbrellaRank * SUBDOMAIN_PENALTY; tier = "pld_subdomain_x10_umbrella"; penalty = SUBDOMAIN_PENALTY;
    }
  } else if (raw.cruxGlobalBucket != null) {
    rEff = bucketVirtualRank(raw.cruxGlobalBucket); tier = "crux_global_bucket";
  }
  // Path discount: path service on inherited evidence pays one extra x10;
  // a dedicated subdomain with its own host rank is not discounted again.
  let pathDiscountApplied = false;
  const dedicatedSubdomainExact = tier === "host_exact_tranco_sub" && !main;
  if (rEff != null && isPath && !dedicatedSubdomainExact) {
    if (penalty * PATH_PENALTY <= 100) {
      rEff *= PATH_PENALTY;
      penalty *= PATH_PENALTY;
      pathDiscountApplied = true;
    }
  }
  // Platform-catalog correction: tenant items pay one further x10 (cap x100).
  if (rEff != null && isPlatformCatalogItem(row)) {
    if (penalty * CATALOG_PENALTY <= 100) {
      rEff *= CATALOG_PENALTY;
      penalty *= CATALOG_PENALTY;
      tier = (tier ?? "") + "+platform_catalog";
    }
  }
  return { raw, rEff, evidenceTier: tier, penalty, pathDiscountApplied };
}

/** CN 桶解析（与 Python resolve_cn 同）：继承桶降一档，目录租户降一档。 */
export function resolveCn(row, cruxCn, cnUniverse) {
  const host = row.host;
  const pld = row.pld_icann;
  let bucket = get(cruxCn, host) ?? null;
  let level = bucket != null ? "host_exact" : null;
  if (bucket == null && get(cruxCn, pld) != null) {
    bucket = get(cruxCn, pld);
    level = isMainHost(host, pld) ? "pld_main" : "pld_subdomain_next_bucket";
    if (level === "pld_subdomain_next_bucket") {
      const idx = CRUX_BUCKETS.indexOf(bucket);
      bucket = CRUX_BUCKETS[Math.min(idx + 1, CRUX_BUCKETS.length - 1)];
    }
  }
  if (bucket != null && level === "host_exact" && isPlatformCatalogItem(row)) {
    const idx = CRUX_BUCKETS.indexOf(bucket);
    bucket = CRUX_BUCKETS[Math.min(idx + 1, CRUX_BUCKETS.length - 1)];
    level = "host_platform_catalog_next_bucket";
  }
  if (bucket == null) return { bucket: null, virtualRank: null, level: null };
  return { bucket, virtualRank: bucketVirtualRank(bucket, cnUniverse), level };
}

export function tierLabel(score) {
  if (score == null) return "T0_no_evidence";
  if (score >= 71.4) return "T1_top100";
  if (score >= 57.1) return "T2_top1k";
  if (score >= 42.9) return "T3_top10k";
  if (score >= 28.6) return "T4_top100k";
  if (score >= 14.3) return "T5_top1m";
  return "T6_beyond1m";
}

/**
 * 异尺换算守卫（87 §3）：cn-ranking 分 X 与全球尺 G 的仿射关系，
 * 只作校验函数，不进主公式；禁止按现 score 重算 cn 批 tier。
 */
export function cnScoreToGlobalScale(x) {
  return (10 / 7) * x - 200 / 7;
}
export function globalScoreToCnScale(g) {
  return (7 / 10) * (g + 200 / 7);
}

export const EVIDENCE_REFS =
  `tranco:${TRANCO_PLD_ID}/${TRANCO_SUB_ID};majestic:2026-12-01;` +
  `umbrella:2026-12-01;crux:${CRUX_MONTH};cc:${CC_RELEASE}`;
export const EVIDENCE_URLS = [
  `https://tranco-list.eu/download/${TRANCO_PLD_ID}/full`,
  `https://tranco-list.eu/download/${TRANCO_SUB_ID}/full`,
  "https://downloads.majestic.com/majestic_million.csv",
  "https://s3-us-west-1.amazonaws.com/umbrella-static/top-1m.csv.zip",
  `https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/global/${CRUX_MONTH}.csv.gz`,
  `https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/country/cn/${CRUX_MONTH}.csv.gz`,
  "https://data.commoncrawl.org/projects/hyperlinkgraph/cc-main-2026-sep-oct-nov/domain/cc-main-2026-sep-oct-nov-domain-ranks.txt.gz",
].join(";");

/**
 * 单站复合打分（Python main 循环体等价）。
 * lists: {trancoPld, trancoSub, majestic, umbrella, cruxGlobal, cruxCn}
 * opts: {cnUniverse, ccDomainHarmonicPos, ccHostHarmonicPos}
 */
export function scoreSite(row, lists = {}, opts = {}) {
  const { raw, rEff, evidenceTier, penalty, pathDiscountApplied } = resolveGlobal(row, lists);
  const gRaw = rEff != null ? decadeScore(rEff) : null;
  const cn = resolveCn(row, lists.cruxCn, opts.cnUniverse ?? null);
  const cRaw = cn.virtualRank != null ? decadeScore(cn.virtualRank) : null;
  let compositeRaw;
  let basis;
  if (gRaw != null && cRaw != null) {
    compositeRaw = W_GLOBAL * gRaw + W_CN * cRaw; basis = "global+cn";
  } else if (gRaw != null) {
    compositeRaw = gRaw; basis = "global_only";
  } else if (cRaw != null) {
    compositeRaw = cRaw; basis = "cn_only";
  } else {
    compositeRaw = null; basis = "no_public_rank_evidence";
  }
  const ccDomain = opts.ccDomainHarmonicPos ?? null;
  const ccHost = opts.ccHostHarmonicPos ?? null;
  const ranks = [raw.trancoPldRank, raw.majesticRank, raw.umbrellaRank].filter((v) => v);
  const missingSources = [];
  if (raw.trancoSubRank == null && raw.trancoPldRank == null) missingSources.push("tranco");
  if (raw.majesticRank == null) missingSources.push("majestic");
  if (raw.umbrellaRank == null) missingSources.push("umbrella");
  if (raw.cruxGlobalBucket == null) missingSources.push("crux_global");
  if (cn.bucket == null) missingSources.push("crux_cn");
  if (ccDomain == null && ccHost == null) missingSources.push("commoncrawl");
  return {
    siteId: row.site_id ?? "",
    title: row.title ?? "",
    href: row.href ?? "",
    host: row.host,
    registrableDomain: row.registrable_domain ?? "",
    pldIcann: row.pld_icann,
    category: row.category ?? "",
    subcategory: row.subcategory ?? "",
    isPathService: row.is_path_service,
    trancoSubRank: raw.trancoSubRank,
    trancoPldRank: raw.trancoPldRank,
    majesticGlobalRank: raw.majesticRank,
    umbrellaRank: raw.umbrellaRank,
    cruxGlobalBucket: raw.cruxGlobalBucket,
    cruxCnBucket: cn.bucket,
    cruxCnLevel: cn.level ?? "",
    ccDomainHarmonicPos: ccDomain,
    ccHostHarmonicPos: ccHost,
    rEffRaw: rEff,
    effectiveGlobalRank: pyRound(rEff, 1),
    globalEvidenceTier: evidenceTier ?? "",
    penaltyMultiplier: rEff != null ? penalty : null,
    pathDiscountApplied,
    rankDisagreementGt100x: ranks.length > 0 && Math.max(...ranks) / Math.min(...ranks) > 100,
    privateSuffixPlatform: row.registrable_domain !== row.pld_icann,
    globalScoreRaw: gRaw,
    cnScoreRaw: cRaw,
    compositeRaw,
    globalScore: pyRound(gRaw, 2),
    cnScore: pyRound(cRaw, 2),
    compositeScore: pyRound(compositeRaw, 2),
    compositeBasis: basis,
    scoreTier: tierLabel(compositeRaw),
    missingSources,
    evidenceRefs: EVIDENCE_REFS,
    evidenceUrls: EVIDENCE_URLS,
  };
}

// Python 字符串比较按码点；JS < 按 UTF-16 码元，补码点比较保排序等价。
function compareCodePoints(a, b) {
  const ai = [...String(a)];
  const bi = [...String(b)];
  for (let i = 0; i < Math.min(ai.length, bi.length); i++) {
    const d = ai[i].codePointAt(0) - bi[i].codePointAt(0);
    if (d !== 0) return d;
  }
  return ai.length - bi.length;
}

/** 排序比较器（Python sort_key）：composite 降序 -> r_eff -> C -> CC 位置 -> title -> site_id。 */
export function compareScored(a, b) {
  const aNone = a.compositeRaw == null ? 1 : 0;
  const bNone = b.compositeRaw == null ? 1 : 0;
  if (aNone !== bNone) return aNone - bNone;
  const dComposite = -(a.compositeRaw ?? 0) - -(b.compositeRaw ?? 0);
  if (dComposite !== 0) return dComposite;
  const aR = a.rEffRaw ?? Infinity;
  const bR = b.rEffRaw ?? Infinity;
  if (aR !== bR) return aR - bR;
  const dC = -(a.cnScoreRaw ?? -1) - -(b.cnScoreRaw ?? -1);
  if (dC !== 0) return dC;
  const aCc = a.ccDomainHarmonicPos ?? a.ccHostHarmonicPos ?? 10 ** 18;
  const bCc = b.ccDomainHarmonicPos ?? b.ccHostHarmonicPos ?? 10 ** 18;
  if (aCc !== bCc) return aCc - bCc;
  const dTitle = compareCodePoints(a.title, b.title);
  if (dTitle !== 0) return dTitle;
  return compareCodePoints(a.siteId, b.siteId);
}

// --- CLI loaders（Python load_* 等价） --------------------------------------

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function csvRecords(text) {
  const rows = parseCsv(text);
  const header = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

export function loadRankCsv(path) {
  const ranks = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(",");
    ranks[trimmed.slice(idx + 1).trim().toLowerCase()] = parseInt(trimmed.slice(0, idx), 10);
  }
  return ranks;
}

export function loadMajestic(path) {
  const out = {};
  for (const row of csvRecords(readFileSync(path, "utf8"))) {
    out[row.Domain.trim().toLowerCase()] = {
      global_rank: parseInt(row.GlobalRank, 10),
      tld_rank: parseInt(row.TldRank, 10),
      tld: row.TLD.trim().toLowerCase(),
      ref_subnets: parseInt(row.RefSubNets, 10),
    };
  }
  return out;
}

/** 最小 zip 读取（首条目，stored/deflate），等价 Python zipfile 首文件。 */
export function unzipFirstEntry(buf) {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error("not a zip file");
  const method = buf.readUInt16LE(8);
  const compressedSize = buf.readUInt32LE(18);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + compressedSize);
  if (method === 0) return Buffer.from(data);
  if (method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip method: ${method}`);
}

export function loadUmbrella(path) {
  const ranks = {};
  const text = unzipFirstEntry(readFileSync(path)).toString("utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(",");
    ranks[trimmed.slice(idx + 1).trim().toLowerCase()] = parseInt(trimmed.slice(0, idx), 10);
  }
  return ranks;
}

export function loadCrux(path) {
  const out = {};
  const lines = gunzipSync(readFileSync(path)).toString("utf8").split("\n");
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.lastIndexOf(",");
    let host;
    try {
      host = new URL(trimmed.slice(0, idx)).hostname;
    } catch {
      continue;
    }
    if (!host) continue;
    host = host.toLowerCase();
    const bucket = parseInt(trimmed.slice(idx + 1), 10);
    const keys = [host, host.startsWith("www.") ? host.slice(4) : "www." + host];
    for (const key of keys) {
      if (!(key in out) || bucket < out[key]) out[key] = bucket;
    }
  }
  return out;
}

export function loadCc(path) {
  const dom = {};
  const host = {};
  if (!existsSync(path)) return { dom, host };
  for (const row of csvRecords(readFileSync(path, "utf8"))) {
    if (!row.harmonic_pos) continue;
    const rec = {
      harmonic_pos: parseInt(row.harmonic_pos, 10),
      harmonic_val: parseFloat(row.harmonic_val),
      pagerank_pos: parseInt(row.pagerank_pos, 10),
      pagerank_val: parseFloat(row.pagerank_val),
    };
    (row.level === "domain" ? dom : host)[row.name] = rec;
  }
  return { dom, host };
}

function csvEscape(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

const CSV_FIELDS = [
  "global_order", "subcategory_order", "site_id", "title", "href", "host",
  "registrable_domain", "pld_icann", "category", "subcategory", "is_path_service",
  "tranco_sub_rank", "tranco_pld_rank", "majestic_global_rank", "majestic_tld_rank",
  "majestic_ref_subnets", "umbrella_rank", "crux_global_bucket", "crux_cn_bucket",
  "crux_cn_level", "cc_domain_harmonic_pos", "cc_host_harmonic_pos",
  "effective_global_rank", "global_evidence_tier", "penalty_multiplier",
  "path_discount_applied", "rank_disagreement_gt100x", "private_suffix_platform",
  "global_score", "cn_score", "composite_score", "composite_basis", "score_tier",
  "missing_sources", "evidence_refs", "evidence_urls",
];

export function runCli(argv) {
  let dataDir = "data-raw";
  let outDir = ".";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--data-dir") dataDir = argv[++i];
    else if (argv[i] === "--out-dir") outDir = argv[++i];
    else throw new Error(`unknown arg: ${argv[i]}`);
  }
  mkdirSync(outDir, { recursive: true });
  const inventory = csvRecords(readFileSync(join(dataDir, "inventory.csv"), "utf8"));
  const lists = {
    trancoPld: loadRankCsv(join(dataDir, `tranco-${TRANCO_PLD_ID}-full.csv`)),
    trancoSub: loadRankCsv(join(dataDir, `tranco-${TRANCO_SUB_ID}-full.csv`)),
    majestic: loadMajestic(join(dataDir, "majestic_million.csv")),
    umbrella: loadUmbrella(join(dataDir, "umbrella-top-1m.csv.zip")),
    cruxGlobal: loadCrux(join(dataDir, `crux-global-${CRUX_MONTH}.csv.gz`)),
    cruxCn: loadCrux(join(dataDir, `crux-cn-${CRUX_MONTH}.csv.gz`)),
  };
  const { dom: ccDom, host: ccHost } = loadCc(join(dataDir, "cc_extract.csv"));
  // CN universe = CN 文件 origin 数（www 归一化前），与 Python 同口径实算。
  const cnText = gunzipSync(readFileSync(join(dataDir, `crux-cn-${CRUX_MONTH}.csv.gz`))).toString("utf8");
  const cnUniverse = cnText.split("\n").filter((l, i, a) => i < a.length - 1 || l !== "").length - 1;

  const results = inventory.map((row) => {
    const maj = lists.majestic[row.host] ?? lists.majestic[row.pld_icann] ?? {};
    const ccD = ccDom[row.pld_icann] ?? ccDom[row.registrable_domain] ?? {};
    const ccH = ccHost[row.host] ?? {};
    const s = scoreSite(row, lists, {
      cnUniverse,
      ccDomainHarmonicPos: ccD.harmonic_pos ?? null,
      ccHostHarmonicPos: ccH.harmonic_pos ?? null,
    });
    return {
      ...s,
      majesticTldRank: maj.tld_rank ?? "",
      majesticRefSubnets: maj.ref_subnets ?? "",
      _catIdx: parseInt(row.category_idx, 10),
      _subIdx: parseInt(row.subcategory_idx, 10),
    };
  });
  const sorted = [...results].sort(compareScored);
  sorted.forEach((r, i) => { r.globalOrder = i + 1; });
  const groups = new Map();
  for (const r of results) {
    const key = `${r._catIdx},${r._subIdx}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const g of groups.values()) {
    [...g].sort(compareScored).forEach((r, i) => { r.subcategoryOrder = i + 1; });
  }

  const toRecord = (r) => ({
    global_order: r.globalOrder,
    subcategory_order: r.subcategoryOrder,
    site_id: r.siteId,
    title: r.title,
    href: r.href,
    host: r.host,
    registrable_domain: r.registrableDomain,
    pld_icann: r.pldIcann,
    category: r.category,
    subcategory: r.subcategory,
    is_path_service: r.isPathService,
    tranco_sub_rank: r.trancoSubRank ?? "",
    tranco_pld_rank: r.trancoPldRank ?? "",
    majestic_global_rank: r.majesticGlobalRank ?? "",
    majestic_tld_rank: r.majesticTldRank,
    majestic_ref_subnets: r.majesticRefSubnets,
    umbrella_rank: r.umbrellaRank ?? "",
    crux_global_bucket: r.cruxGlobalBucket ?? "",
    crux_cn_bucket: r.cruxCnBucket ?? "",
    crux_cn_level: r.cruxCnLevel,
    cc_domain_harmonic_pos: r.ccDomainHarmonicPos ?? "",
    cc_host_harmonic_pos: r.ccHostHarmonicPos ?? "",
    effective_global_rank: r.effectiveGlobalRank ?? "",
    global_evidence_tier: r.globalEvidenceTier,
    penalty_multiplier: r.penaltyMultiplier ?? "",
    path_discount_applied: String(r.pathDiscountApplied),
    rank_disagreement_gt100x: String(r.rankDisagreementGt100x),
    private_suffix_platform: String(r.privateSuffixPlatform),
    global_score: r.globalScore ?? "",
    cn_score: r.cnScore ?? "",
    composite_score: r.compositeScore ?? "",
    composite_basis: r.compositeBasis,
    score_tier: r.scoreTier,
    missing_sources: r.missingSources.join(";"),
    evidence_refs: r.evidenceRefs,
    evidence_urls: r.evidenceUrls,
  });
  const records = sorted.map(toRecord);
  const csv =
    CSV_FIELDS.join(",") + "\r\n" +
    records.map((r) => CSV_FIELDS.map((f) => csvEscape(r[f])).join(",")).join("\r\n") + "\r\n";
  writeFileSync(join(outDir, "popularity-scores.csv"), csv, "utf8");

  const meta = {
    generated_from: {
      navigation_sites: inventory.length,
      tranco_pld_list_id: TRANCO_PLD_ID,
      tranco_subdomains_list_id: TRANCO_SUB_ID,
      tranco_window: "2026-11-01..2026-11-30",
      majestic_downloaded: "2026-12-01",
      umbrella_downloaded: "2026-12-01",
      crux_month: CRUX_MONTH,
      crux_cn_origins: cnUniverse,
      commoncrawl_release: CC_RELEASE,
      weights: { global: W_GLOBAL, cn: W_CN },
      subdomain_penalty: SUBDOMAIN_PENALTY,
      path_penalty: PATH_PENALTY,
    },
    sites: records,
  };
  writeFileSync(join(outDir, "popularity-scores.json"), JSON.stringify(meta, null, 1) + "\n", "utf8");

  const cnt = (pred) => results.filter(pred).length;
  const stats = {
    total_sites: results.length,
    any_public_rank: cnt((r) => r.compositeBasis !== "no_public_rank_evidence"),
    global_scored: cnt((r) => r.globalScore != null),
    cn_scored: cnt((r) => r.cnScore != null),
    cn_only: cnt((r) => r.compositeBasis === "cn_only"),
    no_public_rank_evidence: cnt((r) => r.compositeBasis === "no_public_rank_evidence"),
    tranco_any: cnt((r) => r.trancoSubRank != null || r.trancoPldRank != null),
    majestic_any: cnt((r) => r.majesticGlobalRank != null),
    umbrella_any: cnt((r) => r.umbrellaRank != null),
    crux_global_any: cnt((r) => r.cruxGlobalBucket != null),
    crux_cn_any: cnt((r) => r.cruxCnBucket != null),
    cc_any: cnt((r) => r.ccDomainHarmonicPos != null || r.ccHostHarmonicPos != null),
    path_services: cnt((r) => r.isPathService === "true"),
    path_discount_applied: cnt((r) => r.pathDiscountApplied),
    subdomain_penalized: cnt((r) => r.globalEvidenceTier.includes("subdomain_x10")),
  };
  stats.any_public_rank_pct = pyRound((100 * stats.any_public_rank) / results.length, 2);
  writeFileSync(join(outDir, "coverage-stats.json"), JSON.stringify(stats, null, 1) + "\n", "utf8");
  console.log(JSON.stringify(stats, null, 1));
  return stats;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2));
}
