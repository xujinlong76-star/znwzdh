#!/usr/bin/env node
/**
 * 渲染口径图标守卫：按渲染层实际拦截规则给种子站图标分类，终结旧守卫虚报。
 *
 * 背景：旧守卫 scripts/check-icon-coverage.mjs 把「远程 URL 可解析」记为
 * 有图标（classifyIcon 远程即 ok），主源报「有图标 1639、无图标 153」。
 * 但渲染层（apps/web-overlay/src/components/site-favicon.tsx 的
 * isRemoteRawFavicon / isThirdPartyIcon）会拦截远程 raw favicon 与第三方
 * 图标服务引用，改走 LOCAL_LOGO_MAP / 代理抓取，抓不到就是字母兜底。
 * 真保证有图的只有本地引用 1140 站，499 站是代理依赖——旧数字与渲染
 * 字母数无换算关系，棘轮降了字母未必降。
 *
 * 本守卫与旧守卫并行（旧守卫一字不动，避免与在途的图标补全工作撞文件）；
 * 待其落地后把本口径折叠进旧守卫、删本独立守卫，不许长期双轨。
 *
 * 口径（仓库内可复现，CI 不出网、不验远程可达性）：
 *   - 数据源同旧守卫三源：navigation.json + seed-data.json（主源）
 *     + navigation-default.json（default 源），分源计数不互借额度。
 *   - 每站四分类（+ missing）：
 *       · local-ok：`/` 开头、解析后仍在 apps/web-overlay/public 内、
 *         文件存在、非零字节、magic 与扩展名一致（png/jpg/gif/webp/
 *         ico/svg，svg 须含 <svg）。只有这类算真有图。
 *       · proxy-dependent：远程且被渲染拦截（raw favicon 形态或第三方
 *         图标服务）——不算有图标，单独计数棘轮。它是「无本地保证」
 *         的上界（其中一部分靠 LOCAL_LOGO_MAP / 代理抓取仍有图），
 *         不得称其为字母数；本守卫不建模 LOCAL_LOGO_MAP/标题规则。
 *       · remote-direct：远程未被拦截（站方 CDN 热链直通）——单独计数
 *         棘轮，防新增热链充数。
 *       · missing：无 icon——只报告不执法，棘轮仍归旧守卫
 *         （maxMissing / pendingQueue），防双轨判红口径打架。
 *       · broken：本地悬空 / 越界 / 零字节 / magic 不符 / URL 不可解析 /
 *         形态不明——直接判红，不进任何豁免。
 *   - 拦截名单与规则照抄 site-favicon.tsx 的 THIRD_PARTY_ICON_HOSTS /
 *     THIRD_PARTY_ICON_PATHS / isRemoteRawFavicon（该文件 1561-1606 行
 *     一带）。同步义务：渲染层改名单/规则时必须同批改这里，反之亦然；
 *     折叠进旧守卫时抽共享模块消双写。
 *   - 基线 scripts/icon-render-caliber-baseline.json 三字段只降不升、
 *     缺字段 fail-closed 按 0：maxProxyDependentMain、
 *     maxProxyDependentDefault、maxRemoteDirect（主源+default 合计）。
 *   - 输出禁止把 proxy-dependent 并入「有图标」合计；成功行与 --json
 *     必须并列报 total / local-ok / proxy-dependent / remote-direct /
 *     missing / broken。
 *
 * 用法：
 *   node scripts/check-icon-render-caliber.mjs             # 校验（默认）
 *   node scripts/check-icon-render-caliber.mjs --json      # 机器可读（stdout 仅 JSON）
 *   node scripts/check-icon-render-caliber.mjs --root=<dir> # 注入替代仓库根（自测用）
 *   node scripts/check-icon-render-caliber.mjs --update    # 确定性刷新基线
 *        （只允许在代理依赖确实下降后收紧棘轮时用；上升会被评审拦下）
 * 退出码：0 通过；1 broken / proxy-dependent 或 remote-direct 超基线；2 数据源读不了。
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const P = "[icon-render-caliber] ";
const flag = (name) => {
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const ROOT = resolve(flag("--root") ?? resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const BASELINE_PATH = resolve(ROOT, "scripts/icon-render-caliber-baseline.json");
const PUBLIC_DIR = resolve(ROOT, "apps/web-overlay/public");

function readJson(path, label) {
  if (!existsSync(path)) {
    console.error(`${P}找不到${label}：${path}（不做「文件不在就跳过」的推断）`);
    process.exit(2);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`${P}${label}解析失败：${e.message}`);
    process.exit(2);
  }
}

/** navigation*.json：递归收集带 href 的站点条目（分类节点只有 icon 字形名，不是站点） */
function navSites(nav, source = "navigation") {
  const out = [];
  const walk = (items) => {
    for (const it of items ?? []) {
      if (it && typeof it.href === "string" && it.href) {
        out.push({ source, id: String(it.id ?? it.href), title: String(it.title ?? ""), url: it.href, icon: it.icon, enabled: it.enabled !== false });
      }
      walk(it?.items);
      walk(it?.subCategories);
    }
  };
  walk(nav?.navigationItems);
  return out;
}

