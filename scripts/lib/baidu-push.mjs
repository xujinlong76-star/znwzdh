/**
 * 百度普通收录主动推送的纯函数层（无 IO，CLI 在 scripts/baidu-push.mjs）。
 *
 * 背景（#844 收录数据回路）：IndexNow 只覆盖 Bing/Yandex/Naver 等参与引擎，
 * Google 与百度不在名单内；中文站的百度发现此前只能在站长平台手动交
 * sitemap。普通收录 API 是百度侧唯一可编程的发现通道：
 *   POST http://data.zz.baidu.com/urls?site=<站点>&token=<准入密钥>
 *   body 为纯文本、逐行一条 URL，单次上限 2000 条；
 *   返回 JSON：{ success, remain, not_same_site[], not_valid[] }，
 *   remain 是当日剩余配额的唯一可信读数（文档配额与实际配额常背离，
 *   按站点质量动态调整，只认 remain 实测）。
 *
 * 纪律：
 * - 推送成功 ≠ 收录。success 只表示百度收到了这批 URL，收录读数以
 *   百度搜索资源平台后台为准（用户账号事项）。
 * - 只推本站 canonical URL：跨 host 的 URL 进 not_same_site 还浪费配额，
 *   发送前先同 host 过滤并计数，绝不静默丢弃。
 * - token 只从环境变量读、绝不入仓；任何要打印的 URL 先打码。
 */

/** 百度普通收录 API 单次提交上限（条）。 */
export const BAIDU_BATCH_LIMIT = 2000;

/** 百度普通收录 API 端点（site/token 走 query，URL 清单走 body）。 */
export const BAIDU_PUSH_ENDPOINT = "http://data.zz.baidu.com/urls";

/** 解码 XML 实体（&amp;/&lt;/&gt;/&quot;/&apos;），与 indexnow.mjs 同口径。 */
const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(text) {
  // 单趟替换：链式 replace 会把 &amp;lt; 二次解码成 <（CodeQL double-unescape），
  // 单趟正则只解一层，&amp;lt; 正确还原为字面量 &lt;。
  return String(text).replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => XML_ENTITIES[name]);
}

/** 从 sitemap XML 提取全部 <loc> URL（去空白、去空）。 */
export function parseSitemapLocs(xml) {
  return [...String(xml).matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => decodeXml(m[1].trim()))
    .filter(Boolean);
}

/**
 * 同 host 过滤 + 去重（保序）。
 * 返回 { urls, droppedCrossHost, droppedInvalid, duplicates }：
 * 被丢掉的每一条都有计数，调用方必须打印，不许静默截断清单。
 */
export function filterPushUrls(locs, origin) {
  const host = new URL(origin).host;
  const seen = new Set();
  const urls = [];
  let droppedCrossHost = 0;
  let droppedInvalid = 0;
  let duplicates = 0;
  for (const loc of locs) {
    let parsed;
    try {
      parsed = new URL(loc);
    } catch {
      droppedInvalid += 1;
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      droppedInvalid += 1;
      continue;
    }
    if (parsed.host !== host) {
      droppedCrossHost += 1;
      continue;
    }
    if (seen.has(loc)) {
      duplicates += 1;
      continue;
    }
    seen.add(loc);
    urls.push(loc);
  }
  return { urls, droppedCrossHost, droppedInvalid, duplicates };
}

/** 按上限切批（默认百度单次 2000 条）；空清单返回空数组。 */
export function chunkUrls(urls, size = BAIDU_BATCH_LIMIT) {
  if (!Number.isInteger(size) || size < 1) throw new Error(`非法批大小：${size}`);
  const batches = [];
  for (let i = 0; i < urls.length; i += size) batches.push(urls.slice(i, i + size));
  return batches;
}

/**
 * 拼推送请求 URL。site 参数用 origin 的 host（百度后台登记的站点标识，
 * 与 canonical host 必须一致，否则整批 not_same_site）。
 */
export function buildPushUrl(origin, token, endpoint = BAIDU_PUSH_ENDPOINT) {
  const site = new URL(origin).host;
  return `${endpoint}?site=${encodeURIComponent(site)}&token=${encodeURIComponent(token)}`;
}

/** 把文本里的 token 原文打码，日志/报错统一走这里。 */
export function redactToken(text, token) {
  return token ? String(text).split(token).join("<token>") : String(text);
}

/**
 * 解析百度推送响应。成功形态：
 *   { success: n, remain: n, not_same_site: [...], not_valid: [...] }
 * 失败形态（token 错/站点未验证等）：
 *   { error: 401, message: "token is not valid" } 之类。
 * 返回归一化结果；无法解析时 ok=false 且保留原文摘要（调用方打码后打印）。
 */
export function parsePushResponse(status, text) {
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status, error: `响应非 JSON（HTTP ${status}）`, raw: String(text).slice(0, 300) };
  }
  if (body && typeof body === "object" && !Array.isArray(body) && "success" in body) {
    // 严格校验（fail-closed）：非 2xx 即使带 success 字段也不算成功；
    // success/remain 必须是 >=0 整数，not_* 出现时必须是字符串数组。
    // 脏值一律 ok=false——旧口径把脏 success 归一为 0 仍报 ok，CLI 退出码 0
    // 假成功，且 remain 负数不触发停推、继续烧当日配额。
    const invalid = (field) => ({
      ok: false,
      status,
      error: `响应字段非法：${field}（HTTP ${status}）`,
      raw: String(text).slice(0, 300),
    });
    if (!Number.isInteger(status) || status < 200 || status >= 300) return invalid("status");
    if (!Number.isInteger(body.success) || body.success < 0) return invalid("success");
    if ("remain" in body && body.remain !== null && (!Number.isInteger(body.remain) || body.remain < 0)) {
      return invalid("remain");
    }
    for (const field of ["not_same_site", "not_valid"]) {
      if (field in body && (!Array.isArray(body[field]) || body[field].some((v) => typeof v !== "string"))) {
        return invalid(field);
      }
    }
    return {
      ok: true,
      status,
      success: body.success,
      remain: Number.isInteger(body.remain) ? body.remain : null,
      notSameSite: Array.isArray(body.not_same_site) ? body.not_same_site : [],
      notValid: Array.isArray(body.not_valid) ? body.not_valid : [],
    };
  }
  const message =
    body && typeof body === "object" && typeof body.message === "string"
      ? body.message
      : `HTTP ${status}`;
  return { ok: false, status, error: message, raw: String(text).slice(0, 300) };
}

/**
 * 汇总多批结果并给出下一步判定：
 * - 任一批失败 → stop（配置错继续推只会烧配额/刷错误）；
 * - remain === 0 → stop（当日配额耗尽，明日再推；remain 是唯一可信读数）；
 * - 否则 continue。
 */
export function summarizeBatches(results) {
  const totalSuccess = results.reduce((sum, r) => sum + (r.ok ? r.success : 0), 0);
  const last = results[results.length - 1] ?? null;
  const remain = last && last.ok ? last.remain : null;
  const failed = results.some((r) => !r.ok);
  return {
    totalSuccess,
    remain,
    failed,
    shouldStop: failed || (remain !== null && remain <= 0),
    stopReason: failed ? "批次失败" : remain !== null && remain <= 0 ? "当日配额 remain=0" : null,
  };
}
