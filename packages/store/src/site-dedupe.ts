/**
* 站点去重 v4（2026-12-02）：存量重复合并 + url_key 守卫底座。
*
* 背景：v3 taxonomy 清洗的 canonical key 刻意保留 www/scheme/query 且要求标题
* 全等，www/裸域、http/https、语言路径等变体重复漏网。2026-12-02 实况盘点
* （6,040 站）：键相等 22 组、同主机同标题路径变体 20 组、重定向指向另一条目
* 25 条、跨域同名迁移若干（证据见 verify-logs/site-dedupe-1202/plan.md）。
*
* 本模块三部分：
* 1. `planSiteDedupe` 纯函数规划：R1 键相等 / R2 同主机同标题路径变体 /
* MANUAL 人工核实对（按去重键指定）/ R3 重定向证据（标题核心相等）。
* 只产出可证明的合并对；执行期逐对复核证明与附属数据冲突，冲突跳过并记录。
* 2. `mergeSitePair` 附属数据无损迁移：收藏/标签/刻面/关系/事件/健康/归档/
* 上报/候选/待找/关注/唯一附属表/合集/用户画像/治理提案/类目重映射/
* 对照快照/别名全覆盖；被删行整行归档进保留行 metadata，旧 id 写别名表。
* 3. `dedupeSitesV4` 迁移入口：补 url_key 列 → 规划 → 合并 → 回填 url_key →
* 建部分唯一索引 sites_url_key_uniq。索引建失败不砖启动（仓储层 JS 守卫
* 仍生效），失败写 migration_failures 诊断台账。
*/
import { siteDedupeKey} from "@navhub/core";
import { buildIndexFields} from "./repository/dialect.ts";
import { toPgSql} from "./repository/dialect.ts";
import { recordMigrationFailure, tableColumns, withMigrationTransaction} from "./migrate.ts";

import type { Dialect } from "./driver.ts";

type Db = { dialect: Dialect; sqlite?: any; pg?: any };
type Row = Record<string, any>;
type Read = (sql: string, params?: unknown[]) => Promise<Row[]>;
type Write = (sql: string, params?: unknown[]) => Promise<void>;

export interface DedupeSiteRow {
id: string;
url: string;
title: string;
category_id: string;
sub_category_id: string | null;
status: string;
health_ok: number | null;
http_status: number | null;
redirect_to: string | null;
description: string | null;
icon_key: string | null;
popularity_score?: number | null;
popularity_pin?: number | boolean | null;
created_at: number;
}

export type DedupeRule = "R1" | "R2" | "R3" | "MANUAL";

export interface DedupePair {
keepId: string;
dupId: string;
rule: DedupeRule;
reason: string;
/** 保留行最终 URL（规范形）；缺省由规划器按组内证据计算 */
canonicalUrl?: string;
/** 分类覆盖（跨分类组中更贴切的类目）；缺省保留行原分类 */
categoryId?: string;
/** max=组内最高分（默认）；keep=保留行自身分数（仓库页/已下线页不捐分） */
scoreMode: "max" | "keep";
/** MANUAL 对的键规格（执行期复核用） */
manualDupKey?: string;
manualKeepKey?: string;
}

export interface DedupeConflict {
keepId: string;
dupId: string;
rule: DedupeRule;
reason: string;
detail: string;
}

export interface DedupePlan {
pairs: DedupePair[];
/** 人工对因键缺失/已被合并而跳过（记录用） */
skippedManual: Array<{ dupKey: string; keepKey: string; reason: string}>;
}

