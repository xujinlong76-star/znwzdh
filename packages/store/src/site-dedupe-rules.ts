/**
 * 站点去重规则层（2026-12-14 巨石拆分自 site-dedupe.ts）：
 * 类型契约、标题/路径纯函数、幸存者选择与人工核实登记表
 * （类别覆盖、canonical URL 覆盖、人工对、URL 修正）。
 * 执行层（plan/merge/v4 入口）在 site-dedupe.ts 并再导出公开名，行为逐字不变。
 */
import { siteDedupeKey } from "@navhub/core";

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
export function keyParts(key: string): { hostPort: string; segments: string[]; query: string} {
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
export function pickSurvivor(group: DedupeSiteRow[], refCounts: Map<string, number>): DedupeSiteRow {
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
export function canonicalUrlForGroup(group: DedupeSiteRow[], keep: DedupeSiteRow, refCounts: Map<string, number>): string {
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
export function manualCanonicalUrl(keep: DedupeSiteRow): string {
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
