/**
 * sitemap www 确认门分类器（线7368，照7356修订规格实现，冲突处7356覆盖7338/7301）。
 *
 * 用途：both 部署前确认 NAVHUB_SITE_URL 为 www 规范域名。分类器只回类别名，
 * 永不回显原值/片段/长度/哈希；值只经函数参数或 stdin 进入（禁 argv 传值、
 * 禁新增 env 副本、分类器不自读 NAVHUB_SITE_URL，取数与分类分层）。
 *
 * 判定优先级（7301 §三 7 步 + 7338 第 0 步逐字比较 + 7356 修订）：
 * 0. 去首尾空白后 scheme/host/端口/路径逐字比较；禁止 URL parser 归一化
 *    （scheme/host 小写化、:443 剥离、反斜杠转斜杠、尾点处理）判 canonical。
 *    无路径或仅尾斜杠 `/`、无 query/fragment、无显式端口、scheme 恰小写
 *    `https`、host 恰 `www.58q8.com` 才可能落 canonical 两类（第 7 步区分）。
 * 1. 通道取不到 → inaccessible（通道层职责，见 classifyFromChannel；
 *    classify 本身永不返回 inaccessible）。
 * 2. 不存在（null）/ 空 / 纯空白 → empty-or-missing。
 * 3. 去首尾空白后仍含内部空白、控制字符、反斜杠（U+005C 任意位置）、
 *    userinfo、多值分隔（`,`/`;`/换行拼接）→ unparseable（先于 host 判定）。
 * 4. host 先于协议：恰 `58q8.com` → apex；非 www 非 apex（含子域/大写/
 *    尾点/IP）→ other-host。
 * 5. host 恰 www 后看协议：非小写 https（含无协议/http/ftp/大写 HTTPS）
 *    → www-nonhttps（先于端口/路径）。
 * 6. www+https 后看附加段：显式端口（任意，含 :443）、尾斜杠外路径、
 *    query、fragment 任一 → www-with-port-or-path。
 * 7. 余下：无尾斜杠 → www-canonical；仅尾斜杠 → www-canonical-slash。
 */

export const CATEGORIES = [
  "www-canonical",
  "www-canonical-slash",
  "apex",
  "www-nonhttps",
  "www-with-port-or-path",
  "other-host",
  "empty-or-missing",
  "unparseable",
  "inaccessible",
];

export const PASS_CATEGORIES = new Set(["www-canonical", "www-canonical-slash"]);

/** 类别 → 门判：canonical 两类 pass，其余（含 inaccessible）stop。 */
export function gateOf(category) {
  return PASS_CATEGORIES.has(category) ? "pass" : "stop";
}

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;
// 内部空白（含换行拼接）、控制字符、反斜杠、多值分隔——第 3 步一律 unparseable。
const STEP3_RE = /[\s\u0000-\u001f\u007f\\,;]/;

/**
 * 分类一个配置值。value 为 string；null 表示变量不存在（absent 带外信号，
 * 不得用空串或哨兵串冒充）。永不返回 inaccessible（通道层职责）。
 */
export function classify(value) {
  if (value === null) return "empty-or-missing";
  if (typeof value !== "string") return "unparseable";

  const trimmed = value.trim();
  if (trimmed === "") return "empty-or-missing";

  // 第 3 步：内部空白/控制字符/反斜杠/多值分隔，先于 host 判定（7356 §2.1.2）。
  if (STEP3_RE.test(trimmed)) return "unparseable";

  // 机械拆分（不做任何归一化）：scheme://authority/rest
  let scheme = null;
  let rest = trimmed;
  const schemeMatch = SCHEME_RE.exec(trimmed);
  if (schemeMatch) {
    scheme = schemeMatch[1];
    rest = trimmed.slice(schemeMatch[0].length);
  }
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? "" : rest.slice(authorityEnd);

  // 第 3 步 userinfo：authority 含 @（含带密码段）一律 unparseable。
  if (authority.includes("@")) return "unparseable";
  if (authority === "") return "unparseable";

  // 剥离显式端口 :<digits>；冒号形态非法时 www/apex 归 unparseable、其余 other-host。
  let host = authority;
  let explicitPort = false;
  const portMatch = /^(.+):(\d+)$/.exec(authority);
  if (portMatch) {
    host = portMatch[1];
    explicitPort = true;
  } else if (authority.includes(":")) {
    const beforeColon = authority.slice(0, authority.indexOf(":"));
    return beforeColon === "www.58q8.com" || beforeColon === "58q8.com"
      ? "unparseable"
      : "other-host";
  }

  // 第 4 步：host 先于协议，逐字比较不归一（大写/尾点落 other-host）。
  if (host === "58q8.com") return "apex";
  if (host !== "www.58q8.com") return "other-host";

  // 第 5 步：协议须恰小写 https（大写 HTTPS/无协议/http/ftp 均停）。
  if (scheme !== "https") return "www-nonhttps";

  // 第 6 步：显式端口（含 :443）/尾斜杠外路径/query/fragment 任一即停。
  if (explicitPort) return "www-with-port-or-path";
  if (tail === "") return "www-canonical";
  if (tail === "/") return "www-canonical-slash";
  return "www-with-port-or-path";
}

/**
 * 通道层包装：fetchValue 取数（返回 string，变量不存在返回 null），
 * 取数失败（连接拒绝/权限拒绝/超时）由通道层直接判 inaccessible + 退出码 2，
 * 分类器不参与、不得收到伪造输入（7338 §2.1.5）。
 * 返回 { category, exitCode }；分类成功（含停类）退出码 0。
 */
export function classifyFromChannel(fetchValue, classifyFn = classify) {
  let value;
  try {
    value = fetchValue();
  } catch {
    return { category: "inaccessible", exitCode: 2 };
  }
  return { category: classifyFn(value), exitCode: 0 };
}