/** 规范化标题：NFKC + 空白折叠 + 小写（与 v3 normalizedSiteTitle 同口径） */
export function normalizedDedupeTitle(title: unknown): string {
return String(title?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

const TITLE_SUFFIX_RE =
/[\s\-–—|·:：,，(（【\[]*(官网|官方网站|官方站点|官方|official site|official website|official|home|homepage|在线|免费|平台|网站|入口|登录|中文版|国内版|国际版|app|web版|网页版).*$/i;

/** 标题核心：规范化后再剥通用后缀（官网/官方/平台…），用于跨域同名判定 */
export function dedupeTitleCore(title: unknown): string {
let s = normalizedDedupeTitle(title);
s = s.replace(/\([^)]*\)|（[^）]*）/g, " ").replace(/\s+/g, " ").trim();
s = s.replace(TITLE_SUFFIX_RE, "").replace(/[\s\-–—|·:：,，()（）\[\]]+$/g, "").trim();
return s;
}

const LANGUAGE_SEGMENTS = new Set([
"zh", "zh-cn", "zh-tw", "zh-hk", "cn", "en", "en-us", "en-gb", "us", "tw", "hk",
"ja", "jp", "ko", "kr", "de", "fr", "es", "pt", "ru", "ar", "hi", "id", "vi",
"th", "tr", "nl", "it", "pl", "uk", "global", "intl",
]);

// 把去重键拆成 主机[:端口] / 路径段 / 查询串 三部分
function keyParts(key: string): { hostPort: string; segments: string[]; query: string} {
const qIdx = key.indexOf("?");
const query = qIdx >= 0? key.slice(qIdx + 1): "";
const pathPart = qIdx >= 0? key.slice(0, qIdx): key;
const slash = pathPart.indexOf("/");
const hostPort = slash >= 0? pathPart.slice(0, slash): pathPart;
const segments = slash >= 0? pathPart.slice(slash + 1).split("/").filter(Boolean): [];
return { hostPort, segments, query};
}

// 一方路径段是另一方的前缀（短者逐段相等）
function isPrefixPath(a: string[], b: string[]): boolean {
const [short, long] = a.length <= b.length? [a, b]: [b, a];
return short.every((seg, i) => seg === long[i]);
}

// 剥掉首段语言段（zh/en/ja…），路径变体比对用
function stripLanguageSegment(segments: string[]): string[] {
if (segments.length > 0 && LANGUAGE_SEGMENTS.has(segments[0]!.toLowerCase())) return segments.slice(1);
return segments;
}

/** R2 路径关系：前缀关系，或剥一层语言段后相等/前缀 */
export function dedupePathRelation(aKey: string, bKey: string): boolean {
const a = keyParts(aKey);
const b = keyParts(bKey);
if (a.hostPort!== b.hostPort) return false;
if (a.query && b.query && a.query!== b.query) return false;
if (isPrefixPath(a.segments, b.segments)) return true;
const aStripped = stripLanguageSegment(a.segments);
const bStripped = stripLanguageSegment(b.segments);
return isPrefixPath(aStripped, bStripped) && (aStripped.length!== a.segments.length || bStripped.length!== b.segments.length);
}

// 幸存者打分：置顶最高，其次热度分、active、健康、重定向、描述、图标、引用数加权
function survivorRank(row: DedupeSiteRow, refCounts: Map<string, number>): number {
let score = 0;
if (row.popularity_pin) score += 1_000_000;
score += (Number(row.popularity_score?? 0) || 0) * 100;
if (row.status === "active") score += 500;
if (row.health_ok) score += 200;
if (row.http_status!= null && row.http_status >= 200 && row.http_status < 400) score += 100;
if (!row.redirect_to) score += 80;
score += Math.min(String(row.description?? "").length, 120);
if (row.icon_key) score += 50;
score += Math.min(refCounts.get(row.id)?? 0, 50);
if (/^https:/i.test(row.url)) score += 10;
score -= keyParts(siteDedupeKey(row.url)).segments.length * 5;
return score;
}

// 按打分选保留行；同分时创建时间早者胜，再同分按 id 排序
function pickSurvivor(group: DedupeSiteRow[], refCounts: Map<string, number>): DedupeSiteRow {
return [...group].sort(
(a, b) =>
survivorRank(b, refCounts) - survivorRank(a, refCounts) ||
Number(a.created_at) - Number(b.created_at) ||
String(a.id).localeCompare(String(b.id)),
)[0]!;
}

/**
* 组内规范 URL：优先不重定向的成员（https、路径短、排名高者优先）；
* 全部成员都重定向时用保留行 URL 并升 https。
*/
function canonicalUrlForGroup(group: DedupeSiteRow[], keep: DedupeSiteRow, refCounts: Map<string, number>): string {
// 覆盖按任一成员键命中：幸存者可能是中文版行（键带语言段），只查保留行键会漏
for (const member of [keep, ...group]) {
const override = CANONICAL_URL_OVERRIDES[siteDedupeKey(member.url)];
if (override) return override;
}
const nonRedirecting = group.filter((r) =>!r.redirect_to);
const candidates = nonRedirecting.length > 0? nonRedirecting: [keep];
const sorted = [...candidates].sort((a, b) => {
const httpsDelta = Number(/^https:/i.test(b.url)) - Number(/^https:/i.test(a.url));
if (httpsDelta!== 0) return httpsDelta;
const segDelta = keyParts(siteDedupeKey(a.url)).segments.length - keyParts(siteDedupeKey(b.url)).segments.length;
if (segDelta!== 0) return segDelta;
return survivorRank(b, refCounts) - survivorRank(a, refCounts);
});
const chosen = sorted[0]!.url;
return chosen.replace(/^http:/i, "https:");
}

/**
* MANUAL 跨域对的规范 URL：只能取保留行一侧的 URL。被吸收方是旧域名/
* 仿冒域名/仓库页，绝不能成为幸存者的规范 URL（演练实测：探探组曾误选
* thetantanapp.com）。保留行自身 www→裸域同键重定向时，取重定向落地形。
*/
function manualCanonicalUrl(keep: DedupeSiteRow): string {
const redirectTo = keep.redirect_to ? String(keep.redirect_to) : "";
if (redirectTo && siteDedupeKey(redirectTo) === siteDedupeKey(keep.url)) {
return redirectTo.replace(/^http:/i, "https:");
}
return String(keep.url).replace(/^http:/i, "https:");
}

/** 跨分类组分类覆盖（按保留行去重键）：被合并方分类明显更贴切时点名改分类 */
export const DEDUPE_CATEGORY_OVERRIDES: Record<string, string> = {
"rust-lang.org": "reg-languages-and-runtimes",
"todoist.com": "reg-tasks-and-todo",
"36kr.com": "reg-tech-news",
"movie.douban.com": "reg-ratings-and-reviews",
"xmind.cn": "reg-mindmaps-and-boards",
"scale.com": "reg-models-and-datasets",
"huggingface.co/papers": "reg-literature-search",
"sentry.io": "reg-observability-and-monitoring",
};

/** 规范 URL 覆盖（按保留行去重键）：语言变体组保留中文版等人工判定 */
export const CANONICAL_URL_OVERRIDES: Record<string, string> = {
"docs.python.org/3": "https://docs.python.org/zh-cn/3/",
};

export interface ManualDedupePair {
dupKey: string;
keepKey: string;
reason: string;
canonicalUrl?: string;
categoryId?: string;
scoreMode?: "max" | "keep";
}

/**
* 人工核实对（2026-12-02 实况盘点 + HTTP 落地证据逐对核实）。
* 按去重键指定：任一侧键不存在或已被先行规则合并时跳过并记录。
*/
export const MANUAL_DEDUPE_PAIRS: ManualDedupePair[] = [
// 改名 / 收购 / 域名迁移（HTTP 落地实证）
{ dupKey: "windsurf.ai", keepKey: "devin.ai/desktop", reason: "Windsurf 已并入 Devin，windsurf.ai 落地 devin.ai/desktop"},
{ dupKey: "usegalileo.ai", keepKey: "stitch.google.com", reason: "Galileo AI 被 Google 收购改 Stitch，旧域名落地 stitch.google.com"},
{ dupKey: "fact.qq.com", keepKey: "qq.com", reason: "腾讯较真平台下线，fact.qq.com 落地腾讯网首页", scoreMode: "keep"},
{ dupKey: "gjzwfw.gov.cn", keepKey: "gjzwfw.www.gov.cn", reason: "国家政务服务平台旧域名跳政府网首页，平台本体在 gjzwfw.www.gov.cn"},
{ dupKey: "ele.me", keepKey: "taobaoshangou.ele.me", reason: "饿了么改名淘宝闪购，ele.me 落地 taobaoshangou.ele.me", categoryId: "reg-grocery-and-delivery"},
{ dupKey: "github.com/QwenLM/Qwen2.5", keepKey: "github.com/QwenLM/Qwen3", reason: "Qwen2.5 仓库重定向到 Qwen3 仓库"},
{ dupKey: "github.com/hiyouga/LLaMA-Factory", keepKey: "github.com/hiyouga/LlamaFactory", reason: "仓库改名重定向 LLaMA-Factory → LlamaFactory"},
{ dupKey: "openshift.com", keepKey: "redhat.com/en/technologies/cloud-computing/openshift", reason: "openshift.com 落地红帽 OpenShift 产品页"},
{ dupKey: "klingai.kuaishou.com", keepKey: "klingai.com/app", reason: "可灵旧域名落地 klingai.com/app"},
{ dupKey: "paipai.jd.com", keepKey: "paipai.com", reason: "拍拍京东域名落地 paipai.com"},
{ dupKey: "picc.com", keepKey: "picc.com.cn", reason: "人保旧域名落地 picc.com.cn"},
{ dupKey: "turborepo.com", keepKey: "turborepo.dev", reason: "Turborepo 域名迁移.com →.dev"},
{ dupKey: "aliyundrive.com", keepKey: "alipan.com", reason: "阿里云盘改名 alipan，两域名同产品"},
{ dupKey: "zoom.us", keepKey: "zoom.com/zh-cn", reason: "zoom.us 落地 zoom.com，与中文站条目同产品", canonicalUrl: "https://www.zoom.com/"},
{ dupKey: "drawio.com", keepKey: "app.diagrams.net", reason: "draw.io 官网与应用同产品，保留可直接使用的应用入口"},
{ dupKey: "fmprc.gov.cn", keepKey: "mfa.gov.cn", reason: "外交部双域名同站，mfa.gov.cn 为现行官网", categoryId: "reg-official-releases"},
{ dupKey: "sourcehut.org", keepKey: "sr.ht", reason: "SourceHut 项目站与服务站同站，保留服务入口 sr.ht"},
{ dupKey: "docs.superhuman.com", keepKey: "coda.io", reason: "Coda 文档已并入 Superhuman 且跳登录，保留产品站 coda.io"},
{ dupKey: "tricentis.com/products", keepKey: "tabnine.com", reason: "tabnine.com 301 落地 tricentis.com/products，两条同落地"},
{ dupKey: "bj.58.com", keepKey: "58.com", reason: "58 同城城市子域与主站同站", categoryId: "reg-local-services"},
{ dupKey: "news.mydrivers.com", keepKey: "mydrivers.com", reason: "快科技新闻子域与主站同站", categoryId: "reg-tech-news"},
{ dupKey: "h5.caiyunapp.com", keepKey: "caiyunapp.com", reason: "彩云天气移动版与主站同站"},
{ dupKey: "thetantanapp.com", keepKey: "tantanapp.com", reason: "疑似仿冒域名（无评分证据），保留官方 tantanapp.com"},
{ dupKey: "hteacher.net", keepKey: "jiaoshi.huatu.com", reason: "华图教师旧域名 DNS 已失效（双路 ENOTFOUND），现行站为 jiaoshi.huatu.com", categoryId: "reg-exam-prep"},
{ dupKey: "cn.bing.com/translator", keepKey: "bing.com/translator", reason: "必应翻译区域子域落地主域 translator"},
{ dupKey: "cherry-studio.net", keepKey: "cherryai.com.cn", reason: "cherry-studio.net TLS 握手失败，保留可达且有评分证据的 cherryai.com.cn"},
{ dupKey: "x.ai", keepKey: "grok.com", reason: "x.ai 条目题为 Grok，与 grok.com 产品站重复"},
{ dupKey: "seedance.ai", keepKey: "seed.bytedance.com/en/seedance", reason: "Seedance 官方为字节 Seed 站", categoryId: "reg-ai-video-generation"},
{ dupKey: "registry.npmmirror.com", keepKey: "npmmirror.com", reason: "npmmirror 注册表端点与镜像站主页同服务"},
// about 页与产品站同站（保留产品站为规范入口，R3 重定向方向会选反，故人工指定）
{ dupKey: "about.gitlab.com", keepKey: "gitlab.com", reason: "GitLab about 页与产品站同站，保留 gitlab.com", canonicalUrl: "https://gitlab.com/"},
{ dupKey: "about.gitea.com", keepKey: "gitea.com", reason: "Gitea about 页与产品站同站，保留 gitea.com", canonicalUrl: "https://gitea.com/", categoryId: "reg-code-hosting"},
// GitHub 仓库页与产品站同产品（分数取产品站自身：仓库分是目录折扣分）
{ dupKey: "github.com/cline/cline", keepKey: "cline.bot", reason: "Cline 仓库页与产品站同产品", scoreMode: "keep"},
{ dupKey: "github.com/apache/doris", keepKey: "doris.apache.org", reason: "Apache Doris 仓库页与官网同产品", scoreMode: "keep"},
{ dupKey: "github.com/Mintplex-Labs/anything-llm", keepKey: "anythingllm.com", reason: "AnythingLLM 仓库页与产品站同产品", scoreMode: "keep", categoryId: "reg-chat-assistants"},
{ dupKey: "github.com/rustdesk/rustdesk", keepKey: "rustdesk.com", reason: "RustDesk 仓库页与产品站同产品", scoreMode: "keep"},
{ dupKey: "github.com/Significant-Gravitas/AutoGPT", keepKey: "agpt.co", reason: "AutoGPT 仓库页与产品站同产品", scoreMode: "keep"},
// 语言/入口路径变体（标题不等，R2 不覆盖）
{ dupKey: "nodejs.org/en", keepKey: "nodejs.org", reason: "Node.js 语言路径与根同站", canonicalUrl: "https://nodejs.org/"},
{ dupKey: "blush.design/zh-CN", keepKey: "blush.design", reason: "Blush 语言路径与根同站"},
{ dupKey: "proxmox.com", keepKey: "proxmox.com/en/proxmox-virtual-environment/overview", reason: "Proxmox VE 条目指向公司首页，产品页条目更准确", canonicalUrl: "https://www.proxmox.com/en/products/proxmox-virtual-environment/overview"},
{ dupKey: "yizhuan5.com", keepKey: "yizhuan5.com/app", reason: "易撰根路径落地 /app/，与应用条目同站"},
// Adobe 产品页与应用站同产品
{ dupKey: "adobe.com/products/podcast.html", keepKey: "podcast.adobe.com", reason: "Adobe Podcast 旧产品页已 404，应用站在 podcast.adobe.com", scoreMode: "keep"},
{ dupKey: "adobe.com/products/firefly.html", keepKey: "firefly.adobe.com", reason: "Firefly 营销页与应用站同产品，保留应用入口"},
// R3 备份（重定向+标题核心相等本可自动合并；redirect_to 缺失时由人工对兜底）
{ dupKey: "nomadproject.io", keepKey: "developer.hashicorp.com/nomad", reason: "Nomad 旧站落地 HashiCorp 开发者站"},
{ dupKey: "anthropic.com/claude-code", keepKey: "claude.com/product/claude-code", reason: "Claude Code 页面迁移 anthropic.com → claude.com"},
{ dupKey: "notion.so", keepKey: "notion.com", reason: "Notion 域名迁移 notion.so → notion.com"},
{ dupKey: "appflowy.io", keepKey: "appflowy.com", reason: "AppFlowy 域名迁移.io →.com"},
{ dupKey: "v0.dev", keepKey: "v0.app", reason: "v0 域名迁移 v0.dev → v0.app"},
{ dupKey: "runwayml.com", keepKey: "runway.com", reason: "Runway 域名迁移 runwayml.com → runway.com"},
{ dupKey: "fastgpt.in", keepKey: "fastgpt.io", reason: "FastGPT 域名迁移.in →.io", categoryId: "reg-vector-db-and-rag"},
{ dupKey: "yiyan.baidu.com", keepKey: "wenxin.baidu.com", reason: "文心一言旧域名落地 wenxin.baidu.com"},
{ dupKey: "playground.com", keepKey: "playgroundai.com", reason: "Playground 域名迁移 playground.com → playgroundai.com", categoryId: "reg-ai-image-generation"},
{ dupKey: "news.sciencenet.cn", keepKey: "sciencenet.cn", reason: "科学网新闻子域落地主站"},
];

/** URL 修复（非合并）：条目保留，URL 改到现行落地页 */
export const MANUAL_URL_FIXES: Array<{ fromKey: string; toUrl: string; reason: string}> = [
{
fromKey: "turbopack.dev",
toUrl: "https://nextjs.org/docs/app/api-reference/turbopack",
reason: "turbopack.dev 现落地 webpack.js.org；Turbopack 文档已并入 Next.js 文档",
},
{
fromKey: "kit.svelte.dev",
toUrl: "https://svelte.dev/docs/kit",
reason: "SvelteKit 文档并入 svelte.dev（与 Svelte 本体是不同产品，保留条目修 URL）",
},
];

/**
 * 去重规划（纯函数）：R1 键相等 → R2 同主机同标题路径变体 → MANUAL 人工对 → R3 重定向证据。
 * 后序规则只看「幸存池」（已被合并的 dup 不再参与），保证每条 dup 只被合并一次。
 */
export function planSiteDedupe(
  rows: DedupeSiteRow[],
  refCounts: Map<string, number> = new Map(),
  manualPairs: ManualDedupePair[] = MANUAL_DEDUPE_PAIRS,
): DedupePlan {
  const pairs: DedupePair[] = [];
  const skippedManual: DedupePlan["skippedManual"] = [];
  const pool = new Map<string, DedupeSiteRow>();
  for (const row of rows) pool.set(row.id, row);
// 行的去重键：URL 经 siteDedupeKey 归一化
  const keyOf = (row: DedupeSiteRow) => siteDedupeKey(row.url);

// 一组重复行产出合并对：选幸存者、算规范 URL，其余行逐一记为 dup 并移出幸存池
  const addGroupPairs = (group: DedupeSiteRow[], rule: DedupeRule, reason: string) => {
    const keep = pickSurvivor(group, refCounts);
    const canonicalUrl = canonicalUrlForGroup(group, keep, refCounts);
    const categoryOverride = DEDUPE_CATEGORY_OVERRIDES[keyOf(keep)];
    const spansCategories = new Set(group.map((r) => r.category_id)).size > 1;
    for (const dup of group) {
      if (dup.id === keep.id) continue;
      pairs.push({
        keepId: keep.id,
        dupId: dup.id,
        rule,
        reason,
        canonicalUrl,
        categoryId: spansCategories && categoryOverride ? categoryOverride : undefined,
        scoreMode: "max",
      });
      pool.delete(dup.id);
    }
  };

  // R1：去重键相等
  const byKey = new Map<string, DedupeSiteRow[]>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (!key) continue;
    const group = byKey.get(key) ?? [];
    group.push(row);
    byKey.set(key, group);
  }
  for (const [key, group] of byKey) {
    if (group.length > 1) addGroupPairs(group, "R1", `去重键相等：${key}`);
  }

  // R2：同主机 + 规范化标题相等 + 路径变体关系（前缀/语言段）+ query 兼容
  const byHostTitle = new Map<string, DedupeSiteRow[]>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    const title = normalizedDedupeTitle(row.title);
    if (!key || !title) continue;
    const groupKey = keyParts(key).hostPort + "\u0000" + title;
    const group = byHostTitle.get(groupKey) ?? [];
    group.push(row);
    byHostTitle.set(groupKey, group);
  }
  for (const group of byHostTitle.values()) {
    if (group.length < 2) continue;
    // 路径关系是等价闭包：按关系连通分量分组（组内两两不必直接相关）
    const clusters: DedupeSiteRow[][] = [];
    for (const row of group) {
      const home = clusters.find((c) => c.some((m) => dedupePathRelation(keyOf(m), keyOf(row))));
      if (home) home.push(row);
      else clusters.push([row]);
    }
    for (const cluster of clusters) {
      if (cluster.length > 1) {
        addGroupPairs(cluster, "R2", `同主机同标题路径变体：${keyParts(keyOf(cluster[0]!)).hostPort}「${cluster[0]!.title}」`);
      }
    }
  }

  // MANUAL：人工核实对（先于 R3，人工指定的幸存方向优先）
  const poolByKey = new Map<string, DedupeSiteRow>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (key && !poolByKey.has(key)) poolByKey.set(key, row);
  }
  for (const manual of manualPairs) {
    const dup = poolByKey.get(manual.dupKey);
    const keep = poolByKey.get(manual.keepKey);
    if (!dup || !keep || dup.id === keep.id) {
      skippedManual.push({
        dupKey: manual.dupKey,
        keepKey: manual.keepKey,
        reason: !dup ? "dup 键不存在或已被合并" : !keep ? "keep 键不存在或已被合并" : "dup 与 keep 同行",
      });
      continue;
    }
    pairs.push({
      keepId: keep.id,
      dupId: dup.id,
      rule: "MANUAL",
      reason: manual.reason,
      canonicalUrl: manual.canonicalUrl ?? manualCanonicalUrl(keep),
      categoryId: manual.categoryId,
      scoreMode: manual.scoreMode ?? "max",
      manualDupKey: manual.dupKey,
      manualKeepKey: manual.keepKey,
    });
    pool.delete(dup.id);
    poolByKey.delete(manual.dupKey);
  }

  // R3：重定向证据——dup.redirect_to 的去重键等于 keep 的去重键，且标题核心相等
  const r3Targets = new Map<string, DedupeSiteRow>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (key && !r3Targets.has(key)) r3Targets.set(key, row);
  }
  for (const dup of [...pool.values()]) {
    if (!dup.redirect_to) continue;
    const targetKey = siteDedupeKey(dup.redirect_to);
    if (!targetKey || targetKey === keyOf(dup)) continue;
    const keep = r3Targets.get(targetKey);
    if (!keep || keep.id === dup.id || !pool.has(keep.id)) continue;
    const dupCore = dedupeTitleCore(dup.title);
    if (!dupCore || dupCore !== dedupeTitleCore(keep.title)) continue;
    pairs.push({
      keepId: keep.id,
      dupId: dup.id,
      rule: "R3",
      reason: `重定向证据：${dup.url} → ${dup.redirect_to}，标题核心「${dupCore}」相等`,
      canonicalUrl: keep.url,
      scoreMode: "max",
    });
    pool.delete(dup.id);
  }

  return { pairs, skippedManual };
}

