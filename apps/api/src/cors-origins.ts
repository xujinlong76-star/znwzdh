/**
 * 跨域来源（Origin 白名单）唯一解析口径。
 *
 * 此前同一类配置有三份解析、三种结果：
 *   - API `NAVHUB_CORS_ORIGINS`（config.ts）：逗号切分后原样保留；
 *   - better-auth 受信源（auth-better.ts trustedAuthOrigins）：`new URL().origin` 归一化；
 *   - MCP `NAVHUB_MCP_ALLOWED_ORIGINS`（apps/mcp http-server）：原样保留。
 * 于是 `https://nav.example.com/`（尾斜杠）在登录受信源生效、在 CORS 与
 * 写请求 Origin 校验（精确字符串比对 Origin 头，序列化 origin 永不带尾
 * 斜杠/路径）永不生效——同一条配置两套口径，排查时最费时间。
 *
 * 统一规则（fail-closed，不扩大放行范围）：
 *   - 逗号切分、去空白、去重（保序）；
 *   - 合法 URL 条目归一化为序列化 origin（剥路径/尾斜杠/默认端口、主机小写）；
 *   - 非法条目丢弃（此前原样保留也永不匹配 Origin 头，丢弃不改变放行结果）；
 *   - `*` 原样保留：它在 API 侧是显式通配（server.ts 据此关 credentials、
 *     生产拒绝启动），在 MCP 侧只是字面条目（浏览器不会发 `Origin: *`）。
 *     解析统一 ≠ 语义统一，两侧默认值与通配语义各自不变：
 *     API 未配 = 本地前端两源；MCP 未配 = 空（拒绝浏览器跨站）。
 */

/** 单条 origin 归一化：合法 URL → 序列化 origin；`*` 原样；非法/空 → null。 */
export function normalizeOriginEntry(value: string | undefined | null): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v) return null;
  if (v === "*") return "*";
  try {
    const origin = new URL(v).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** 逗号分隔的 env 原始值 → 归一化白名单（undefined/null/空串 → 空列表）。 */
export function parseOriginAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return normalizeOriginAllowlist(raw.split(","));
}

/** 已切分的条目列表（config overrides / 程序注入）→ 同一归一化口径。 */
export function normalizeOriginAllowlist(entries: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    const origin = normalizeOriginEntry(entry);
    if (origin !== null && !out.includes(origin)) out.push(origin);
  }
  return out;
}
