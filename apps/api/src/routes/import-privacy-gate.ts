/**
 * 导入隐私门（服务端）：私密 URL 在进探针前就被拦下，绝不发请求。
 *
 * 这是前端 `apps/web-overlay/src/lib/import-workbench.ts` 的
 * `inspectPrivacy` 的同构副本——唯一家（home）在前端，判定口径、
 * 正则、检查顺序、原因文案逐字同源（内网/本地、URL 内嵌账号密码、
 * 敏感查询参数、Fragment 凭证、后台路径、协作文档、非标准端口、
 * 非网页协议、无法解析的链接，共 9 类）。
 *
 * 为什么是副本而不是直接 import 前端模块：
 * 服务端（Fastify）与前端生产镜像是两个部署物，前端镜像只含
 * overlay、不能跨包 import（见 health-state / ssrf-guard 的同款
 * 注释）；服务端反向 import overlay 代码同样没有先例，会把浏览器
 * 侧模块拖进 API 构建。复制本身可以接受，不可接受的是悄悄分叉——
 * 两边的一致性由 `scripts/import-privacy-parity.test.ts` 用同一组
 * URL 矩阵同时喂给两份实现、要求输出逐字段相等来守卫。
 * 改动任一一边必须同步另一边并跑通该 parity 测试。
 */

const SENSITIVE_PARAM = /token|secret|auth|session|passwd|password|credential|api[-_]?key|access[-_]?key|signature|jwt|sid/i;
const PRIVATE_PATH = /^\/(admin|dashboard|console|private|internal|wp-admin|account|settings|manage|backoffice)(\/|$)/i;
const PRIVATE_DOC = /(^|\.)(docs\.google\.com|drive\.google\.com|feishu\.cn|larksuite\.com|yuque\.com|notion\.so|shimo\.im)$/i;

function isPrivateImportHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".localhost")) return true;
  for (const suffix of [".internal", ".local", ".lan", ".home.arpa", ".test", ".invalid"]) {
    if (h.endsWith(suffix)) return true;
  }
  // 单标签主机名（router / nas / gitlab）只存在于内网或 hosts 映射
  if (!h.includes(".") && !h.includes(":")) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    const c = Number(v4[3]);
    if (
      a === 10 || a === 127 || a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 203 && b === 0 && c === 113)
    ) return true;
  }
  // IPv6 ULA / link-local
  if (/^(fc|fd|fe80)/i.test(h)) return true;
  return false;
}

/**
 * 服务端隐私拦截：与前端 `inspectPrivacy` 同口径（内网/本地、URL 内嵌账号密码、
 * 敏感查询参数、Fragment 凭证、后台路径、协作文档、非标准端口、非网页协议、
 * 无法解析的链接，共 9 类）。命中任意一条即跳过探针，不发请求。
 */
export function isPrivateImportUrl(raw: string): { blocked: boolean; reason: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { blocked: true, reason: "无法解析的链接" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { blocked: true, reason: `非网页协议（${url.protocol}）` };
  }
  if (isPrivateImportHost(url.hostname)) {
    return { blocked: true, reason: "内网 / 本地地址" };
  }
  if (url.username || url.password) {
    return { blocked: true, reason: "URL 内嵌账号密码" };
  }
  for (const [key] of Array.from(url.searchParams.entries())) {
    if (SENSITIVE_PARAM.test(key)) {
      return { blocked: true, reason: `查询参数疑似鉴权凭证（${key}）` };
    }
  }
  if (SENSITIVE_PARAM.test(url.hash) && /[=:]/.test(url.hash)) {
    return { blocked: true, reason: "Fragment 内含鉴权凭证" };
  }
  if (PRIVATE_PATH.test(url.pathname)) {
    return { blocked: true, reason: "疑似后台 / 管理页面" };
  }
  if (PRIVATE_DOC.test(url.hostname)) {
    return { blocked: true, reason: "疑似个人协作文档" };
  }
  if (url.port && !["80", "443", ""].includes(url.port) && /\.(com|cn|org|net)$/i.test(url.hostname)) {
    return { blocked: true, reason: `非标准端口（:${url.port}）` };
  }
  return { blocked: false, reason: "" };
}