/** 执行期复核：合并对的证明在写前是否仍成立（防规划后数据被并发改动） */
export function verifyDedupePairProof(pair: DedupePair, keep: DedupeSiteRow, dup: DedupeSiteRow): boolean {
  const keepKey = siteDedupeKey(keep.url);
  const dupKey = siteDedupeKey(dup.url);
  switch (pair.rule) {
    case "R1":
      return keepKey !== "" && keepKey === dupKey;
    case "R2":
      return (
        normalizedDedupeTitle(keep.title) !== "" &&
        normalizedDedupeTitle(keep.title) === normalizedDedupeTitle(dup.title) &&
        dedupePathRelation(keepKey, dupKey)
      );
    case "R3":
      return (
        !!dup.redirect_to &&
        siteDedupeKey(dup.redirect_to) === keepKey &&
        dedupeTitleCore(dup.title) !== "" &&
        dedupeTitleCore(dup.title) === dedupeTitleCore(keep.title)
      );
    case "MANUAL":
      return dupKey === pair.manualDupKey && keepKey === pair.manualKeepKey;
  }
}

/* ------------------------------------------------------------------ *
 * 合并执行器
 * ------------------------------------------------------------------ */

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// 解析 JSON 对象字符串；空值返回 {}，非法或非对象返回 null
function parseJsonObject(raw: unknown): Record<string, any> | null {
  if (raw == null || raw === "") return {};
  if (typeof raw !== "string") return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, any>) : null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 解析 JSON 字符串数组；空值返回 []，非法或元素非字符串返回 null
