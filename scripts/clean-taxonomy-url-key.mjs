/**
 * `clean-taxonomy-and-duplicates.mjs` 通用去重键（纯函数，独立成模块以便守卫测试）。
 *
 * 口径与 packages/store 去重规则一致：query 不同不是重复。
 * 键 = 小写域名（去 www）[:端口] + 去尾斜杠路径 + 查询串；
 * hash 为页内锚点、协议 http/https 视为同站，均不入键。
 * 解析失败退回小写去协议原串（保留 query，不再剥尾斜杠以免误并）。
 */
export function getCanonicalUrlKey(u) {
  try {
    const parsed = new URL(u.startsWith("http") ? u : `https://${u}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const port = parsed.port ? `:${parsed.port}` : "";
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${host}${port}${path}${parsed.search}`;
  } catch {
    return u.toLowerCase().replace(/^https?:\/\/(www\.)?/, "");
  }
}
