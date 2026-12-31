/**
 * seo-postdeploy-check CLI 参数解析（纯函数，fail-closed）。
 *
 * 旧解析只认 `--name=value` 且静默回落/跳过，部署后收录验收可假通过：
 * - 空格形式 `--base <url>` / `--expect-build-sha <sha>` 被忽略，
 *   回落默认生产站 / 跳过 build 身份核对，验错站也报通过；
 * - `--apex=<非法>` 时 normalizeOrigin 返回 null，整段 apex 跳转
 *   检查被静默跳过（--base 非法却 exit 2，口径不一致）；
 * - `--timeout-ms=abc` / `--min-sitemap-urls=abc` 静默回落默认值；
 * - 未知 flag（如拼错 --skip-video）被忽略，等于没写。
 * 这里未知/重复/缺值/非法一律抛错，由入口 exit 2，绝不回落；
 * 空格与等号两种形式都正确解析。
 */

import { normalizeOrigin } from "./seo-postdeploy-check.mjs";

const VALUE_FLAGS = new Set(["base", "apex", "expect-build-sha", "timeout-ms", "min-sitemap-urls"]);
const BOOL_FLAGS = new Set(["json", "skip-videos"]);

function parsePositiveInt(name, raw) {
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new Error(`--${name} 必须是正整数，收到：${raw}`);
  }
  return Number(raw);
}

/**
 * @param {string[]} argv process.argv.slice(2)
 * @param {string|undefined} envSiteUrl NAVHUB_SITE_URL（--base 未给时用）
 * @returns {{base:string, apex:string, expectBuildSha:string|null,
 *   jsonOut:boolean, skipVideos:boolean, timeoutMs:number,
 *   minSitemapUrls:number}}
 */
export function parseSeoPostdeployArgs(argv, envSiteUrl) {
  const values = new Map();
  const flags = new Set();
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--") || token === "--") {
      throw new Error(`未知参数：${token}（只接受 --name value、--name=value 或布尔 flag）`);
    }
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (!VALUE_FLAGS.has(name) && !BOOL_FLAGS.has(name)) {
      throw new Error(`未知参数：--${name}`);
    }
    if (seen.has(name)) throw new Error(`参数重复：--${name}`);
    seen.add(name);
    if (BOOL_FLAGS.has(name)) {
      if (eq >= 0) throw new Error(`--${name} 是布尔 flag，不接受值`);
      flags.add(name);
      continue;
    }
    let value;
    if (eq >= 0) {
      value = token.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`参数 --${name} 缺值`);
      }
      i += 1;
    }
    if (value.trim() === "") throw new Error(`参数 --${name} 不能为空`);
    values.set(name, value);
  }

  const baseRaw = values.get("base") ?? envSiteUrl ?? "https://www.58q8.com";
  const base = normalizeOrigin(baseRaw);
  if (!base) {
    throw new Error(
      values.has("base")
        ? "--base 必须是合法 http(s) origin"
        : "NAVHUB_SITE_URL 必须是合法 http(s) origin",
    );
  }
  const apex = normalizeOrigin(values.get("apex") ?? "https://58q8.com");
  if (!apex) throw new Error("--apex 必须是合法 http(s) origin");
  if (values.has("apex") && apex === base) {
    throw new Error("--apex 与 --base 相同，apex 跳转检查会被跳过；请给出真实 apex origin");
  }
  const expectBuildSha = values.get("expect-build-sha") ?? null;
  if (expectBuildSha && !/^[0-9a-f]{7,40}$/i.test(expectBuildSha)) {
    throw new Error("--expect-build-sha 必须是 7–40 位十六进制 SHA");
  }
  const timeoutMs = values.has("timeout-ms")
    ? Math.min(120_000, Math.max(1_000, parsePositiveInt("timeout-ms", values.get("timeout-ms"))))
    : 20_000;
  const minSitemapUrls = values.has("min-sitemap-urls")
    ? parsePositiveInt("min-sitemap-urls", values.get("min-sitemap-urls"))
    : 100;
  return {
    base,
    apex,
    expectBuildSha,
    jsonOut: flags.has("json"),
    skipVideos: flags.has("skip-videos"),
    timeoutMs,
    minSitemapUrls,
  };
}
