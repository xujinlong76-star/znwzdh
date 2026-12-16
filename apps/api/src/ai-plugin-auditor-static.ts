/**
 * 插件清单静态扫描层（2026-12-14 巨石拆分自 ai-plugin-auditor.ts）：
 * URL 收集、探活抽样与静态安全扫描（伪协议/内网/HTTPS 判定），纯函数无网络。
 * 探活与裁决在 ai-plugin-auditor.ts 并再导出公开名，行为逐字不变。
 */
import { isBlockedIp } from "@navhub/ai";
import { isIP } from "node:net";
import type { PluginManifest } from "@navhub/core";

/** 探活抽样上限：静态扫描全量，网络探活只抽样（礼貌与耗时） */
export const PROBE_SAMPLE_LIMIT = 30;

/** 字符串是否以受控协议开头（含危险伪协议——静态扫描必须看见它们） */
const URL_SCHEME_RE = /^(https?|javascript|data|vbscript|file|blob):/i;
/** CSS url(...) 引用（theme token 等自由文本字段里的 URL 形态） */
const CSS_URL_RE = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;

/** 从任意字符串里抽 URL：整串即 URL，或 url(...) 包裹的引用 */
function collectUrlsFromString(raw: string, into: string[]): void {
  const value = raw.trim();
  if (!value) return;
  if (URL_SCHEME_RE.test(value)) into.push(value);
  for (const match of value.matchAll(CSS_URL_RE)) {
    const inner = match[1]?.trim();
    if (inner) into.push(inner);
  }
}

/** 递归扫描任意 payload 值里的字符串 URL（theme token / widget config 等自由结构） */
function collectUrlsDeep(value: unknown, into: string[], depth = 0): void {
  if (depth > 10 || value === null || value === undefined) return;
  if (typeof value === "string") {
    collectUrlsFromString(value, into);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUrlsDeep(item, into, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectUrlsDeep(v, into, depth + 1);
    }
  }
}

/**
 * 提取清单内全部外部链接（静态安全扫描的输入，必须全量）。
 *
 * P0-1（2026-12-05）：旧实现只取 icon/homepage + site-pack 站点 +
 * search-pack 引擎，且截断前 30 条——theme token、workspace widget
 * config、screenshots、donateUrl、引擎 icon 里的 URL 完全不进扫描，
 * 第 31 条起的 javascript:/私网 URL 也漏检。这里改为：已知 URL 字段
 * 原样收集（含危险协议，扫描要看见它们）+ payload 深度扫描兜底，
 * 不截断。网络探活另走 sampleProbeUrls 抽样。
 */
export function extractManifestUrls(manifest: PluginManifest): string[] {
  const urls: string[] = [];
  // 顶层已知 URL 字段：原样收集，危险协议也要进静态扫描
  if (manifest.icon) urls.push(manifest.icon);
  if (manifest.homepage) urls.push(manifest.homepage);
  if (manifest.donateUrl) urls.push(manifest.donateUrl);
  if (Array.isArray(manifest.screenshots)) {
    for (const shot of manifest.screenshots) {
      if (typeof shot === "string" && shot) urls.push(shot);
    }
  }

  const payload = manifest.payload as Record<string, unknown> | undefined;
  if (manifest.kind === "site-pack") {
    const sites = payload?.sites;
    if (Array.isArray(sites)) {
      for (const s of sites) {
        const rec = s !== null && typeof s === "object" ? (s as Record<string, unknown>) : null;
        if (rec?.url) urls.push(String(rec.url));
        if (rec?.icon) urls.push(String(rec.icon));
      }
    }
  } else if (manifest.kind === "search-pack") {
    const engines = payload?.engines;
    if (Array.isArray(engines)) {
      for (const e of engines) {
        const rec = e !== null && typeof e === "object" ? (e as Record<string, unknown>) : null;
        if (rec?.searchUrl) {
          urls.push(String(rec.searchUrl).replace(/\{q\}/g, "navhub"));
        }
        if (rec?.icon) urls.push(String(rec.icon));
      }
    }
  }

  // 深度扫描兜底：theme token 值、workspace widget config、bundle 等
  // 自由结构里的 URL 一并收集（bundle 的 slug 不是 URL，不会误报）
  collectUrlsDeep(payload, urls);

  return Array.from(
    new Set(urls.map((u) => u.trim().replace(/\{q\}/g, "navhub"))),
  ).filter(Boolean);
}

/**
 * 探活抽样：取全量清单前 30 条。非 http(s) 条目由探针直接判 dead
 * （不出站），与静态扫描的危险协议判定互相印证；第 31 条起只进
 * 静态扫描、不进探活——探活是抽样，安全扫描不是。
 */
export function sampleProbeUrls(urls: string[]): string[] {
  return urls.slice(0, PROBE_SAMPLE_LIMIT);
}

/** 静态 URL 安全扫描结论（危险伪协议 / 私网地址 / 明文 HTTP） */
export interface ManifestStaticScan {
  urls: string[];
  dangerousSchemeFound: boolean;
  privateIpFound: boolean;
  hasInsecureHttp: boolean;
  /** 危险伪协议或私网命中 = 安全红线，任何自动上架路径都必须拦下 */
  critical: boolean;
}

/**
 * 对清单全部 URL 做静态安全扫描（全量、不出站）。
 *
 * 抽成共享纯函数的原因：自动上架不止审核一条路——ai-heal autoApply
 * 的自动审结同样把清单推回 published，信任边界必须一致：凡是
 * 「机器决定上架」的路径，先过这道静态红线，再谈模型与探活证据。
 */
export function scanManifestStaticUrls(manifest: PluginManifest): ManifestStaticScan {
  const urls = extractManifestUrls(manifest);
  let dangerousSchemeFound = false;
  let privateIpFound = false;
  let hasInsecureHttp = false;

  for (const u of urls) {
    const lower = u.toLowerCase();
    if (
      lower.startsWith("javascript:") ||
      lower.startsWith("data:") ||
      lower.startsWith("vbscript:") ||
      lower.startsWith("file:") ||
      lower.startsWith("blob:") ||
      lower.includes("<script")
    ) {
      dangerousSchemeFound = true;
    }
    if (lower.startsWith("http://")) {
      hasInsecureHttp = true;
    }
    try {
      const parsed = new URL(u);
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      // IP 字面量复用 SSRF 守卫的权威网段判定，覆盖 IPv4/IPv6、映射地址、
      // CGNAT、ULA、链路本地、NAT64、6to4、Teredo 与保留网段；不能只靠
      // 几个 IPv4 字符串前缀，否则 IPv6 写法可绕过自动上架红线。
      if (host === "localhost" || host.endsWith(".localhost") || (isIP(host) !== 0 && isBlockedIp(host))) {
        privateIpFound = true;
      }
    } catch {
      // url 格式错误由探针阶段捕获
    }
  }

  return {
    urls,
    dangerousSchemeFound,
    privateIpFound,
    hasInsecureHttp,
    critical: dangerousSchemeFound || privateIpFound,
  };
}