function parseStringArray(raw: unknown): string[] | null {
  if (raw == null || raw === "") return [];
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((v) => typeof v === "string") ? parsed : null;
  } catch {
    return null;
  }
}

// 合并多条备注：去空、去重后换行拼接；全空返回 null
function mergeNotes(...values: unknown[]): string | null {
  const notes = [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))];
  return notes.length > 0 ? notes.join("\n") : null;
}

// 按指定列拼接键分组行（以 NUL 字符分隔各列值）
function groupBy(rows: Row[], columns: string[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const row of rows) {
    const key = columns.map((c) => String(row[c] ?? "")).join("\u0000");
    const list = out.get(key) ?? [];
    list.push(row);
    out.set(key, list);
  }
  return out;
}

const comparable = (row: Row, omitId = false): string =>
  stableJson(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "site_id" && (!omitId || k !== "id"))));

/** 唯一键附属表：(site_id) 或 (owner_identity, site_id) 唯一，内容不同则拒绝合并 */
const UNIQUE_ATTACHMENT_TABLES = ["site_radar", "site_prices", "submission_reviews", "submission_owners"] as const;
// embeddings 不在此列：向量是派生数据（标题/简介/URL 的函数），两行向量不同
// 不构成无损合并障碍——保留行有向量则删被合并方的，没有则改指过去；
// 合并后文本变化的幸存者由 reindex 任务刷新向量（演练实测 17 对曾因此被误跳过）。
/** 直接改指 site_id 的附属表 */
const REPOINT_TABLES = ["events", "health_checks", "site_archives", "site_reports", "site_discovery_candidates"] as const;

export interface MergeContext {
  read: Read;
  write: Write;
  /** 现存表集合（可选表缺失时跳过对应迁移） */
  tables: Set<string>;
  /** sites 现存列集合（古老库缺列时跳过对应写入） */
  siteCols: Set<string>;
  /** sites 是否有 popularity_* 列（知名度分支的列，main 基底可能没有） */
  hasPopularity: boolean;
  now: number;
}

