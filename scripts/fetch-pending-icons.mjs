#!/usr/bin/env node
/**
 * 图标批量补抓管线：消费 scripts/icon-coverage-baseline.json 的 pendingQueue，
 * 逐站抓真图标落盘 brand-icons 并回写种子数据，失败逐站分类回填队列理由。
 *
 * 背景（2026-12-26 图标字母兜底审计）：种子源无图标 153 站自 12-24 起零下降，
 * 直接原因是只有 scripts/probe-site-icons.mjs 五站探针、没有批量管线；
 * 另有同内容占位图标 1374 文件/489 组，「抓到了」若是占位图等于没补。
 *
 * 单站抓取顺序（审计六步第 3 步）：
 *   ① 首页 HTML 的 <link rel=icon/apple-touch-icon>，按声明尺寸优选
 *      （128–256px 优先，≥32 可接受，16–31 只作兜底，<16 拒绝）；
 *   ② /favicon.ico、/favicon.png、/apple-touch-icon(-precomposed).png 直探；
 *   ③ manifest（<link rel=manifest>，无则 /manifest.json、/site.webmanifest）
 *      的 icons。
 * 校验（第 4 步）：非空且 ≤1MB、魔数判定真实格式（扩展名以魔数为准，
 * 不信 URL/Content-Type）、解析真实尺寸、sha256 不得撞 baseline
 * duplicateIcons 占位组 / 既有 brand-icons 文件 / 本批已接受图标
 * （撞了 = 抓到默认图或会新增同内容组，判 placeholder-duplicate 继续找
 * 下一候选）。第三方 favicon 服务（Google s2、DuckDuckGo ip3 等）候选
 * 在发请求前跳过——远程引用棘轮只降不升，不许拿聚合服务图冒充。
 *
 * 失败分类（回填 pendingQueue 理由，不再是清一色「待取」）：
 *   placeholder-duplicate / http-403 / http-<status> / timeout / dns /
 *   dead（连接拒绝等）/ tls / blocked-private / invalid-image /
 *   too-small / no-icon-declared（首页与直探、manifest 均无可用声明）。
 *
 * 安全边界：只抓 http(s) 公开地址；默认拒绝 localhost/私网/链路本地
 * 主机（含 IPv6 字面量剥方括号后按 hextet 查 ::1/::/fe80::/10/
 * fc00::/7/ff00::/8/IPv4-mapped 复检、DNS 解析落私网、重定向逐跳
 * 复检；解析与连接之间的 TOCTOU 只能做到尽力而为，实抓环境仍应
 * 在电脑侧隔离网络里跑）。
 * --allow-private 只给本地 fixture 自测用、必须与 --root 同传（无
 * --root 直接 exit 2，防误加到真实队列实抓）；--allow-private=
 * host:port[,host:port] 只放行点名的 fixture 权威（重定向到其它
 * 私网仍拦）。--dry-run 与 --apply 同传是参数冲突，exit 2。
 *
 * 用法（默认 --dry-run：只出计划，不发请求、不写任何文件）：
 *   node scripts/fetch-pending-icons.mjs                 # 计划：去重后清单
 *   node scripts/fetch-pending-icons.mjs --shard=1/3     # 分片（审计建议 3 片）
 *   node scripts/fetch-pending-icons.mjs --apply --shard=1/3 --results=out.json
 *        # 实抓（电脑侧跑，VM 禁直连新主机）：落盘 + 回写 navigation/
 *        # navigation-default/seed-data 的 icon + 失败理由回填基线。
 *        # 跑完必须再跑 node scripts/check-icon-coverage.mjs --update
 *        # 收紧棘轮并移出已补站，然后 check:icon-coverage 验绿。
 *   node scripts/fetch-pending-icons.mjs --apply --targets=batch.json --results=out.json
 *        # 显式目标清单（2026-12-29 B 类前置）：不消费 pendingQueue，
 *        # 专抓队列外的远端裸 favicon 站（icon=https://<host>/favicon.ico|png，
 *        # 前端拦截回落字母、check-icon-coverage 不登记队列）。清单为 JSON 数组：
 *        # [{ "title": "站名", "url": "https://…",
 *        #    "entries": [{ "source": "navigation", "id": "nav-…" },
 *        #                { "source": "navigation-default", "id": "nav-…" }] }]
 *        # 同 URL 多条自动合并只抓一次；seed-data 有同 URL 且 icon 缺失/远端裸时
 *        # 自动同改（清单也可显式列 seed-data 条目，id 填 url）。
 *        # 回写只许覆盖「缺失或远端裸 favicon」：条目现有 icon 是普通远程/本地
 *        # 路径时预检直接 exit 2（不抓不写，防误覆盖正确图标），清单先剔除再跑。
 *        # --targets 与 --only/--source/--shard 互斥（清单本身即筛选）。
 *   选项：--root=<dir>（自测注入）--source=navigation --only=<id或域名子串>
 *        --targets=<json> --limit=N --concurrency=N（默认 4）
 *        --timeout-ms=N（默认 10000）--date=YYYY-MM-DD（回填理由日期，默认当天）
 *        --no-backfill --json
 * 退出码：0 跑完（逐站成败在结果里，失败不等于管线崩）；2 参数/数据源错误。
 */
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const P = "[fetch-pending-icons] ";
const argv = process.argv.slice(2);
const KNOWN_FLAGS = new Set([
  "--apply", "--dry-run", "--json", "--allow-private", "--no-backfill", "--help",
  "--root", "--source", "--only", "--targets", "--limit", "--shard", "--concurrency",
  "--timeout-ms", "--results", "--date",
]);
const VALUE_FLAGS = new Set(["--root", "--source", "--only", "--targets", "--limit", "--shard", "--concurrency", "--timeout-ms", "--results", "--date"]);
for (let i = 0; i < argv.length; i++) {
  const name = argv[i].split("=")[0];
  if (!KNOWN_FLAGS.has(name)) {
    console.error(`${P}未知参数：${argv[i]}（--help 看用法）`);
    process.exit(2);
  }
  if (VALUE_FLAGS.has(name) && !argv[i].includes("=")) {
    // 裸传值旗标 fail-closed：--targets 末尾裸传曾静默退化为队列模式，
    // apply 误打会实抓队列而非清单；后跟另一旗标同理（值被吞成文件名）。
    const next = argv[i + 1];
    if (next === undefined || KNOWN_FLAGS.has(next.split("=")[0])) {
      console.error(`${P}${name} 缺少值（用法 ${name}=<值> 或 ${name} <值>）`);
      process.exit(2);
    }
    i++; // 跳过空格形式的值
  }
  if (name === "--targets" && argv[i] === "--targets=") {
    console.error(`${P}--targets 缺少值（用法 --targets=<清单.json>）`);
    process.exit(2);
  }
}
if (argv.includes("--help")) {
  console.log("用法见文件头注释。默认 --dry-run 只出计划；--apply 实抓落盘回写（电脑侧跑）。");
  process.exit(0);
}
const flag = (name) => {
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const APPLY = argv.includes("--apply");
const JSON_OUT = argv.includes("--json");
if (APPLY && argv.includes("--dry-run")) {
  console.error(`${P}--dry-run 与 --apply 不能同时传（二选一：默认即 dry-run，实抓只传 --apply）`);
  process.exit(2);
}
// --allow-private 裸传=全放行（仅 fixture）；=host:port 形只放行点名权威。
// 两形都必须与 --root 同传：真实队列（无 --root）误加直接报错，不靠文档警告。
const allowPrivateArgs = argv.filter((a) => a === "--allow-private" || a.startsWith("--allow-private="));
const ALLOW_PRIVATE_ALL = allowPrivateArgs.includes("--allow-private");
const ALLOW_PRIVATE_HOSTS = new Set(
  allowPrivateArgs
    .filter((a) => a.startsWith("--allow-private="))
    .flatMap((a) => a.slice("--allow-private=".length).split(","))
    .map((s) => s.trim().toLowerCase().replace(/^\[(.*)\](:\d+)?$/, "$1$2"))
    .filter(Boolean),
);
if (allowPrivateArgs.length > 0 && flag("--root") === undefined) {
  console.error(`${P}--allow-private 只许与 --root <fixture目录> 同传自测，禁止对真实队列放行私网`);
  process.exit(2);
}
if (allowPrivateArgs.length > 0 && !JSON_OUT) {
  console.error(`${P}⚠️ --allow-private 已启用（${ALLOW_PRIVATE_ALL ? "全放行" : [...ALLOW_PRIVATE_HOSTS].join(",")}），仅限 fixture 自测`);
}
const CONCURRENCY = Math.max(1, Math.min(16, Number(flag("--concurrency") ?? 4) || 4));
const TIMEOUT_MS = Math.max(1000, Number(flag("--timeout-ms") ?? 10_000) || 10_000);
const DATE = flag("--date") ?? new Date().toISOString().slice(0, 10);
const ROOT = resolve(flag("--root") ?? resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const BASELINE_PATH = resolve(ROOT, "scripts/icon-coverage-baseline.json");
const BRAND_DIR = resolve(ROOT, "apps/web-overlay/public/brand-icons");
const NAV_PATH = resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation.json");
const NAV_DEFAULT_PATH = resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation-default.json");
const SEED_PATH = resolve(ROOT, "apps/api/src/seed-data.json");
const MAX_ICON_BYTES = 1024 * 1024;
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function readJson(path, label) {
  if (!existsSync(path)) {
    console.error(`${P}找不到${label}：${path}`);
    process.exit(2);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`${P}${label}解析失败：${e.message}`);
    process.exit(2);
  }
}

// ---------- 队列消费：按 URL 去重（navigation 与 default 同批站只抓一次） ----------
const baseline = readJson(BASELINE_PATH, "图标覆盖基线");
if (!Array.isArray(baseline.pendingQueue)) {
  console.error(`${P}基线形状非法：pendingQueue 不是数组`);
  process.exit(2);
}
if (!Array.isArray(baseline.duplicateIcons?.groups)) {
  // 缺占位组数据时静默放行 = 抓到占位图也落盘，fail-closed 直接报错
  console.error(`${P}基线形状非法：duplicateIcons.groups 缺失，占位组拒绝无法执行`);
  process.exit(2);
}
const sourceFilter = flag("--source");
const onlyFilter = flag("--only");
const targetsArg = flag("--targets");
const shardArg = flag("--shard");
// 远端裸 favicon：icon 直接指向站点根 /favicon.ico|png（无查询串/子路径）。
// 前端 isRemoteRawFavicon 拦截回落字母，这类站不在 pendingQueue，靠 --targets 抓；
// 回写也只许覆盖这一形（见 insertIcon），普通远程/本地 icon 永不覆盖。
const REMOTE_RAW_FAVICON = /^https?:\/\/[^/]+\/favicon\.(ico|png)$/i;
const isOverwritableIcon = (icon) =>
  !(typeof icon === "string" && icon.trim()) || REMOTE_RAW_FAVICON.test(icon.trim());

let plan;
let planSource = "pendingQueue";
if (targetsArg !== undefined) {
  planSource = "targets";
  if (onlyFilter !== undefined || sourceFilter !== undefined || shardArg !== undefined) {
    console.error(`${P}--targets 显式清单与 --only/--source/--shard 互斥（清单本身即筛选，分批请拆清单文件）`);
    process.exit(2);
  }
  const targets = readJson(resolve(targetsArg), "--targets 清单");
  if (!Array.isArray(targets) || targets.length === 0) {
    console.error(`${P}--targets 清单须为非空 JSON 数组：[{title,url,entries:[{source,id}]}]`);
    process.exit(2);
  }
  const SOURCES = new Set(["navigation", "navigation-default", "seed-data"]);
  const byUrl = new Map();
  const entryOwner = new Map(); // source:id -> url（同一条目挂两个 URL 是清单错误）
  for (const [i, t] of targets.entries()) {
    const bad = (msg) => {
      console.error(`${P}--targets 清单第 ${i + 1} 条非法：${msg}`);
      process.exit(2);
    };
    if (!t || typeof t !== "object") bad("不是对象");
    const title = typeof t.title === "string" ? t.title.trim() : "";
    const url = typeof t.url === "string" ? t.url.trim() : "";
    if (!title) bad("title 缺失");
    let parsed;
    try { parsed = new URL(url); } catch { bad(`url 不可解析：${t.url}`); }
    if (!/^https?:$/.test(parsed.protocol)) bad(`url 只许 http(s)：${url}`);
    if (!Array.isArray(t.entries) || t.entries.length === 0) bad("entries 须为非空数组");
    if (!byUrl.has(url)) byUrl.set(url, { id: null, title, url, entries: [] });
    const site = byUrl.get(url);
    for (const e of t.entries) {
      if (!e || !SOURCES.has(e.source)) bad(`entries[].source 只许 navigation/navigation-default/seed-data，收到：${e?.source}`);
      const id = e.source === "seed-data" ? url : typeof e.id === "string" ? e.id.trim() : "";
      if (!id) bad(`entries[]（${e.source}）id 缺失`);
      const key = `${e.source}:${id}`;
      if (entryOwner.has(key) && entryOwner.get(key) !== url) bad(`条目 ${key} 同时挂在两个 URL 上`);
      entryOwner.set(key, url);
      if (!site.entries.some((x) => x.source === e.source && x.id === id)) site.entries.push({ source: e.source, id });
    }
    site.id = site.entries[0].id;
  }
  plan = [...byUrl.values()];
  // 预检（抓取前 fail-closed）：条目须真实存在，且现有 icon 只许缺失/远端裸——
  // 普通远程/本地 icon 不覆盖，清单里混入说明批次已过期或 id 写错，先剔除再跑，
  // 不许抓完才发现回写不进去、留孤儿文件。seed 同 URL 可覆盖时自动同改三源。
  const navById = (path) => {
    const map = new Map();
    if (!existsSync(path)) return map;
    const walk = (items) => {
      for (const it of items ?? []) {
        if (it?.id) map.set(it.id, it);
        walk(it?.items);
        walk(it?.subCategories);
      }
    };
    walk(readJson(path, path).navigationItems);
    return map;
  };
  const navIndex = { navigation: navById(NAV_PATH), "navigation-default": navById(NAV_DEFAULT_PATH) };
  const seedSites = existsSync(SEED_PATH) ? (readJson(SEED_PATH, SEED_PATH).sites ?? []) : [];
  const problems = [];
  const normUrl = (u) => String(u ?? "").trim().replace(/\/+$/, "");
  for (const site of plan) {
    for (const e of site.entries) {
      if (e.source === "seed-data") {
        const matches = seedSites.filter((s) => s.url === site.url);
        if (matches.length === 0) problems.push(`${site.title} seed-data 无同 URL 站点（${site.url}）`);
        else if (matches.some((s) => !isOverwritableIcon(s.icon)))
          problems.push(`${site.title} seed-data 现有 icon 不是远端裸 favicon，不覆盖：${matches.find((s) => !isOverwritableIcon(s.icon)).icon}`);
        continue;
      }
      const item = navIndex[e.source].get(e.id);
      if (!item) problems.push(`${site.title} ${e.source} 条目不存在：${e.id}`);
      else if (normUrl(item.href) !== normUrl(site.url))
        // id 写错到另一远端裸/缺失站时，只验存在+icon 形态会把别站图标回写进来；
        // 条目 href 须与清单 url 一致（仅尾斜杠差异放行），不一致先修正清单。
        problems.push(`${site.title} ${e.source}:${e.id} href 与清单 url 不一致（href=${item.href ?? "缺失"}，url=${site.url}），疑 id 写错`);
      else if (!isOverwritableIcon(item.icon))
        problems.push(`${site.title} ${e.source}:${e.id} 现有 icon 不是远端裸 favicon，不覆盖：${item.icon}`);
    }
    if (!site.entries.some((e) => e.source === "seed-data")) {
      const matches = seedSites.filter((s) => s.url === site.url);
      if (matches.length > 0 && matches.every((s) => isOverwritableIcon(s.icon))) {
        site.entries.push({ source: "seed-data", id: site.url });
      } else if (matches.length > 0) {
        // seed 同 URL 但 icon 非远端裸：不自动同改，且须留痕（dry-run/报告标注），
        // 否则三源不一致只能靠人工看 plan entries。
        site.seedSkipped = matches.find((s) => !isOverwritableIcon(s.icon)).icon;
      }
    }
  }
  if (problems.length > 0) {
    console.error(`${P}--targets 预检不过（未抓取、未写文件），先修正清单：\n  ${problems.join("\n  ")}`);
    process.exit(2);
  }
} else {
  const byUrl = new Map();
  for (const q of baseline.pendingQueue) {
    if (sourceFilter && q.source !== sourceFilter) continue;
    if (onlyFilter && !`${q.id} ${q.title} ${q.url}`.includes(onlyFilter)) continue;
    const key = String(q.url ?? "").trim();
    if (!key) continue;
    if (!byUrl.has(key)) byUrl.set(key, { id: q.id, title: q.title, url: key, entries: [] });
    byUrl.get(key).entries.push({ source: q.source, id: q.id });
  }
  plan = [...byUrl.values()];
  if (shardArg) {
    const m = /^(\d+)\/(\d+)$/.exec(shardArg);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) {
      console.error(`${P}--shard 形如 1/3，收到：${shardArg}`);
      process.exit(2);
    }
    const [idx, total] = [Number(m[1]), Number(m[2])];
    plan = plan.filter((_, i) => i % total === idx - 1);
  }
}
const limit = Number(flag("--limit") ?? 0);
if (limit > 0) plan = plan.slice(0, limit);