function seedSites(seed) {
  return (seed?.sites ?? []).map((s) => ({
    source: "seed-data",
    id: String(s.url ?? ""),
    title: String(s.title ?? ""),
    url: String(s.url ?? ""),
    icon: s.icon,
    enabled: true,
  }));
}

// --- 渲染拦截规则（照抄 site-favicon.tsx，见文件头同步义务） ---

/** 第三方图标服务域名黑名单（site-favicon.tsx THIRD_PARTY_ICON_HOSTS） */
const THIRD_PARTY_ICON_HOSTS = ["icon.horse", "favicon.cc", "yandex.st", "favicon.yandex.net"];
/** 路径型图标服务，按 URL 前缀拦（site-favicon.tsx THIRD_PARTY_ICON_PATHS） */
const THIRD_PARTY_ICON_PATHS = ["https://www.google.com/s2/favicons", "https://icons.duckduckgo.com/ip3/"];

function isThirdPartyIcon(u) {
  const host = u.hostname.toLowerCase();
  if (THIRD_PARTY_ICON_HOSTS.some((bad) => host === bad || host.endsWith(`.${bad}`))) return true;
  return THIRD_PARTY_ICON_PATHS.some((p) => u.href.startsWith(p));
}

/** 远端 raw favicon 盲猜地址（site-favicon.tsx isRemoteRawFavicon 的路径规则） */
function isRemoteRawFaviconPath(u) {
  const p = u.pathname.toLowerCase();
  if (p.endsWith("/favicon.ico") || p.endsWith("/favicon.png") || p.endsWith("/favicon.svg") || p === "/favicon.ico" || p.includes("favicon")) {
    return true;
  }
  return p === "/" || p === "";
}

// --- 本地引用 magic 校验 ---