/** 返回空数组才证明该 pair 的附属数据可无损合并（与 v3 同口径，另加两张新表） */
async function attachmentConflicts(ctx: MergeContext, keepId: string, dupId: string): Promise<string[]> {
  const { read, tables } = ctx;
  const reasons: string[] = [];
  const aliases = await read("SELECT * FROM site_id_aliases WHERE old_site_id IN (?,?)", [keepId, dupId]);
  for (const alias of aliases) {
    const oldId = String(alias.old_site_id);
    const canonical = String(alias.canonical_site_id);
    if (oldId === dupId && canonical === keepId) continue;
    reasons.push(`site_id_aliases 已有冲突映射 ${oldId} -> ${canonical}`);
  }

  const favorites = await read("SELECT * FROM favorites WHERE site_id IN (?,?)", [keepId, dupId]);
  for (const rows of groupBy(favorites, ["user_id"]).values()) {
    if (rows.length < 2) continue;
    const a = rows[0]!;
    const b = rows[1]!;
    if (a.folder_id !== b.folder_id || a.deleted_at !== b.deleted_at || parseStringArray(a.tags) === null || parseStringArray(b.tags) === null) {
      reasons.push(`favorites 用户 ${a.user_id} 的文件夹/墓碑状态冲突或 tags 非字符串数组`);
    }
    if (![a.created_at, a.updated_at, b.created_at, b.updated_at].every((v) => Number.isFinite(Number(v)))) {
      reasons.push(`favorites 用户 ${a.user_id} 的时间戳不是有限数值，无法证明合并顺序`);
    }
  }

  const collectionItems = await read("SELECT * FROM collection_items WHERE site_id IN (?,?)", [keepId, dupId]);
  if (collectionItems.some((row) => !Number.isFinite(Number(row.sort)))) {
    reasons.push("collection_items.sort 不是有限数值，无法无损合并排序");
  }

  for (const table of UNIQUE_ATTACHMENT_TABLES) {
    if (!tables.has(table)) continue;
    const rows = await read(`SELECT * FROM ${table} WHERE site_id IN (?,?)`, [keepId, dupId]);
    for (const pair of groupBy(rows, table === "site_prices" ? ["owner_identity"] : []).values()) {
      if (pair.length > 1 && comparable(pair[0]!, table === "site_prices") !== comparable(pair[1]!, table === "site_prices")) {
        reasons.push(`${table} 唯一键冲突且内容不同`);
      }
    }
  }

  const eventCollision = await read(
    `SELECT d.id AS id FROM events d JOIN events k
       ON k.kind = d.kind AND k.site_id = ? AND k.event_id = d.event_id AND k.event_day = d.event_day
     WHERE d.site_id = ? AND d.event_id IS NOT NULL LIMIT 1`,
    [keepId, dupId],
  );
  if (eventCollision.length > 0) reasons.push("events 幂等键在合并后冲突");

  const keepRow = await read("SELECT metadata FROM sites WHERE id = ?", [keepId]);
  if (keepRow[0]) {
    const metadata = parseJsonObject(keepRow[0].metadata);
    if (metadata === null) {
      reasons.push("保留站点 metadata 不是合法 JSON 对象，无法追加合并审计快照");
    } else if (
      (metadata._navhubMigration != null && (typeof metadata._navhubMigration !== "object" || Array.isArray(metadata._navhubMigration))) ||
      (metadata._navhubMigration?.mergedSites != null &&
        (typeof metadata._navhubMigration.mergedSites !== "object" || Array.isArray(metadata._navhubMigration.mergedSites)))
    ) {
      reasons.push("保留站点 metadata._navhubMigration 结构冲突，拒绝覆盖");
    }
  }

  const profiles = await read(
    "SELECT user_id, visited_site_ids, favorite_site_ids FROM user_profiles WHERE visited_site_ids LIKE ? OR favorite_site_ids LIKE ?",
    [`%${dupId}%`, `%${dupId}%`],
  );
  for (const profile of profiles) {
    if (parseStringArray(profile.visited_site_ids) === null || parseStringArray(profile.favorite_site_ids) === null) {
      reasons.push(`user_profiles ${profile.user_id} 的站点 ID 列表不是合法字符串数组`);
      break;
    }
  }

  const proposals = await read("SELECT id, target_id, meta FROM taxonomy_proposals WHERE target_id = ? OR meta LIKE ?", [dupId, `%${dupId}%`]);
  for (const proposal of proposals) {
    if (proposal.meta != null && parseJsonObject(proposal.meta) === null) {
      reasons.push(`taxonomy_proposals ${proposal.id} 的 meta 不是合法 JSON 对象`);
      break;
    }
  }

  if (tables.has("comparison_snapshots")) {
    const snapshots = await read("SELECT id, site_ids FROM comparison_snapshots WHERE site_ids LIKE ?", [`%${dupId}%`]);
    for (const snap of snapshots) {
      if (parseStringArray(snap.site_ids) === null) {
        reasons.push(`comparison_snapshots ${snap.id} 的 site_ids 不是合法字符串数组`);
        break;
      }
    }
  }
  return [...new Set(reasons)];
}

/**
 * 执行一对合并。调用方须已复核证明（verifyDedupePairProof）；
 * 本函数再查附属冲突，有冲突返回 reasons 且不写任何数据。
 */