// ---------- 占位组与既有文件哈希（撞组拒绝） ----------
const placeholderShas = new Set(baseline.duplicateIcons.groups.map((g) => g.sha256));
// 既有 brand-icons 按大小建索引，只对同大小候选算哈希（与门禁同法，避免全量哈希）
const existingBySize = new Map();
if (existsSync(BRAND_DIR)) {
  for (const name of readdirSync(BRAND_DIR)) {
    const st = statSync(resolve(BRAND_DIR, name));
    if (!st.isFile()) continue;
    if (!existingBySize.has(st.size)) existingBySize.set(st.size, []);
    existingBySize.get(st.size).push(name);
  }
}
const existingShaCache = new Map();
function existingFileWithSha(buf, sha) {
  for (const name of existingBySize.get(buf.length) ?? []) {
    if (!existingShaCache.has(name)) {
      existingShaCache.set(name, createHash("sha256").update(readFileSync(resolve(BRAND_DIR, name))).digest("hex"));
    }
    if (existingShaCache.get(name) === sha) return name;
  }
  return null;
}
const acceptedShas = new Map(); // sha -> 首个接受的站标题（同批撞图拒绝）

// ---------- 图片魔数与尺寸 ----------
/**
 * SVG 安全判定（落盘同源 /brand-icons/*.svg，直访即同源文档，须防 XSS）：
 * 先把数字/命名实体解码（可多层，如 &#106;avascript:、&Tab;javascript:），
 * 再查脚本类标签、事件处理器、危险 scheme 与外链引用。图标只需静态矢量：
 * foreignObject/iframe/object/embed/form/base/meta/link/animate/set 等一律拒；
 * use/image/a 的 href 只许 #片段（image 另许 data:image/），外链拒。
 */
function decodeSvgEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", colon: ":", tab: "\t", newline: "\n", sol: "/" };
  let out = text;
  for (let round = 0; round < 3; round++) {
    const next = out
      .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
      .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
      .replace(/&([a-z]+);/gi, (m, name) => named[name.toLowerCase()] ?? m);
    if (next === out) break;
    out = next;
  }
  return out;
}
function isUnsafeSvg(text) {
  const decoded = decodeSvgEntities(text);
  if (/<!ENTITY/i.test(decoded)) return true; // XXE/实体扩张
  if (
    /<\s*(script|foreignObject|iframe|frame|frameset|object|embed|form|base|meta|link|audio|video|source|track|input|button|textarea|select|animate|set)\b/i.test(decoded)
  ) {
    return true;
  }
  if (/\son\w+\s*=/i.test(decoded)) return true;
  // 去掉空白/控制字符后查危险 scheme（java\tscript: 之类浏览器会拼回）
  const compact = decoded.replace(/[\s\u0000-\u001f\u007f]/g, "");
  if (/javascript:|vbscript:|data:text\/html/i.test(compact)) return true;
  if (/@import|expression\s*\(/i.test(decoded)) return true;
  for (const m of decoded.matchAll(/url\(\s*['"]?([^)'"]*)/gi)) {
    const ref = m[1].trim();
    if (ref && !ref.startsWith("#") && !/^data:image\//i.test(ref)) return true;
  }
  for (const m of decoded.matchAll(/<([a-z][\w:-]*)\b[^>]*?\b(?:xlink:href|href|src|action|formaction|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const tag = m[1].toLowerCase();
    const ref = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (!ref || ref.startsWith("#")) continue;
    if (tag === "image" && /^data:image\//i.test(ref)) continue;
    return true; // use/image/a 等任何外链引用（http/data:text/相对路径）都拒
  }
  return false;
}
function inspectImage(buf) {
  if (!buf || buf.length === 0) return null;
  const u16le = (o) => buf.readUInt16LE(o);
  const u32be = (o) => buf.readUInt32BE(o);
  // PNG
  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
    return { format: "png", ext: "png", width: u32be(16), height: u32be(20) };
  }
  // JPEG：扫 SOF0/SOF2
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let o = 2;
    while (o + 9 < buf.length) {
      if (buf[o] !== 0xff) break;
      const marker = buf[o + 1];
      const len = buf.readUInt16BE(o + 2);
      if (marker === 0xc0 || marker === 0xc2) {
        return { format: "jpeg", ext: "jpg", height: buf.readUInt16BE(o + 5), width: buf.readUInt16BE(o + 7) };
      }
      if (len < 2) break;
      o += 2 + len;
    }
    return { format: "jpeg", ext: "jpg", width: null, height: null };
  }
  // GIF
  if (buf.length >= 10 && /^GIF8[79]a$/.test(buf.toString("ascii", 0, 6))) {
    return { format: "gif", ext: "gif", width: u16le(6), height: u16le(8) };
  }
  // ICO / CUR
  if (buf.length >= 8 && u16le(0) === 0 && (u16le(2) === 1 || u16le(2) === 2)) {
    const count = u16le(4);
    let best = 0;
    for (let i = 0; i < count && 6 + i * 16 + 2 <= buf.length; i++) {
      const w = buf[6 + i * 16] || 256;
      const h = buf[6 + i * 16 + 1] || 256;
      best = Math.max(best, Math.min(w, h));
    }
    if (count > 0 && best > 0) return { format: "ico", ext: "ico", width: best, height: best };
    return null;
  }
  // WebP
  if (buf.length >= 21 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X" && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { format: "webp", ext: "webp", width: w, height: h };
    }
    return { format: "webp", ext: "webp", width: null, height: null };
  }
  // BMP
  if (buf.length >= 26 && buf.toString("ascii", 0, 2) === "BM") {
    return { format: "bmp", ext: "bmp", width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
  }
  // AVIF
  if (buf.length >= 12 && buf.toString("ascii", 4, 8) === "ftyp" && /^(avif|avis)$/.test(buf.toString("ascii", 8, 12))) {
    return { format: "avif", ext: "avif", width: null, height: null };
  }
  // SVG（文本）：须含 <svg 且不带脚本/事件处理器（自有域名直出防 XSS）
  const head = buf.subarray(0, Math.min(buf.length, 4096)).toString("utf8").replace(/^﻿/, "").trimStart();
  if (/^(<\?xml|<!--|<!DOCTYPE|<svg[\s>])/i.test(head) && /<svg[\s>]/i.test(buf.toString("utf8"))) {
    const text = buf.toString("utf8");
    if (isUnsafeSvg(text)) {
      return { format: "svg-unsafe", ext: "svg", width: null, height: null };
    }
    const tag = /<svg[^>]*>/i.exec(text)?.[0] ?? "";
    const w = /\bwidth\s*=\s*["']?([\d.]+)/i.exec(tag);
    const h = /\bheight\s*=\s*["']?([\d.]+)/i.exec(tag);
    const vb = /viewBox\s*=\s*["']([\d.\s-]+)["']/i.exec(tag);
    let width = w ? Math.round(Number(w[1])) : null;
    let height = h ? Math.round(Number(h[1])) : null;
    if ((width === null || height === null) && vb) {
      const parts = vb[1].trim().split(/\s+/).map(Number);
      if (parts.length === 4) [width, height] = [Math.round(parts[2]), Math.round(parts[3])];
    }
    // 无尺寸 SVG 是可缩放矢量，按合格处理（width=null 且 scalable）
    return { format: "svg", ext: "svg", width, height, scalable: true };
  }
  return null;
}

// ---------- 网络：私网拦截 + 手动重定向逐跳复检 + 有界读 ----------
function isPrivateIpv4(a, b, c) {
  return (
    a === 0 || // 0.0.0.0/8 本网
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) || // 链路本地
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // 192.0.0/24 特殊 + TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // 6to4 中继（已弃用）
    (a === 198 && (b === 18 || b === 19)) || // 基准测试 198.18/15
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // 组播 224/4 + 保留 240/4（含 255.255.255.255 广播）
  );
}
/** IPv6 展开为 8 个 hextet（处理 :: 压缩与尾部内嵌 IPv4）；解析不了返回 null。 */
function expandIpv6(ip) {
  let v = ip.toLowerCase();
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (v4Tail) {
    const [a, b, c, d] = v4Tail[1].split(".").map(Number);
    if ([a, b, c, d].some((n) => n > 255)) return null;
    v = `${v.slice(0, v4Tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = v.split("::");
  if (halves.length > 2) return null;
  const parse = (s) => (s === "" ? [] : s.split(":").map((h) => parseInt(h, 16)));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const parts =
    halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  if (parts.length !== 8 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return parts;
}
function isPrivateIp(ip) {
  // WHATWG URL 的 hostname 对 IPv6 字面量保留方括号，DNS 结果则不带——两边都剥
  const bare = String(ip).trim().toLowerCase().replace(/^\[(.*)\]$/, "$1").split("%")[0];
  const kind = isIP(bare);
  if (kind === 4) {
    const [a, b, c] = bare.split(".").map(Number);
    return isPrivateIpv4(a, b, c);
  }
  if (kind !== 6) return true; // IP 形态却解析不了：fail-closed
  const h = expandIpv6(bare);
  if (!h) return true;
  const embeddedV4 = (hi, lo) => isPrivateIpv4(hi >> 8, hi & 0xff, lo >> 8);
  if (h.every((n) => n === 0)) return true; // :: 未指定
  if (h.slice(0, 7).every((n) => n === 0) && h[7] === 1) return true; // ::1 回环
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地（fe80–febf）
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 丢弃段
  if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // 2001:db8::/32 文档段
  // IPv4-mapped ::ffff:0:0/96：内嵌 IPv4 按 IPv4 规则复检（::ffff:7f00:1 形亦然）
  if (h.slice(0, 5).every((n) => n === 0) && h[5] === 0xffff) return embeddedV4(h[6], h[7]);
  // NAT64 64:ff9b::/96 内嵌 IPv4 复检；本地用 NAT64 64:ff9b:1::/48 直接拦
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
  if (h[0] === 0x0064 && h[1] === 0xff9b && h.slice(2, 6).every((n) => n === 0)) return embeddedV4(h[6], h[7]);
  // 6to4 2002::/16：hextet[1..2] 内嵌 IPv4 复检
  if (h[0] === 0x2002) return embeddedV4(h[1], h[2]);
  return false;
}
async function assertPublicHost(url) {
  // hostname：IPv6 带方括号（如 [::1]），先剥括号/尾点再判定
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1").replace(/\.$/, "");
  if (ALLOW_PRIVATE_ALL) return;
  if (ALLOW_PRIVATE_HOSTS.has(host) || ALLOW_PRIVATE_HOSTS.has(`${host}:${url.port}`)) return;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw Object.assign(new Error(`私网主机 ${host}`), { failure: "blocked-private" });
  }
  if (isIP(host.split("%")[0]) !== 0 || host.includes(":")) {
    if (isPrivateIp(host)) throw Object.assign(new Error(`私网 IP ${host}`), { failure: "blocked-private" });
    return;
  }
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch (e) {
    throw Object.assign(new Error(`DNS 解析失败 ${host}：${e.code ?? e.message}`), { failure: "dns" });
  }
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw Object.assign(new Error(`${host} 解析到私网地址`), { failure: "blocked-private" });
  }
}
async function readLimited(res, maxBytes) {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw Object.assign(new Error(`响应超过 ${maxBytes} 字节上限`), { failure: "invalid-image" });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
function classifyFetchError(e) {
  if (e.failure) return e.failure;
  const msg = `${e.name ?? ""} ${e.message ?? ""} ${e.cause?.code ?? ""} ${e.cause?.message ?? ""}`;
  if (/timeout|aborted/i.test(msg)) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return "dns";
  if (/certificate|TLS|SSL|EPROTO/i.test(msg)) return "tls";
  if (/ECONNREFUSED|ECONNRESET|EPIPE|fetch failed/i.test(msg)) return "dead";
  return "dead";
}
/** GET 并跟随重定向（≤5 跳，逐跳私网复检）。返回 {status, finalUrl, buf}；网络错抛带 failure 的 Error。 */
async function fetchBounded(urlStr, maxBytes, accept) {
  let current = new URL(urlStr);
  for (let hop = 0; hop <= 5; hop++) {
    if (!/^https?:$/.test(current.protocol)) {
      throw Object.assign(new Error(`非 http(s) 协议：${current.protocol}`), { failure: "invalid-image" });
    }
    await assertPublicHost(current);
    let res;
    try {
      res = await fetch(current, {
        redirect: "manual",
        headers: { "User-Agent": UA, Accept: accept },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw Object.assign(new Error(e.cause?.message ?? e.message), { failure: classifyFetchError(e) });
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc || hop === 5) return { status: res.status, finalUrl: current.toString(), buf: Buffer.alloc(0) };
      current = new URL(loc, current);
      continue;
    }
    const buf = res.status >= 200 && res.status < 300 ? await readLimited(res, maxBytes) : Buffer.alloc(0);
    if (!(res.status >= 200 && res.status < 300)) await res.body?.cancel().catch(() => {});
    return { status: res.status, finalUrl: current.toString(), buf };
  }
  throw Object.assign(new Error("重定向过多"), { failure: "dead" });
}

// ---------- 候选收集 ----------
// 按 hostname 判域（裸域名与子域名都算）：旧正则 (^|\.)domain\/ 对
// https://google.com/s2/... 不匹配（域名前是 /），裸域名会漏过。
const THIRD_PARTY_FAVICON = [
  { domain: "google.com", path: /^\/s2\/favicons/i },
  { domain: "gstatic.com", path: /^\/favicon/i },
  { domain: "duckduckgo.com", path: /^\/ip3\//i },
  { domain: "icon.horse" },
  { domain: "faviconkit.com" },
  { domain: "favicone.com" },
];
function isThirdPartyFavicon(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  return THIRD_PARTY_FAVICON.some(
    (r) => (host === r.domain || host.endsWith(`.${r.domain}`)) && (!r.path || r.path.test(u.pathname)),
  );
}

function parseAttrs(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}
function declaredSize(sizes) {
  if (!sizes) return null;
  if (/any/i.test(sizes)) return 512;
  let best = null;
  for (const m of sizes.matchAll(/(\d+)\s*x\s*(\d+)/gi)) best = Math.max(best ?? 0, Math.min(Number(m[1]), Number(m[2])));
  return best;
}
/** 尺寸优选分桶：128–256 最佳，其后 64–127、257–512、32–63、未知、<32、>512 */
function sizeBucket(size) {
  if (size === null || size === undefined) return 4;
  if (size >= 128 && size <= 256) return 0;
  if (size >= 64 && size < 128) return 1;
  if (size > 256 && size <= 512) return 2;
  if (size >= 32 && size < 64) return 3;
  if (size < 32) return 5;
  return 6;
}
function sortCandidates(cands) {
  return cands.sort(
    (a, b) => sizeBucket(a.declared) - sizeBucket(b.declared) || (b.declared ?? 0) - (a.declared ?? 0),
  );
}
function parseHtmlIcons(html, baseUrl) {
  const icons = [];
  let manifestHref = null;
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseAttrs(m[0]);
    const rel = (attrs.rel ?? "").toLowerCase();
    const href = (attrs.href ?? "").trim();
    if (!href) continue;
    if (rel.split(/\s+/).includes("manifest")) {
      try { manifestHref = new URL(href, baseUrl).toString(); } catch { /* 忽略坏声明 */ }
      continue;
    }
    if (!/(^|\s)(shortcut\s+)?icon(\s|$)|apple-touch-icon/.test(rel)) continue;
    icons.push({ href, declared: declaredSize(attrs.sizes), rel });
  }
  return { icons, manifestHref };
}

// ---------- 单站抓取 ----------
async function fetchSite(site) {
  const failures = []; // {failure, detail}
  const notes = [];
  let fallback = null; // 16–31px 的合格图，等更好候选无果再用
  const tried = new Set();

  const consider = async (candidateUrl, via, declared) => {
    // 返回 "accepted" 对象 / null（继续找）；失败记入 failures
    let buf;
    if (candidateUrl.startsWith("data:")) {
      const m = /^data:image\/[\w.+-]+(?:;base64)?,(.*)$/s.exec(candidateUrl);
      if (!m) {
        failures.push({ failure: "invalid-image", detail: "data URI 形态不明" });
        return null;
      }
      buf = candidateUrl.includes(";base64,") ? Buffer.from(m[1], "base64") : Buffer.from(decodeURIComponent(m[1]), "utf8");
      if (buf.length > MAX_ICON_BYTES) {
        failures.push({ failure: "invalid-image", detail: "data URI 图标超过 1MB" });
        return null;
      }
    } else {
      if (isThirdPartyFavicon(candidateUrl)) {
        notes.push(`跳过第三方 favicon 服务候选：${candidateUrl.slice(0, 80)}`);
        return null;
      }
      if (tried.has(candidateUrl)) return null;
      tried.add(candidateUrl);
      let r;
      try {
        r = await fetchBounded(candidateUrl, MAX_ICON_BYTES, "image/*,*/*;q=0.8");
      } catch (e) {
        failures.push({ failure: e.failure ?? "dead", detail: `${candidateUrl}：${e.message}` });
        return null;
      }
      if (r.status === 403) {
        failures.push({ failure: "http-403", detail: `${candidateUrl} 返回 403` });
        return null;
      }
      if (r.status < 200 || r.status >= 300) {
        // 直探 404 是常态不记失败（无声明由最终分类兜底）；声明过的候选 404 记 http-404 供分诊
        if (via !== "favicon-probe") failures.push({ failure: `http-${r.status}`, detail: `${candidateUrl} 返回 ${r.status}` });
        return null;
      }
      buf = r.buf;
    }
    const info = inspectImage(buf);
    if (!info || info.format === "svg-unsafe") {
      failures.push({
        failure: "invalid-image",
        detail: `${candidateUrl.slice(0, 80)} 魔数校验不过${info?.format === "svg-unsafe" ? "（SVG 带脚本/事件/外链引用）" : ""}`,
      });
      return null;
    }
    const sha = sha256hex(buf);
    if (placeholderShas.has(sha)) {
      failures.push({ failure: "placeholder-duplicate", detail: `${candidateUrl.slice(0, 80)} sha256 撞占位组 ${sha.slice(0, 12)}…` });
      return null;
    }
    const existing = existingFileWithSha(buf, sha);
    if (existing) {
      failures.push({ failure: "placeholder-duplicate", detail: `与既有 brand-icons/${existing} 字节相同` });
      return null;
    }
    if (acceptedShas.has(sha)) {
      failures.push({ failure: "placeholder-duplicate", detail: `与本批已接受的「${acceptedShas.get(sha)}」字节相同` });
      return null;
    }
    const minDim = info.width !== null && info.height !== null ? Math.min(info.width, info.height) : null;
    const candidate = { buf, info, sha, via, sourceUrl: candidateUrl, declared };
    if (info.scalable || minDim === null || minDim >= 32) {
      acceptedShas.set(sha, site.title); // 同步登记：并发下同字节只接受一份
      return candidate;
    }
    if (minDim >= 16) {
      if (!fallback || minDim > Math.min(fallback.info.width, fallback.info.height)) fallback = candidate;
      return null;
    }
    failures.push({ failure: "too-small", detail: `${candidateUrl.slice(0, 80)} 只有 ${info.width}x${info.height}` });
    return null;
  };

  // ① 首页 link icon
  let homepage = null;
  let manifestHref = null;
  try {
    const r = await fetchBounded(site.url, MAX_HTML_BYTES, "text/html,*/*;q=0.8");
    if (r.status === 403) failures.push({ failure: "http-403", detail: `首页 ${site.url} 返回 403` });
    else if (r.status < 200 || r.status >= 300) failures.push({ failure: `http-${r.status}`, detail: `首页 ${site.url} 返回 ${r.status}` });
    else homepage = r;
  } catch (e) {
    failures.push({ failure: e.failure ?? "dead", detail: `首页 ${site.url}：${e.message}` });
  }
  let origin = null;
  try { origin = new URL(homepage?.finalUrl ?? site.url).origin; } catch { /* 队列 URL 已在计划期校验 */ }
  if (homepage) {
    const parsed = parseHtmlIcons(homepage.buf.toString("utf8"), homepage.finalUrl);
    manifestHref = parsed.manifestHref;
    const cands = [];
    for (const icon of parsed.icons) {
      if (icon.href.startsWith("data:")) cands.push({ url: icon.href, declared: icon.declared });
      else {
        try { cands.push({ url: new URL(icon.href, homepage.finalUrl).toString(), declared: icon.declared }); }
        catch { notes.push(`忽略不可解析的 icon href：${icon.href.slice(0, 80)}`); }
      }
    }
    for (const c of sortCandidates(cands)) {
      const got = await consider(c.url, "link-icon", c.declared);
      if (got) return finish(site, got, notes);
    }
  }
  // ② /favicon.* 直探
  if (origin) {
    for (const path of ["/favicon.ico", "/favicon.png", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]) {
      const got = await consider(`${origin}${path}`, "favicon-probe", null);
      if (got) return finish(site, got, notes);
    }
  }
  // ③ manifest icons
  const manifestUrls = manifestHref ? [manifestHref] : origin ? [`${origin}/manifest.json`, `${origin}/site.webmanifest`] : [];
  for (const mUrl of manifestUrls) {
    let manifest = null;
    try {
      const r = await fetchBounded(mUrl, MAX_MANIFEST_BYTES, "application/manifest+json,application/json,*/*;q=0.8");
      if (r.status >= 200 && r.status < 300) manifest = JSON.parse(r.buf.toString("utf8"));
    } catch { /* manifest 缺失/坏 JSON 是常态，不记失败 */ }
    if (!manifest || !Array.isArray(manifest.icons)) continue;
    const cands = [];
    for (const icon of manifest.icons) {
      if (!icon?.src) continue;
      try { cands.push({ url: new URL(icon.src, mUrl).toString(), declared: declaredSize(icon.sizes) }); } catch { /* 忽略 */ }
    }
    for (const c of sortCandidates(cands)) {
      const got = await consider(c.url, "manifest", c.declared);
      if (got) return finish(site, got, notes);
    }
    break; // 声明的 manifest 已读过就不再猜默认路径
  }
  if (fallback) {
    // 登记前复检同批撞图（fallback 收集期未登记）
    if (acceptedShas.has(fallback.sha)) {
      failures.push({ failure: "placeholder-duplicate", detail: `与本批已接受的「${acceptedShas.get(fallback.sha)}」字节相同` });
    } else {
      acceptedShas.set(fallback.sha, site.title);
      notes.push(`只取到 ${fallback.info.width}x${fallback.info.height} 小图（<32px 兜底接受）`);
      return finish(site, fallback, notes);
    }
  }
  // 失败分类优先级：占位 > 403 > 网络类 > 假图 > 太小 > 其它 http > 无声明
  const priority = (f) =>
    f === "placeholder-duplicate" ? 0
    : f === "http-403" ? 1
    : ["timeout", "dns", "dead", "tls", "blocked-private"].includes(f) ? 2
    : f === "invalid-image" ? 3
    : f === "too-small" ? 4
    : f.startsWith("http-") ? 5
    : 6;
  failures.sort((a, b) => priority(a.failure) - priority(b.failure));
  const top = failures[0] ?? { failure: "no-icon-declared", detail: "首页无 icon 声明、/favicon.* 直探与 manifest 均无可用图标" };
  return {
    id: site.id, title: site.title, url: site.url, entries: site.entries,
    ...(site.seedSkipped ? { seedSkipped: site.seedSkipped } : {}),
    status: "failed", failure: top.failure, detail: top.detail, notes,
  };
}
function sha256hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}
function finish(site, got, notes) {
  return {
    id: site.id, title: site.title, url: site.url, entries: site.entries,
    ...(site.seedSkipped ? { seedSkipped: site.seedSkipped } : {}),
    status: "ok", via: got.via, sourceUrl: got.sourceUrl,
    format: got.info.format, width: got.info.width, height: got.info.height,
    bytes: got.buf.length, sha256: got.sha, notes, _buf: got.buf, _ext: got.info.ext,
  };
}

// ---------- 落盘与回写 ----------
function targetFilename(site, ext, sha) {
  const u = new URL(site.url);
  let host = u.hostname.toLowerCase().replace(/^www\./, "");
  let slug = host.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "site";
  if (u.port) slug += `-${u.port}`;
  let name = `${slug}.${ext}`;
  const existingPath = resolve(BRAND_DIR, name);
  if (existsSync(existingPath)) {
    const existingSha = sha256hex(readFileSync(existingPath));
    if (existingSha !== sha) name = `${slug}-${sha.slice(0, 6)}.${ext}`;
  }
  return name;
}
function insertIcon(obj, iconPath) {
  if (typeof obj.icon === "string" && obj.icon.trim()) {
    // 已有图标只许覆盖远端裸 favicon（--targets 批次的目标形态）；
    // 普通远程/本地 icon 永不覆盖（预检已拦，此处是第二道闸）。
    if (!REMOTE_RAW_FAVICON.test(obj.icon.trim())) return false;
    obj.icon = iconPath;
    return true;
  }
  const out = {};
  let inserted = false;
  for (const [k, v] of Object.entries(obj)) {
    if (k === "icon") continue;
    out[k] = v;
    if (!inserted && (k === "description" || k === "href" || k === "url")) {
      out.icon = iconPath;
      inserted = true;
    }
  }
  if (!inserted) out.icon = iconPath;
  for (const k of Object.keys(obj)) delete obj[k];
  Object.assign(obj, out);
  return true;
}
function patchNavFile(path, idToIcon) {
  if (!existsSync(path) || idToIcon.size === 0) return 0;
  const data = readJson(path, path);
  let patched = 0;
  const walk = (items) => {
    for (const it of items ?? []) {
      if (it && idToIcon.has(it.id) && insertIcon(it, idToIcon.get(it.id))) patched++;
      walk(it?.items);
      walk(it?.subCategories);
    }
  };
  walk(data.navigationItems);
  if (patched > 0) writeFileSync(path, JSON.stringify(data, null, 2) + "\n", "utf8");
  return patched;
}
function patchSeedFile(path, urlToIcon) {
  if (!existsSync(path) || urlToIcon.size === 0) return 0;
  const data = readJson(path, path);
  let patched = 0;
  for (const s of data.sites ?? []) {
    if (urlToIcon.has(s.url) && insertIcon(s, urlToIcon.get(s.url))) patched++;
  }
  if (patched > 0) writeFileSync(path, JSON.stringify(data, null, 2) + "\n", "utf8");
  return patched;
}

// ---------- 主流程 ----------
for (const site of plan) {
  try {
    new URL(site.url);
  } catch {
    console.error(`${P}队列 URL 不可解析：${site.title} ${site.url}`);
    process.exit(2);
  }
}
if (!APPLY) {
  const report = {
    mode: "dry-run",
    planSource,
    queueEntries: baseline.pendingQueue.length,
    plan: plan.map((s) => ({
      id: s.id, title: s.title, url: s.url, entries: s.entries,
      ...(s.seedSkipped ? { seedSkipped: s.seedSkipped } : {}),
    })),
  };
  if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(
      planSource === "targets"
        ? `${P}dry-run（默认）：--targets 清单本批 ${plan.length} 站（预检已过）。不发请求、不写文件。`
        : `${P}dry-run（默认）：pendingQueue ${report.queueEntries} 条，去重/分片后本批 ${plan.length} 站。不发请求、不写文件。`,
    );
    for (const s of plan)
      console.log(`  ${s.title} ${s.url}（${s.entries.map((e) => e.source).join("+")}）${s.seedSkipped ? `；seed-data 同 URL 现有 icon 非远端裸，未自动同改：${s.seedSkipped}` : ""}`);
    console.log(`${P}实抓在电脑侧跑：node scripts/fetch-pending-icons.mjs --apply${targetsArg ? ` --targets=${targetsArg}` : shardArg ? ` --shard=${shardArg}` : ""} --results=icon-fetch-results.json`);
  }
  process.exit(0);
}

const results = new Array(plan.length);
let cursor = 0;
async function worker() {
  while (cursor < plan.length) {
    const i = cursor++;
    results[i] = await fetchSite(plan[i]);
    if (!JSON_OUT) {
      const r = results[i];
      console.log(r.status === "ok"
        ? `${P}✅ ${r.title} ${r.via} ${r.format} ${r.width ?? "?"}x${r.height ?? "?"}`
        : `${P}❌ ${r.title} ${r.failure}：${r.detail}`);
    }
  }
}
await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(plan.length, 1)) }, worker));

// 落盘 + 回写
mkdirSync(BRAND_DIR, { recursive: true });
const navPatch = new Map();
const defaultPatch = new Map();
const seedPatch = new Map();
for (const r of results) {
  if (r.status !== "ok") continue;
  const filename = targetFilename(r, r._ext, r.sha256);
  const iconPath = `/brand-icons/${filename}`;
  const dest = resolve(BRAND_DIR, filename);
  if (!existsSync(dest) || sha256hex(readFileSync(dest)) !== r.sha256) writeFileSync(dest, r._buf);
  r.icon = iconPath;
  for (const e of r.entries) {
    if (e.source === "navigation") navPatch.set(e.id, iconPath);
    else if (e.source === "navigation-default") defaultPatch.set(e.id, iconPath);
    else if (e.source === "seed-data") seedPatch.set(r.url, iconPath);
  }
  delete r._buf;
  delete r._ext;
}
const patched = {
  navigation: patchNavFile(NAV_PATH, navPatch),
  navigationDefault: patchNavFile(NAV_DEFAULT_PATH, defaultPatch),
  seedData: patchSeedFile(SEED_PATH, seedPatch),
};
// 失败分类回填基线理由（成功站留给 check-icon-coverage --update 移出并收紧棘轮）
let backfilled = 0;
if (!argv.includes("--no-backfill")) {
  const failByKey = new Map();
  for (const r of results) {
    if (r.status !== "failed") continue;
    for (const e of r.entries) failByKey.set(`${e.source}:${e.id}`, r);
  }
  for (const q of baseline.pendingQueue) {
    const r = failByKey.get(`${q.source}:${q.id}`);
    if (!r) continue;
    q.reason = `补抓失败 ${DATE}：${r.failure}（${String(r.detail).slice(0, 120)}）；待重试或人工取图，补上图标后须移出队列`;
    backfilled++;
  }
  if (backfilled > 0) writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf8");
}
const byFailure = {};
for (const r of results) if (r.status === "failed") byFailure[r.failure] = (byFailure[r.failure] ?? 0) + 1;
const report = {
  mode: "apply",
  planSource,
  date: DATE,
  summary: {
    total: results.length,
    ok: results.filter((r) => r.status === "ok").length,
    failed: results.filter((r) => r.status === "failed").length,
    byFailure,
    patched,
    backfilled,
  },
  results,
};
const resultsPath = flag("--results");
if (resultsPath) writeFileSync(resolve(resultsPath), JSON.stringify(report, null, 2) + "\n", "utf8");
if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`${P}本批 ${report.summary.total} 站：成功 ${report.summary.ok}、失败 ${report.summary.failed} ${JSON.stringify(byFailure)}`);
  console.log(`${P}回写 icon：navigation ${patched.navigation}、navigation-default ${patched.navigationDefault}、seed-data ${patched.seedData}；失败理由回填 ${backfilled} 条。`);
  console.log(`${P}下一步：node scripts/check-icon-coverage.mjs --update 收紧棘轮，再跑 check:icon-coverage 验绿，抽站截图确认非字母非占位后一片一 PR。`);
}
process.exit(0);