const MAGIC = {
  ".png": (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  ".jpg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  ".jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  ".gif": (b) => b.length >= 6 && b.toString("ascii", 0, 6).match(/^GIF8[79]a$/) !== null,
  ".webp": (b) => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP",
  ".ico": (b) => b.length >= 4 && b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00,
  ".svg": (b) => b.toString("utf8").toLowerCase().includes("<svg"),
};

/**
 * 图标引用渲染口径判定：
 * local-ok / proxy-dependent / remote-direct / missing / broken
 */
function classifyIcon(icon) {
  if (typeof icon !== "string" || icon.trim() === "") return { kind: "missing" };
  const v = icon.trim();
  if (v.startsWith("/") && !v.startsWith("//")) {
    let rel;
    try {
      rel = decodeURIComponent(v.split(/[?#]/)[0]);
    } catch {
      return { kind: "broken", why: `本地图标路径不可解码：${v}` };
    }
    const p = resolve(PUBLIC_DIR, `.${rel}`);
    // 越界判红：旧守卫 resolve(PUBLIC_DIR, '.'+v) 后只查存在，
    // /../ 指向 public 外的真实文件会被误判为有图标。
    if (p !== PUBLIC_DIR && !p.startsWith(PUBLIC_DIR + sep)) {
      return { kind: "broken", why: `本地图标引用越界（解析后不在 apps/web-overlay/public 内）：${v}` };
    }
    if (!existsSync(p) || !statSync(p).isFile()) {
      return { kind: "broken", why: `本地图标文件不存在：apps/web-overlay/public${rel}` };
    }
    const bytes = readFileSync(p);
    if (bytes.length === 0) {
      return { kind: "broken", why: `本地图标文件零字节：apps/web-overlay/public${rel}` };
    }
    const ext = extname(rel).toLowerCase();
    const check = MAGIC[ext];
    if (!check) {
      return { kind: "broken", why: `本地图标扩展名无法判定 magic（仅 png/jpg/gif/webp/ico/svg）：${v}` };
    }
    if (!check(bytes)) {
      return { kind: "broken", why: `本地图标 magic 与扩展名 ${ext} 不符：apps/web-overlay/public${rel}` };
    }
    return { kind: "local-ok" };
  }
  if (/^https?:\/\//.test(v)) {
    let u;
    try {
      u = new URL(v);
    } catch {
      return { kind: "broken", why: `图标 URL 不可解析：${v}` };
    }
    if (isThirdPartyIcon(u) || isRemoteRawFaviconPath(u)) return { kind: "proxy-dependent" };
    return { kind: "remote-direct" };
  }
  return { kind: "broken", why: `图标引用形态不明（既非本地路径也非 http(s) URL）：${v}` };
}

const nav = readJson(resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation.json"), "navigation.json");
const navDefault = readJson(resolve(ROOT, "apps/web-overlay/src/navsphere/content/navigation-default.json"), "navigation-default.json");
const seed = readJson(resolve(ROOT, "apps/api/src/seed-data.json"), "seed-data.json");
const mainSites = [...navSites(nav), ...seedSites(seed)].filter((s) => s.enabled);
const defaultSites = navSites(navDefault, "navigation-default").filter((s) => s.enabled);

function countSites(sites) {
  const counts = { total: sites.length, localOk: 0, proxyDependent: 0, remoteDirect: 0, missing: 0, broken: 0 };
  const brokenList = [];
  for (const s of sites) {
    const c = classifyIcon(s.icon);
    if (c.kind === "local-ok") counts.localOk += 1;
    else if (c.kind === "proxy-dependent") counts.proxyDependent += 1;
    else if (c.kind === "remote-direct") counts.remoteDirect += 1;
    else if (c.kind === "missing") counts.missing += 1;
    else {
      counts.broken += 1;
      brokenList.push({ source: s.source, id: s.id, title: s.title, url: s.url, why: c.why });
    }
  }
  return { counts, brokenList };
}

const main = countSites(mainSites);
const dflt = countSites(defaultSites);
const brokenAll = [...main.brokenList, ...dflt.brokenList];
const remoteDirectTotal = main.counts.remoteDirect + dflt.counts.remoteDirect;

if (argv.includes("--update")) {
  const baseline = {
    _note: "渲染口径图标棘轮基线（scripts/check-icon-render-caliber.mjs）。proxy-dependent = 远程 raw favicon / 第三方图标服务引用，渲染层会拦截、靠 LOCAL_LOGO_MAP 或代理抓取才有图，不算真有图；它是无本地保证的上界，不是字母数。maxProxyDependentMain（主源 navigation+seed-data）与 maxProxyDependentDefault（navigation-default）分源只降不升、不许互借额度；maxRemoteDirect（主源+default 远程直连热链合计）只降不升。missing 棘轮归旧守卫 check-icon-coverage，本基线不重复执法；broken 直接判红无豁免。补图标转本地 brand-icons 后跑 --update 收紧，总数上升须在评审里说明。",
    maxProxyDependentMain: main.counts.proxyDependent,
    maxProxyDependentDefault: dflt.counts.proxyDependent,
    maxRemoteDirect: remoteDirectTotal,
    // 去运行时间戳：同输入两次 --update 必须逐字节一致（并行会话重生成不冲突）。
    // 追溯看 git log。
    updatedAt: "见 git 提交记录（本文件为确定性生成物，不写运行时钟）",
  };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n", "utf8");
  console.log(
    `${P}已刷新基线：主源 proxy-dependent ${main.counts.proxyDependent}（maxProxyDependentMain=${main.counts.proxyDependent}）、default proxy-dependent ${dflt.counts.proxyDependent}（maxProxyDependentDefault=${dflt.counts.proxyDependent}）、remote-direct 合计 ${remoteDirectTotal}（maxRemoteDirect=${remoteDirectTotal}）`,
  );
  process.exit(0);
}

const baselineRaw = readJson(BASELINE_PATH, "渲染口径图标基线");
// 基线缺字段按 0 处理（fail-closed，与旧守卫同纪律——删字段立刻判红，不静默放行）。
const baseline = {
  maxProxyDependentMain: typeof baselineRaw.maxProxyDependentMain === "number" ? baselineRaw.maxProxyDependentMain : 0,
  maxProxyDependentDefault: typeof baselineRaw.maxProxyDependentDefault === "number" ? baselineRaw.maxProxyDependentDefault : 0,
  maxRemoteDirect: typeof baselineRaw.maxRemoteDirect === "number" ? baselineRaw.maxRemoteDirect : 0,
};

const problems = [];
for (const b of brokenAll) {
  problems.push(`broken 坏引用：${b.title}（${b.url}，来源 ${b.source}）— ${b.why}`);
}
if (main.counts.proxyDependent > baseline.maxProxyDependentMain) {
  problems.push(
    `主源 proxy-dependent ${main.counts.proxyDependent} > 基线 maxProxyDependentMain ${baseline.maxProxyDependentMain}（棘轮只降不升；新站图标转本地 brand-icons，不许用远程 raw favicon / 第三方图标服务充数）`,
  );
}
if (dflt.counts.proxyDependent > baseline.maxProxyDependentDefault) {
  problems.push(
    `navigation-default proxy-dependent ${dflt.counts.proxyDependent} > 基线 maxProxyDependentDefault ${baseline.maxProxyDependentDefault}（分源棘轮只降不升，不许借主源额度）`,
  );
}
if (remoteDirectTotal > baseline.maxRemoteDirect) {
  problems.push(
    `remote-direct ${remoteDirectTotal} > 基线 maxRemoteDirect ${baseline.maxRemoteDirect}（棘轮只降不升；站方 CDN 热链直通不许充数，图标转本地 brand-icons）`,
  );
}

if (argv.includes("--json")) {
  console.log(
    JSON.stringify(
      {
        main: main.counts,
        default: dflt.counts,
        baseline,
        broken: brokenAll,
        problems,
      },
      null,
      2,
    ),
  );
} else if (problems.length === 0) {
  console.log(
    `${P}✅ 主源 ${main.counts.total} 站：local-ok（真有图）${main.counts.localOk}、proxy-dependent（无本地保证上界，非字母数）${main.counts.proxyDependent}（基线 maxProxyDependentMain=${baseline.maxProxyDependentMain}）、remote-direct ${main.counts.remoteDirect}、missing ${main.counts.missing}（只报告，棘轮归 check-icon-coverage）、broken ${main.counts.broken}；navigation-default ${dflt.counts.total} 站：local-ok（真有图）${dflt.counts.localOk}、proxy-dependent ${dflt.counts.proxyDependent}（基线 maxProxyDependentDefault=${baseline.maxProxyDependentDefault}）、remote-direct ${dflt.counts.remoteDirect}、missing ${dflt.counts.missing}、broken ${dflt.counts.broken}；remote-direct 合计 ${remoteDirectTotal}（基线 maxRemoteDirect=${baseline.maxRemoteDirect}）`,
  );
}

if (problems.length > 0) {
  for (const p of problems) console.error(`::error::${P}${p}`);
  console.error(`\n${P}❌ 渲染口径图标守卫未通过（${problems.length} 项）：\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}
process.exit(0);