export async function mergeSitePair(ctx: MergeContext, pair: DedupePair): Promise<string[]> {
  const { read, write, tables, now } = ctx;
  const keepId = pair.keepId;
  const dupId = pair.dupId;
  const currentKeep = (await read("SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL", [keepId]))[0];
  const currentDup = (await read("SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL", [dupId]))[0];
  if (!currentKeep || !currentDup) return ["保留行或被合并行已不存在（可能已被先行合并）"];
  if (!verifyDedupePairProof(pair, currentKeep as DedupeSiteRow, currentDup as DedupeSiteRow)) {
    return ["写前证明已失效（URL/标题/重定向与规划时不一致）"];
  }
  const reasons = await attachmentConflicts(ctx, keepId, dupId);
  if (reasons.length > 0) return reasons;

  // 完整保留被删站点行（含未合并字段）与撞 collection 的源行快照
  const keepMetadata = parseJsonObject(currentKeep.metadata)!;
  const migrationMeta =
    keepMetadata._navhubMigration && typeof keepMetadata._navhubMigration === "object" && !Array.isArray(keepMetadata._navhubMigration)
      ? keepMetadata._navhubMigration
      : {};
  const mergedSites =
    migrationMeta.mergedSites && typeof migrationMeta.mergedSites === "object" && !Array.isArray(migrationMeta.mergedSites)
      ? migrationMeta.mergedSites
      : {};
  const dupCollections = await read("SELECT * FROM collection_items WHERE site_id = ?", [dupId]);
  const keepCollectionIds = new Set(
    (await read("SELECT collection_id FROM collection_items WHERE site_id = ?", [keepId])).map((r) => String(r.collection_id)),
  );
  mergedSites[dupId] = {
    mergedAt: now,
    reason: `site_dedupe_v4 ${pair.rule}: ${pair.reason}`,
    site: currentDup,
    collectionItems: dupCollections.filter((row) => keepCollectionIds.has(String(row.collection_id))),
  };
  migrationMeta.mergedSites = mergedSites;
  keepMetadata._navhubMigration = migrationMeta;

  // 保留行字段合并：简介补空、访问量求和、分数/pin 按口径、分类覆盖、规范 URL
  const keepVisits = Number(currentKeep.visit_count ?? 0);
  const dupVisits = Number(currentDup.visit_count ?? 0);
  const lastVisitedValues = [currentKeep.last_visited_at, currentDup.last_visited_at]
    .map((v) => Number(v ?? 0))
    .filter((v) => Number.isFinite(v) && v > 0);
  const finalUrl = pair.canonicalUrl ?? String(currentKeep.url);
  const urlChanged = finalUrl !== String(currentKeep.url);
  // 古老库缺列时跳过对应写入（metadata/description 等由 COLUMN_ALTERS 保证存在，
  // 这里仍按现存列集合逐项判定，避免任何一列缺失打挂整批迁移）
  const sets: string[] = ["updated_at = ?"];
  const params: unknown[] = [now];
  if (ctx.siteCols.has("metadata")) {
    sets.push("metadata = ?");
    params.push(JSON.stringify(keepMetadata));
  }
  if (ctx.siteCols.has("description")) {
    sets.push("description = CASE WHEN description IS NULL OR description = '' THEN ? ELSE description END");
    params.push(currentDup.description ?? null);
  }
  if (ctx.siteCols.has("visit_count")) {
    sets.push("visit_count = ?");
    params.push((Number.isFinite(keepVisits) ? keepVisits : 0) + (Number.isFinite(dupVisits) ? dupVisits : 0));
  }
  if (ctx.siteCols.has("last_visited_at")) {
    sets.push("last_visited_at = ?");
    params.push(lastVisitedValues.length > 0 ? Math.max(...lastVisitedValues) : null);
  }
  // url 变更不在此执行：规范 URL 可能正是被合并行当前占用的 URL，
  // 先改会撞 sites_url_uniq_v2 精确唯一索引。等被合并行删除后再改（见下方）。
  if (pair.categoryId && pair.categoryId !== String(currentKeep.category_id)) {
    const catExists = await read("SELECT id FROM categories WHERE id = ?", [pair.categoryId]);
    if (catExists.length > 0) {
      sets.push("category_id = ?");
      params.push(pair.categoryId);
      if (ctx.siteCols.has("sub_category_id")) {
        // 子类目跟随提供该分类的成员行（分类覆盖来自组内成员时其子类目一并采用）
        const donorSub = String(currentDup.category_id) === pair.categoryId ? currentDup.sub_category_id : null;
        sets.push("sub_category_id = ?");
        params.push(donorSub ?? null);
      }
    }
  }
  if (ctx.hasPopularity) {
    const keepScore = Number(currentKeep.popularity_score ?? 0) || 0;
    const dupScore = Number(currentDup.popularity_score ?? 0) || 0;
    const mergedScore = pair.scoreMode === "max" ? Math.max(keepScore, dupScore) : keepScore;
    const mergedPin = Boolean(currentKeep.popularity_pin) || Boolean(currentDup.popularity_pin);
    sets.push("popularity_score = ?", "popularity_pin = ?");
    params.push(mergedScore, mergedPin ? 1 : 0);
    if (mergedScore === dupScore && dupScore > keepScore && currentDup.popularity_source) {
      sets.push("popularity_source = ?");
      params.push(currentDup.popularity_source);
    }
  }
  params.push(keepId);
  await write(`UPDATE sites SET ${sets.join(", ")} WHERE id = ?`, params);

  // favorites：同用户同文件夹且墓碑状态一致才合并；notes/tags 求并
  const dupFavorites = await read("SELECT * FROM favorites WHERE site_id = ?", [dupId]);
  for (const fav of dupFavorites) {
    const keepFav = (await read("SELECT * FROM favorites WHERE user_id = ? AND site_id = ?", [fav.user_id, keepId]))[0];
    if (!keepFav) {
      await write("UPDATE favorites SET site_id = ? WHERE id = ?", [keepId, fav.id]);
      continue;
    }
    const tags = [...new Set([...(parseStringArray(keepFav.tags) ?? []), ...(parseStringArray(fav.tags) ?? [])])];
    await write("UPDATE favorites SET note = ?, tags = ?, created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?", [
      mergeNotes(keepFav.note, fav.note),
      tags.length > 0 ? JSON.stringify(tags) : null,
      Math.min(Number(keepFav.created_at), Number(fav.created_at)),
      Math.max(Number(keepFav.updated_at), Number(fav.updated_at)),
      keepFav.deleted_at,
      keepFav.id,
    ]);
    await write("DELETE FROM favorites WHERE id = ?", [fav.id]);
  }

  // tags / facets：唯一键相同仅代表同一事实
  await write("INSERT INTO site_tags (site_id, tag_id) SELECT ?, tag_id FROM site_tags WHERE site_id = ? ON CONFLICT DO NOTHING", [keepId, dupId]);
  await write("DELETE FROM site_tags WHERE site_id = ?", [dupId]);
  await write(
    "INSERT INTO site_facets (site_id, facet_key, facet_value) SELECT ?, facet_key, facet_value FROM site_facets WHERE site_id = ? ON CONFLICT DO NOTHING",
    [keepId, dupId],
  );
  await write("DELETE FROM site_facets WHERE site_id = ?", [dupId]);

  // relations 两个方向都重定向；self relation 也保留
  await write("UPDATE site_relations SET source_site_id = ?, updated_at = ? WHERE source_site_id = ?", [keepId, now, dupId]);
  await write("UPDATE site_relations SET target_site_id = ?, updated_at = ? WHERE target_site_id = ?", [keepId, now, dupId]);

  for (const table of REPOINT_TABLES) {
    if (tables.has(table)) await write(`UPDATE ${table} SET site_id = ? WHERE site_id = ?`, [keepId, dupId]);
  }
  await write("UPDATE wanted_searches SET notified_site_id = ? WHERE notified_site_id = ?", [keepId, dupId]);
  await write("UPDATE watch_entries SET platform_site_id = ?, updated_at = ? WHERE platform_site_id = ?", [keepId, now, dupId]);
  if (tables.has("category_remaps")) {
    await write("UPDATE category_remaps SET site_id = ? WHERE site_id = ?", [keepId, dupId]);
  }

  // embeddings（派生向量）：保留行已有向量则删被合并方的（保留行的文本口径
  // 更接近幸存者最终文本）；保留行没有则把被合并方的改指过去，不丢向量覆盖。
  if (tables.has("embeddings")) {
    const keepEmb = await read("SELECT site_id FROM embeddings WHERE site_id = ?", [keepId]);
    if (keepEmb.length > 0) {
      await write("DELETE FROM embeddings WHERE site_id = ?", [dupId]);
    } else {
      await write("UPDATE embeddings SET site_id = ? WHERE site_id = ?", [keepId, dupId]);
    }
  }

  // 唯一附属表：完全相同的事实去重，其余行改指保留站点
  for (const table of UNIQUE_ATTACHMENT_TABLES) {
    if (!tables.has(table)) continue;
    const dupRows = await read(`SELECT * FROM ${table} WHERE site_id = ?`, [dupId]);
    const keepRows = await read(`SELECT * FROM ${table} WHERE site_id = ?`, [keepId]);
    const keyColumns = table === "site_prices" ? ["owner_identity"] : [];
    const keepByKey = new Map([...groupBy(keepRows, keyColumns)].map(([key, rows]) => [key, rows[0]]));
    for (const row of dupRows) {
      const key = keyColumns.map((c) => String(row[c] ?? "")).join("\u0000");
      const same = keepByKey.get(key);
      if (same && comparable(same, table === "site_prices") === comparable(row, table === "site_prices")) {
        await write(`DELETE FROM ${table} WHERE ${table === "site_prices" ? "id" : "site_id"} = ?`, [table === "site_prices" ? row.id : dupId]);
      } else {
        await write(`UPDATE ${table} SET site_id = ? WHERE ${table === "site_prices" ? "id" : "site_id"} = ?`, [
          keepId,
          table === "site_prices" ? row.id : dupId,
        ]);
      }
    }
  }

  // collection_items：撞同一 collection 时合并 note、取最早排序，并归档源行
  for (const collectionId of [...new Set(dupCollections.map((r) => String(r.collection_id)))]) {
    const dupRows = dupCollections.filter((r) => String(r.collection_id) === collectionId);
    const keepRows = await read("SELECT * FROM collection_items WHERE collection_id = ? AND site_id = ?", [collectionId, keepId]);
    if (keepRows.length === 0) {
      await write("UPDATE collection_items SET site_id = ? WHERE site_id = ? AND collection_id = ?", [keepId, dupId, collectionId]);
    } else {
      await write("UPDATE collection_items SET note = ?, sort = ? WHERE collection_id = ? AND site_id = ?", [
        mergeNotes(...keepRows.map((r) => r.note), ...dupRows.map((r) => r.note)),
        Math.min(...keepRows.map((r) => Number(r.sort ?? 0)), ...dupRows.map((r) => Number(r.sort ?? 0))),
        collectionId,
        keepId,
      ]);
      await write("DELETE FROM collection_items WHERE site_id = ? AND collection_id = ?", [dupId, collectionId]);
    }
  }

  // 用户画像里的站点 ID 数组重定向并去重
  const profiles = await read(
    "SELECT user_id, visited_site_ids, favorite_site_ids FROM user_profiles WHERE visited_site_ids LIKE ? OR favorite_site_ids LIKE ?",
    [`%${dupId}%`, `%${dupId}%`],
  );
  for (const profile of profiles) {
    const redirect = (raw: unknown): string =>
      JSON.stringify([...new Set((parseStringArray(raw) ?? []).map((id) => (id === dupId ? keepId : id)))]);
    await write("UPDATE user_profiles SET visited_site_ids = ?, favorite_site_ids = ?, updated_at = ? WHERE user_id = ?", [
      redirect(profile.visited_site_ids),
      redirect(profile.favorite_site_ids),
      now,
      profile.user_id,
    ]);
  }

  // 治理提案的 category_change target 与 meta.siteIds 指向同一站点
  const proposals = await read("SELECT * FROM taxonomy_proposals WHERE target_id = ? OR meta LIKE ?", [dupId, `%${dupId}%`]);
  for (const proposal of proposals) {
    const meta = parseJsonObject(proposal.meta) ?? {};
    if (Array.isArray(meta.siteIds)) {
      meta.siteIds = [...new Set(meta.siteIds.map((id: unknown) => (String(id) === dupId ? keepId : id)))];
    }
    await write("UPDATE taxonomy_proposals SET target_id = ?, meta = ? WHERE id = ?", [
      proposal.kind === "category_change" && String(proposal.target_id) === dupId ? keepId : proposal.target_id,
      proposal.meta == null ? proposal.meta : JSON.stringify(meta),
      proposal.id,
    ]);
  }

  // 对照快照的 site_ids 是活引用（snapshot_json 为冻结历史，不改写）
  if (tables.has("comparison_snapshots")) {
    const snapshots = await read("SELECT id, site_ids FROM comparison_snapshots WHERE site_ids LIKE ?", [`%${dupId}%`]);
    for (const snap of snapshots) {
      const ids = parseStringArray(snap.site_ids) ?? [];
      const next = [...new Set(ids.map((id) => (id === dupId ? keepId : id)))];
      await write("UPDATE comparison_snapshots SET site_ids = ? WHERE id = ?", [JSON.stringify(next), snap.id]);
    }
  }

  // 完整 alias：保留旧标题/旧 URL/原因，并压平所有指向 dup 的旧 alias 链
  await write("UPDATE site_id_aliases SET canonical_site_id = ? WHERE canonical_site_id = ?", [keepId, dupId]);
  const existingAlias = (await read("SELECT * FROM site_id_aliases WHERE old_site_id = ?", [dupId]))[0];
  const aliasReason = `site_dedupe_v4 ${pair.rule}: ${pair.reason}; full row archived in sites.metadata._navhubMigration.mergedSites`;
  if (existingAlias) {
    await write("UPDATE site_id_aliases SET canonical_site_id = ?, old_title = ?, old_url = ?, reason = ?, merged_at = ? WHERE old_site_id = ?", [
      keepId,
      currentDup.title,
      currentDup.url,
      aliasReason,
      now,
      dupId,
    ]);
  } else {
    await write("INSERT INTO site_id_aliases (old_site_id, canonical_site_id, old_title, old_url, reason, merged_at) VALUES (?,?,?,?,?,?)", [
      dupId,
      keepId,
      currentDup.title,
      currentDup.url,
      aliasReason,
      now,
    ]);
  }

  await write("DELETE FROM sites WHERE id = ?", [dupId]);

  // 被合并行已删，规范 URL 现在可安全落到幸存行（不会撞精确唯一索引）；
  // URL 变了则清掉旧的健康检查结论，等巡检重测新 URL。
  if (urlChanged) {
    const urlSets = ["url = ?", "url_key = ?", "updated_at = ?"];
    if (ctx.siteCols.has("redirect_to")) urlSets.push("redirect_to = NULL");
    if (ctx.siteCols.has("last_checked_at")) urlSets.push("last_checked_at = NULL");
    await write(`UPDATE sites SET ${urlSets.join(", ")} WHERE id = ?`, [finalUrl, siteDedupeKey(finalUrl), now, keepId]);
  }

  // 检索索引字段随最终 title/description/url/tags 重算（FTS 触发器盯 fts_tokens 列）
  const descCol = ctx.siteCols.has("description") ? "description" : "NULL AS description";
  const finalKeep = (await read(`SELECT title, ${descCol}, url FROM sites WHERE id = ?`, [keepId]))[0];
  if (finalKeep) {
    const tagRows = await read(
      "SELECT t.name AS name FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = ?",
      [keepId],
    );
    const index = buildIndexFields({
      title: String(finalKeep.title),
      description: finalKeep.description ?? null,
      url: String(finalKeep.url),
      tags: tagRows.map((r) => String(r.name)),
    });
    await write("UPDATE sites SET fts_tokens = ?, pinyin_full = ?, pinyin_initials = ? WHERE id = ?", [
      index.ftsTokens,
      index.pinyinFull,
      index.pinyinInitials,
      keepId,
    ]);
  }
  return [];
}

