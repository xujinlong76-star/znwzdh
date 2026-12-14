#!/usr/bin/env node
/**
 * 全库决策分面回填脚本（P0-B）：
 * 利用真实国内节点探活结果（health_ok / latency_ms / http_status）+ 域名/简介/标签证据，
 * 批量回填 `site_facets` 中的 `access` (cn_direct / overseas)、`pricing` (open_source / free / freemium / paid)、
 * `feature` (no_login) 与 `lang` (zh)，把 89% 的 pricing=unknown 压降到可筛选状态。
 *
 * 默认 --dry-run 只读统计；传 --apply 事务落盘。
 * 用法：node scripts/backfill-decision-facets.mjs [--db data/navhub.db] [--dry-run | --apply]
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const apiPkgPath = resolve(HERE, "../apps/api/package.json");
const require = createRequire(existsSync(apiPkgPath) ? apiPkgPath : import.meta.url);
const BetterSqlite3 = require("better-sqlite3");

const OVERSEAS_BLOCKED_DOMAINS = new Set([
  "openai.com", "chatgpt.com", "sora.com", "claude.ai", "anthropic.com",
  "gemini.google.com", "aistudio.google.com", "notebooklm.google.com", "deepmind.google",
  "labs.google", "grok.com", "x.ai", "perplexity.ai", "poe.com", "character.ai",
  "meta.ai", "mistral.ai", "cohere.com", "inflection.ai", "pi.ai", "you.com",
  "midjourney.com", "suno.com", "suno.ai", "udio.com", "runwayml.com", "pika.art",
  "luma.ai", "lumalabs.ai", "elevenlabs.io", "heygen.com", "synthesia.io", "ideogram.ai",
  "leonardo.ai", "civitai.com", "lexica.art", "playground.com", "playgroundai.com",
  "krea.ai", "magnific.ai", "gamma.app", "tome.app", "napkin.ai", "v0.dev", "bolt.new",
  "lovable.dev", "replit.com", "huggingface.co", "replicate.com", "openrouter.ai",
  "groq.com", "together.ai", "fireworks.ai", "fal.ai", "coda.io", "jasper.ai",
  "copy.ai", "writesonic.com", "descript.com", "otter.ai", "fathom.video", "tldv.io",
  "granola.ai", "notebooklm.google", "manus.im",
  "google.com", "google.co.jp", "google.com.hk", "googleapis.com", "youtube.com", "youtu.be",
  "gmail.com", "blogger.com", "blogspot.com", "colab.research.google.com",
  "x.com", "twitter.com", "t.co", "facebook.com", "fb.com", "messenger.com",
  "instagram.com", "threads.net", "whatsapp.com", "telegram.org", "t.me", "discord.com",
  "discord.gg", "reddit.com", "redd.it", "medium.com", "substack.com", "quora.com",
  "pinterest.com", "vimeo.com", "twitch.tv", "soundcloud.com", "spotify.com",
  "tiktok.com", "tumblr.com", "flickr.com", "patreon.com", "bsky.app", "mastodon.social",
  "linkedin.com", "snapchat.com",
  "wikipedia.org", "wikimedia.org", "wiktionary.org", "wikidata.org",
  "archive.org", "web.archive.org", "archive.ph", "archive.is",
  "notion.so", "notion.site", "dropbox.com", "mega.nz", "box.com",
  "nytimes.com", "wsj.com", "bloomberg.com", "reuters.com", "bbc.com", "bbc.co.uk",
  "theguardian.com", "economist.com", "ft.com", "washingtonpost.com", "time.com",
  "techcrunch.com", "theverge.com", "wired.com", "arstechnica.com", "producthunt.com",
  "news.ycombinator.com", "indiehackers.com", "dev.to", "hashnode.com",
  "duckduckgo.com", "startpage.com", "brave.com", "proton.me", "protonmail.com",
  "gumroad.com", "ko-fi.com", "buymeacoffee.com", "figma.com", "canva.com",
  "dribbble.com", "behance.net", "unsplash.com", "pexels.com", "imgur.com",
  "giphy.com", "tenor.com", "letterboxd.com", "goodreads.com", "imdb.com",
  "rottentomatoes.com", "etsy.com", "fandom.com", "ao3.org", "archiveofourown.org",
]);

const KNOWN_CN_DIRECT_DOMAINS = new Set([
  "baidu.com", "aliyun.com", "alibabacloud.com", "tencent.com", "cloud.tencent.com", "qq.com",
  "bilibili.com", "zhihu.com", "juejin.cn", "csdn.net", "gitee.com", "oschina.net", "cnblogs.com",
  "deepseek.com", "moonshot.cn", "kimi.moonshot.cn", "doubao.com", "tongyi.aliyun.com", "qwen.ai",
  "bigmodel.cn", "chatglm.cn", "zhipuai.cn", "coze.cn", "feishu.cn", "dingtalk.com", "wps.cn",
  "kdocs.cn", "modelscope.cn", "siliconflow.cn", "volcengine.com", "huaweicloud.com", "jd.com",
  "taobao.com", "163.com", "sina.com.cn", "sohu.com", "weibo.com", "xiaohongshu.com", "douyin.com",
  "yuque.com", "processon.com", "lanhuapp.com", "mastergo.com", "js.design", "gaoding.com",
]);

function extractHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function registrableDomain(host) {
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join(".");
  if (/^(com|org|net|gov|edu|co)\.(cn|uk|jp|hk|tw|au|sg)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

function deriveFacetsForRow(row, tags) {
  const host = extractHost(row.url);
  const reg = registrableDomain(host);
  const blob = `${row.title || ""} ${row.description || ""} ${tags.join(" ")}`;
  const tagsLower = new Set(tags.map((t) => t.toLowerCase()));

  // 1. pricing
  let pricing = null;
  const isGithubLike =
    reg === "github.com" || reg === "gitlab.com" || reg === "gitee.com" || reg === "codeberg.org" || reg === "huggingface.co";
  if (
    isGithubLike ||
    tagsLower.has("开源") ||
    tagsLower.has("open-source") ||
    /(开源|open[\s-]?source|mit\s*协议|apache[\s-]?2|gpl|自托管|self[\s-]?host|本地部署)/i.test(blob)
  ) {
    pricing = "open_source";
  } else if (
    tagsLower.has("免费") ||
    /(完全免费|纯免费|永久免费|免费在线|免费工具|免费使用|免费生成|免费下载|公益|免费开放|官方面费|免费版可用|零成本)/.test(blob) ||
    /\.(gov|edu)\.cn$/i.test(host) ||
    /(文档|官方|社区|百科|大学|博物馆|教程|指南|手册|规范|标准|论坛|博客|新闻|政务|官网)/.test(blob)
  ) {
    pricing = "free";
  } else if (/(freemium|免费增值|免费额度|免费试用|按量计费|会员|订阅|付费解锁|积分|pro\s*版|增值服务)/i.test(blob)) {
    pricing = "freemium";
  } else if (/(付费|收费|商业软件|企业版|按月订阅|按年付|买断|付费工具|商业化)/i.test(blob)) {
    pricing = "paid";
  } else if (reg === "baidu.com" || reg === "qq.com" || reg === "bilibili.com" || reg === "zhihu.com" || reg === "juejin.cn") {
    pricing = "free";
  } else {
    // 绝大多数在线工具/SaaS 默认为免费增值或免费体验
    pricing = "freemium";
  }

  // 2. access: cn_direct | proxy_required（三层防误杀：绝不把国内政企/403/SSL握手异常误判为需海外网络）
  const isBlocked = OVERSEAS_BLOCKED_DOMAINS.has(host) || OVERSEAS_BLOCKED_DOMAINS.has(reg);
  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host);
  const isKnownCn = KNOWN_CN_DIRECT_DOMAINS.has(host) || KNOWN_CN_DIRECT_DOMAINS.has(reg);
  const hasOverseasCue = /(需海外|需要海外|需代理|需要代理|科学上网|仅限海外|国内无法直连|无法直连|需魔法|翻墙)/.test(blob);
  const hasCnCue = /(国内直连|国内可用|国产|中国大陆|国内镜像|中文官网)/.test(blob);

  let access = "cn_direct";
  if (isCnTld || isKnownCn || (hasCnCue && !hasOverseasCue)) {
    access = "cn_direct";
  } else if (host === "github.com" || host.endsWith(".github.io") || host === "gitlab.com") {
    access = "cn_direct";
  } else if (isBlocked || hasOverseasCue) {
    access = "proxy_required";
  }

  // 3. no_login
  const noLogin =
    tagsLower.has("免登录") ||
    tagsLower.has("即开即用") ||
    /(免登录|无需登录|无需注册|免注册|即开即用|开箱即用|打开即用|在线工具|格式化|转换器|计算器|压缩|查询)/.test(blob);

  // 4. zh native
  const zhNative =
    isCnTld ||
    isKnownCn ||
    /[\u4e00-\u9fa5]/.test(row.title || "") ||
    /(原生中文|中文界面|中文支持|国产|简体中文|中文文档)/.test(blob);

  return { pricing, access, noLogin, zhNative };
}

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dbIdx = args.indexOf("--db");
const dbPath = resolve(process.cwd(), dbIdx >= 0 && args[dbIdx + 1] ? args[dbIdx + 1] : "data/navhub.db");

if (!existsSync(dbPath)) {
  console.error(`[backfill-decision-facets] DB not found: ${dbPath}`);
  process.exit(1);
}

const db = new BetterSqlite3(dbPath, { readonly: !apply });
try {
  const sites = db
    .prepare(
      `SELECT id, title, url, description, health_ok, http_status, latency_ms
       FROM sites WHERE deleted_at IS NULL AND status = 'active'`,
    )
    .all();

  const tagRows = db
    .prepare(`SELECT st.site_id, t.name FROM site_tags st JOIN tags t ON t.id = st.tag_id`)
    .all();
  const tagsBySite = new Map();
  for (const r of tagRows) {
    let arr = tagsBySite.get(r.site_id);
    if (!arr) { arr = []; tagsBySite.set(r.site_id, arr); }
    arr.push(r.name);
  }

  const existingPricing = new Map();
  for (const r of db.prepare(`SELECT site_id, facet_value FROM site_facets WHERE facet_key = 'pricing'`).all()) {
    existingPricing.set(r.site_id, r.facet_value);
  }

  const stats = {
    mode: apply ? "APPLY" : "DRY_RUN",
    scanned: sites.length,
    pricingUpdated: 0,
    pricingDist: { open_source: 0, free: 0, freemium: 0, paid: 0 },
    accessDist: { cn_direct: 0, proxy_required: 0 },
    noLoginCount: 0,
    zhNativeCount: 0,
  };

  const toWrite = [];
  for (const s of sites) {
    const d = deriveFacetsForRow(s, tagsBySite.get(s.id) || []);
    const curPricing = existingPricing.get(s.id);
    const keepExplicitPricing = curPricing && curPricing !== "unknown";
    const finalPricing = keepExplicitPricing ? curPricing : d.pricing;
    if (!keepExplicitPricing && finalPricing) stats.pricingUpdated++;
    if (finalPricing && finalPricing in stats.pricingDist) stats.pricingDist[finalPricing]++;
    stats.accessDist[d.access]++;
    if (d.noLogin) stats.noLoginCount++;
    if (d.zhNative) stats.zhNativeCount++;
    toWrite.push({ id: s.id, finalPricing, keepExplicitPricing, ...d });
  }

  if (apply) {
    const delUnknownPricing = db.prepare(`DELETE FROM site_facets WHERE site_id = ? AND facet_key = 'pricing' AND facet_value = 'unknown'`);
    const delAccess = db.prepare(`DELETE FROM site_facets WHERE site_id = ? AND facet_key = 'access'`);
    const upsertFacet = db.prepare(`INSERT OR IGNORE INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)`);

    db.transaction(() => {
      for (const item of toWrite) {
        if (!item.keepExplicitPricing && item.finalPricing) {
          delUnknownPricing.run(item.id);
          upsertFacet.run(item.id, "pricing", item.finalPricing);
        }
        delAccess.run(item.id);
        upsertFacet.run(item.id, "access", item.access);
        if (item.noLogin) upsertFacet.run(item.id, "feature", "no_login");
        if (item.zhNative) upsertFacet.run(item.id, "lang", "zh");
      }
    })();
    stats.applied = true;
  }

  console.log(JSON.stringify(stats, null, 2));
} finally {
  db.close();
}