/* ------------------------------------------------------------------ *
 * 迁移入口 dedupeSitesV4
 * ------------------------------------------------------------------ */

export interface SiteDedupeV4Result {
  dryRun: boolean;
  planned: number;
  merged: number;
  conflicts: DedupeConflict[];
  skippedManual: DedupePlan["skippedManual"];
  urlFixesApplied: number;
  indexCreated: boolean;
  remainingCollisions: number;
}

// 造读写闭包：sqlite 走 prepare、pg 走连接池；dryRun 时写操作直接空转
function makeReadWrite(db: Db, dryRun: boolean): { read: Read; write: Write } {
  const isSqlite = db.dialect !== "pg" && !!db.sqlite;
// 读：sqlite 同步取 all，pg 走 toPgSql 转译后取 rows
  const read: Read = async (sql, params = []) => {
    if (isSqlite) {
      const maybe = db.sqlite.prepare(sql).all(...params);
      return maybe && typeof maybe.then === "function" ? await maybe : maybe;
    }
    if (!db.pg) return [];
    return (await db.pg.query(toPgSql(sql), params)).rows;
  };
// 写：dryRun 时直接返回不写库；否则 sqlite 走 run、pg 走 toPgSql
  const write: Write = async (sql, params = []) => {
    if (dryRun) return;
    if (isSqlite) {
      const maybe = db.sqlite.prepare(sql).run(...params);
      if (maybe && typeof maybe.then === "function") await maybe;
      return;
    }
    if (db.pg) await db.pg.query(toPgSql(sql), params);
  };
  return { read, write };
}

// 列出现有表名集合：sqlite 查 sqlite_master，pg 查 information_schema
async function listTables(db: Db, read: Read): Promise<Set<string>> {
  if (db.dialect !== "pg" && db.sqlite) {
    const rows = await read("SELECT name FROM sqlite_master WHERE type IN ('table','view')");
    return new Set(rows.map((r) => String(r.name)));
  }
  const rows = await read("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'");
  return new Set(rows.map((r) => String(r.name)));
}

// 去重 v4 事务内实现：补 url_key 列 → 规划合并对 → 执行合并 → 建部分唯一索引
async function dedupeSitesV4InTransaction(db: Db, dryRun: boolean): Promise<SiteDedupeV4Result> {
  const { read, write } = makeReadWrite(db, dryRun);
  const now = Date.now();

  // 1. url_key 列（存量库靠本迁移补列；新库 driver DDL 与 COLUMN_ALTERS 已登记）
  const siteCols = await tableColumns(db, "sites");
  if (!siteCols) throw new Error("sites 表不存在，无法执行 site_dedupe_v4");
  if (!siteCols.has("url_key") && !dryRun) {
    const ddl = db.dialect === "pg" ? "TEXT NOT NULL DEFAULT ''" : "TEXT NOT NULL DEFAULT ''";
    if (db.dialect !== "pg" && db.sqlite) {
      const maybe = db.sqlite.exec(`ALTER TABLE sites ADD COLUMN url_key ${ddl}`);
      if (maybe && typeof maybe.then === "function") await maybe;
    } else if (db.pg) {
      await db.pg.query(`ALTER TABLE sites ADD COLUMN url_key ${ddl}`);
    }
    siteCols.add("url_key");
  }
  const hasPopularity = siteCols.has("popularity_score");
  const tables = await listTables(db, read);

  // 2. 读取规划输入 + 引用计数（幸存者排名用）
  // 古老库可能缺 health_ok/http_status/redirect_to/icon_key 等列（COLUMN_ALTERS
  // 未登记）：缺列以 NULL 兜底，规划口径不变（缺失=无证据）。
  const opt = (name: string) => (siteCols.has(name) ? name : `NULL AS ${name}`);
  const popCols = hasPopularity ? ", popularity_score, popularity_pin" : "";
  const rows = (await read(
    `SELECT id, url, title, category_id, ${opt("sub_category_id")}, status, ${opt("health_ok")}, ${opt("http_status")}, ${opt("redirect_to")},
            ${opt("description")}, ${opt("icon_key")}, created_at${popCols}
     FROM sites WHERE deleted_at IS NULL ORDER BY created_at ASC, id ASC`,
  )) as DedupeSiteRow[];
  const refCounts = new Map<string, number>();
  for (const table of ["favorites", "collection_items", "events", "site_tags"]) {
    if (!tables.has(table)) continue;
    const counts = await read(`SELECT site_id, COUNT(*) AS n FROM ${table} GROUP BY site_id`);
    for (const r of counts) refCounts.set(String(r.site_id), (refCounts.get(String(r.site_id)) ?? 0) + Number(r.n ?? 0));
  }

  const plan = planSiteDedupe(rows, refCounts);
  const ctx: MergeContext = { read, write, tables, siteCols, hasPopularity, now };
  const conflicts: DedupeConflict[] = [];
  let merged = 0;

  if (dryRun) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const pair of plan.pairs) {
      const keep = byId.get(pair.keepId);
      const dup = byId.get(pair.dupId);
      if (!keep || !dup || !verifyDedupePairProof(pair, keep, dup)) {
        conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "proof_failed", detail: "规划证明不成立" });
        continue;
      }
      const reasons = await attachmentConflicts(ctx, pair.keepId, pair.dupId);
      if (reasons.length > 0) {
        conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "attachment_conflict", detail: reasons.join("；") });
      }
    }
    return {
      dryRun,
      planned: plan.pairs.length,
      merged: 0,
      conflicts,
      skippedManual: plan.skippedManual,
      urlFixesApplied: 0,
      indexCreated: false,
      remainingCollisions: 0,
    };
  }

  // 3. 逐对合并（写前复核证明与附属冲突；冲突跳过并记录，绝不强删）
  for (const pair of plan.pairs) {
    const reasons = await mergeSitePair(ctx, pair);
    if (reasons.length > 0) {
      conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "merge_skipped", detail: reasons.join("；") });
    } else {
      merged++;
    }
  }

  // 4. URL 修复（条目保留，URL 改到现行落地页；新键撞存量则跳过并记录）
  let urlFixesApplied = 0;
  for (const fix of MANUAL_URL_FIXES) {
    const candidates = await read(`SELECT id, url, title, ${opt("description")} FROM sites WHERE deleted_at IS NULL`);
    const target = candidates.find((r) => siteDedupeKey(String(r.url)) === fix.fromKey);
    if (!target) continue;
    const newKey = siteDedupeKey(fix.toUrl);
    const collision = candidates.find((r) => String(r.id) !== String(target.id) && siteDedupeKey(String(r.url)) === newKey);
    if (collision) {
      conflicts.push({
        keepId: String(collision.id),
        dupId: String(target.id),
        rule: "MANUAL",
        reason: "url_fix_collision",
        detail: `URL 修复目标键 ${newKey} 已被站点 ${collision.id} 占用，跳过修复`,
      });
      continue;
    }
    const fixSets = ["url = ?", "url_key = ?", "updated_at = ?"];
    if (siteCols.has("redirect_to")) fixSets.push("redirect_to = NULL");
    if (siteCols.has("last_checked_at")) fixSets.push("last_checked_at = NULL");
    await write(`UPDATE sites SET ${fixSets.join(", ")} WHERE id = ?`, [fix.toUrl, newKey, now, target.id]);
    const tagRows = await read("SELECT t.name AS name FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = ?", [target.id]);
    const index = buildIndexFields({
      title: String(target.title),
      description: target.description ?? null,
      url: fix.toUrl,
      tags: tagRows.map((r) => String(r.name)),
    });
    await write("UPDATE sites SET fts_tokens = ?, pinyin_full = ?, pinyin_initials = ? WHERE id = ?", [
      index.ftsTokens,
      index.pinyinFull,
      index.pinyinInitials,
      target.id,
    ]);
    urlFixesApplied++;
  }

  // 5. 回填 url_key（全部行，含回收站行保持一致）
  const allRows = await read("SELECT id, url, url_key FROM sites");
  for (const row of allRows) {
    const key = siteDedupeKey(String(row.url));
    if (String(row.url_key ?? "") !== key) {
      await write("UPDATE sites SET url_key = ? WHERE id = ?", [key, row.id]);
    }
  }

  // 6. 建部分唯一索引；仍有冲突对（附属冲突跳过）时不砖启动：记诊断台账，仓储层 JS 守卫继续生效
  const collisions = await read(
    "SELECT url_key, COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND url_key <> '' GROUP BY url_key HAVING COUNT(*) > 1",
  );
  let indexCreated = false;
  if (collisions.length === 0) {
    const indexSql = "CREATE UNIQUE INDEX IF NOT EXISTS sites_url_key_uniq ON sites(url_key) WHERE deleted_at IS NULL AND url_key <> ''";
    if (db.dialect !== "pg" && db.sqlite) {
      const maybe = db.sqlite.exec(indexSql);
      if (maybe && typeof maybe.then === "function") await maybe;
    } else if (db.pg) {
      await db.pg.query(indexSql);
    }
    indexCreated = true;
  } else {
    await recordMigrationFailure(
      db,
      "site_dedupe_v4_index",
      new Error(
        `仍有 ${collisions.length} 组 url_key 冲突（多为附属冲突跳过的合并对），sites_url_key_uniq 未创建；仓储层守卫继续生效。冲突键：${collisions
          .slice(0, 20)
          .map((c) => String(c.url_key))
          .join(", ")}`,
      ),
    );
  }
  if (conflicts.length > 0) {
    await recordMigrationFailure(db, "site_dedupe_v4_conflicts", new Error(JSON.stringify(conflicts)));
  }

  return {
    dryRun,
    planned: plan.pairs.length,
    merged,
    conflicts,
    skippedManual: plan.skippedManual,
    urlFixesApplied,
    indexCreated,
    remainingCollisions: collisions.length,
  };
}

/**
 * 站点去重 v4：存量合并 + url_key 守卫底座。默认 dry-run（与 v3 同口径，
 * 版本化迁移注册处显式传 dryRun:false 真写）。
 */
export async function dedupeSitesV4(db: Db, options: { dryRun?: boolean } = {}): Promise<SiteDedupeV4Result> {
  const dryRun = options.dryRun ?? true;
  try {
    const result = await withMigrationTransaction(db, (txDb) => dedupeSitesV4InTransaction(txDb as Db, dryRun));
    if (result.conflicts.length > 0) {
      console.warn(
        `[migrate] site_dedupe_v4 冲突 ${result.conflicts.length} 对，已保留重复：${result.conflicts
          .map((c) => `${c.dupId} -> ${c.keepId} (${c.reason}: ${c.detail})`)
          .join("; ")}`,
      );
    }
    console.info(
      `[migrate] site_dedupe_v4 完成：dry-run=${dryRun}，规划 ${result.planned} 对，合并 ${result.merged} 条，` +
        `URL 修复 ${result.urlFixesApplied} 条，url_key 索引 ${result.indexCreated ? "已建" : "未建"}，残留冲突键 ${result.remainingCollisions} 组`,
    );
    return result;
  } catch (err) {
    await recordMigrationFailure(db, "site_dedupe_v4", err);
    throw err;
  }
}
