// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * 渲染期 URL 卫生：所有「用户/模型/插件能影响的地址」都必须过安全闸。
 *
 * 为什么需要一台扫描机（和 keyboard-activation.test.ts 同一个思路）：
 * 站点 URL 的源头是匿名投稿与插件清单，模型回答里的 Markdown 链接是模型输出，
 * RSS 的 `item.link` 是第三方 XML —— 它们最后都落进 `<a href>`、`window.open`
 * 或 `location.href =`。入库侧的 `httpUrl` schema 管不到历史脏数据，
 * 而 `javascript:` / `/\t/evil.com` / `https://显示名@真域` 只要有一次漏网，
 * 打穿的就是管理员或普通用户的浏览器。
 *
 * 三条硬口径（详见 lib/safe-url.ts）：
 *   - `href={...}` -> safeHref / safeSrc 包过
 *   - `window.open(...)` -> 用 safeWindowOpen（顺带补齐 noopener，防 reverse tabnabbing）
 *   - `location.href = ...` -> 值必须先过 safeHref 或（登录回调那种）normalizeCallbackUrl
 * 例外一律进 SANCTIONED 清单：写死在本地的导航常量可以是裸的，
 * 但必须给出「它为什么是静态的」证据，证据没了或者命中没了都会红。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位 overlay 根目录（镜像副本 apps/web/test 不会被误当成源） */
function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listSources(full, out);
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(relative(ROOT, full).replace(/\\/g, "/"));
  }
  return out;
}

/** 取从 openParen 之后的第一个顶层实参（按括号与引号配平，避开 replace('{"q"}') 这类内层括号） */
function firstArg(text: string, openParen: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openParen; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return text.slice(openParen + 1, i).split(",")[0] ?? "";
    } else if (ch === "," && depth === 1) {
      return text.slice(openParen + 1, i);
    }
  }
  return text.slice(openParen + 1);
}

/** 取 JSX 属性 `href={` 之后的表达式（花括号配平） */
function jsxExpr(text: string, braceIndex: number): string {
  let depth = 0;
  for (let i = braceIndex; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(braceIndex + 1, i);
    }
  }
  return text.slice(braceIndex + 1);
}

interface Hit {
  file: string;
  line: number;
  kind: "href" | "window.open" | "location";
  expr: string;
}

/** 表达式里出现这些形状，说明值是外部数据而不是本地常量 */
const EXTERNAL_SHAPE = String.raw`(?:\.(?:url|href|link|targetUrl|searchUrl|website|feedUrl|saveUrl|issueUrl|directUrl|image)\b|\b(?:url|href|link)(?:Url)?\b)`;

function collectHits(): Hit[] {
  const hits: Hit[] = [];
  for (const file of listSources(join(ROOT, "src"))) {
    // 安全闸自己的实现里有 window.open / '#'，不能当命中
    if (file === "src/lib/safe-url.ts") continue;
    const text = readFileSync(join(ROOT, file), "utf8");
    const lineOf = (index: number) => text.slice(0, index).split("\n").length;

    for (const m of text.matchAll(/\bhref=\{/g)) {
      const expr = jsxExpr(text, m.index! + m[0].length - 1).replace(/\s+/g, " ").trim();
      // 模板字面量以 / 开头：`/category/${slug}` 这类站内拼接不构成出口
      if (/^["'`]\/(?!\/)/.test(expr)) continue;
      if (!new RegExp(EXTERNAL_SHAPE, "i").test(expr)) continue;
      if (/safe(?:Href|Src)\(/.test(expr)) continue;
      hits.push({ file, line: lineOf(m.index!), kind: "href", expr });
    }
    for (const m of text.matchAll(/\bwindow\.open\(/g)) {
      const expr = firstArg(text, m.index! + m[0].length - 1).replace(/\s+/g, " ").trim();
      // 本地常量（写死的站内路径）不构成风险
      if (/^["'`]\/(?!\/)/.test(expr)) continue;
      hits.push({ file, line: lineOf(m.index!), kind: "window.open", expr });
    }
    // 只认「真的会导航」的写法：window.location(.href) = 与 location.assign/replace。
    // 裸 `location =` 会误伤 `const location = response.headers.get('location')` 这类变量声明。
    for (const m of text.matchAll(/\bwindow\.location(?:\.href)?\s*=\s*|\blocation\.(?:assign|replace)\(/g)) {
      const tail = text.slice(m.index! + m[0].length);
      const expr = (m[0].endsWith("(") ? firstArg(text, m.index! + m[0].length - 1) : tail.split("\n")[0])
        .replace(/[;]\s*$/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (/^["'`]\/(?!\/)/.test(expr)) continue;
      hits.push({ file, line: lineOf(m.index!), kind: "location", expr });
    }
  }
  return hits;
}

/**
 * 已经人工核对过的例外。
 * evidence 必须逐字出现在同一个文件里 —— 否则「它为什么安全」这个理由就过期了。
 */
const SANCTIONED: Array<{ file: string; kind: Hit["kind"]; expr: string; why: string; evidence: string[] }> = [
  // ---- 本地写死的导航常量（不是外部数据）----
  {
    file: "src/app/admin/AdminDashboardClient.tsx",
    kind: "href",
    expr: "item.href",
    why: "快捷管理导航来自同文件 navigationItems 常量表",
    evidence: ["href: '/admin/sitelist'"],
  },
  {
    file: "src/app/admin/AdminLayoutClient.tsx",
    kind: "href",
    expr: "item.href",
    why: "侧栏一级导航是同文件写死的 /admin/* 常量",
    evidence: ["href: \"/admin\""],
  },
  {
    file: "src/app/admin/AdminLayoutClient.tsx",
    kind: "href",
    expr: "subItem.href",
    why: "侧栏二级导航与一级同源（同一份常量表）",
    evidence: ["subItem.href"],
  },
  {
    // 404 视图已从 app/not-found.tsx 拆到 components/not-found-view.tsx，
    // 入口数据来自 lib/recovery-links.ts 常量表（非外部数据）。
    file: "src/components/not-found-view.tsx",
    kind: "href",
    expr: "link.href",
    why: "404 推荐入口是 recovery-links 常量表",
    evidence: ["RECOVERY_LINKS", "link.href"],
  },
  {
    file: "src/components/not-found-view.tsx",
    kind: "href",
    expr: "home.href",
    why: "404「回首页」是 recovery-links 常量表",
    evidence: ["RECOVERY_LINKS", "home.href"],
  },
  {
    file: "src/components/user-center/center-page-header.tsx",
    kind: "href",
    expr: "back.href",
    why: "返回入口由各用户中心页面写死传入，不是外部数据",
    evidence: ["back.href"],
  },
  {
    file: "src/components/user-center/dashboard/stats-grid.tsx",
    kind: "href",
    expr: "item.href",
    why: "概览卡片的跳转目标是同文件 STAT_LINKS 常量表",
    evidence: ["href: '/me/history'"],
  },
  {
    file: "src/components/user-center/user-center-nav.tsx",
    kind: "href",
    expr: "item.href",
    why: "用户中心固定七个入口，同文件常量表",
    evidence: ["href: '/me/plugins'"],
  },
  {
    file: "src/app/me/plugins/me-plugins-view.tsx",
    kind: "href",
    expr: "href",
    why: "插件入口卡片来自同文件 cards 常量表（全是站内路径）",
    evidence: ["href: '/marketplace/installed'"],
  },
  {
    file: "src/components/mobile-nav.tsx",
    kind: "href",
    expr: "href",
    why: "移动端底栏四项写死在同文件 ITEMS 常量表",
    evidence: ["href: '/favorites'"],
  },
  {
    file: "src/components/user-center/dashboard/entry-groups.tsx",
    kind: "href",
    expr: "href",
    why: "概览分组入口写死在同文件 GROUPS 常量表",
    evidence: ["href: '/me/history'"],
  },
  {
    file: "src/components/user-center/dashboard/quick-actions.tsx",
    kind: "href",
    expr: "href",
    why: "快捷操作写死在同文件 ACTIONS 常量表",
    evidence: ["const ACTIONS = ["],
  },
  // ---- 上一行已经过安全闸，这里只是把值交给 open / location ----
  {
    file: "src/components/search-bar.tsx",
    kind: "window.open",
    expr: "href",
    why: "href 来自 safeHref，且 isSafeHttpUrl 判定通过才走到这里",
    evidence: ["const href = safeHref(itemWithHref.href, '')", "if (href && isSafeHttpUrl(href))"],
  },
  {
    file: "src/components/search-bar.tsx",
    kind: "location",
    expr: "href",
    why: "同上：_self 分支用的是已过闸的 href",
    evidence: ["const href = safeHref(itemWithHref.href, '')", "window.location.assign(href)"],
  },
  {
    file: "src/hooks/use-spotlight-controller.ts",
    kind: "window.open",
    expr: "url",
    why: "openSite 先 safeHref 再 isSafeHttpUrl，脏 URL 直接 return",
    evidence: ["const url = safeHref(site.url, '')", "if (!url || !isSafeHttpUrl(url)) return"],
  },
  {
    file: "src/lib/number-dial.ts",
    kind: "location",
    expr: "url",
    why:
      "数字直达 _self 分支复用函数顶部已过 safeHref 的 url（脏地址在 " +
      "safeHref 一步就落到 '' 并 return false）；同页跳转没有 safeWindowOpen " +
      "那样的新窗口闸可用，safeWindowOpen 只开 _blank，改用它会改变「本页打开」的行为。",
    evidence: ["const url = safeHref(site.href, '')", "window.location.href = url"],
  },
  {
    file: "src/lib/plugins/review-prompt.ts",
    kind: "location",
    expr: "url",
    why:
      "邀评 toast 的「去评价」只跳站内相对路径：pluginReviewUrl 的唯一构造点是 " +
      "`/marketplace/${encodeURIComponent(slug)}?tab=reviews`，slug 已编码，拼不出伪协议与站外地址；" +
      "调用前一句 `const url = safeHref(pluginReviewUrl(slug), '')` 再过一道闸，不安全值落到 '' 直接 return，" +
      "所以 location.assign 拿到的是已过闸的值。",
    evidence: ["const url = safeHref(pluginReviewUrl(slug), '')", "window.location.assign(url)"],
  },
  {
    file: "src/app/auth/signin/page.tsx",
    kind: "location",
    expr: "callbackUrl",
    why:
      "登录成功后软导航 8s 未落地的硬跳转兜底：callbackUrl 不是查询参数原值，变量定义处即经 " +
      "normalizeCallbackUrl（lib/safe-callback）过闸——只接受与当前 origin 同源的 http(s) 地址并收敛为 " +
      "path+search+hash，站外/伪协议一律落到默认 /admin；assign 拿到的是已过闸的站内路径。",
    evidence: ["searchParams?.get('callbackUrl')", "from '@/lib/safe-callback'", "window.location.assign(callbackUrl)"],
  },
  {
    file: "src/components/search/wanted-actions.tsx",
    kind: "href",
    expr: "form.href",
    why:
      "AddSiteDialog 的 href 不是导航出口，是「新建收藏」弹窗里网址输入框的受控值 " +
      "（value={href}）；提交时走 createCustomSite，服务端有 http(s) 白名单校验。渲染期 " +
      "过 safeHref 会打断逐字输入（还没输完的 'h'/'ht' 不是合法 URL，会被清成空串），所以此处不过闸。",
    evidence: ["<AddSiteDialog", "onHrefChange={(v) => setForm((f) => ({ ...f, href: v }))}"],
  },
  {
    file: "src/components/search/search-palette-presentation.tsx",
    kind: "href",
    expr: "createForm.href",
    why:
      "同 wanted-actions：AddSiteDialog 的 href 是「新建收藏」弹窗网址输入框的受控值， " +
      "不是导航出口；提交时走 createCustomSite，服务端有 http(s) 白名单校验。渲染期过 safeHref " +
      "会打断逐字输入，所以此处不过闸。",
    evidence: ["<AddSiteDialog", "onHrefChange={(v) => setCreateForm((f) => ({ ...f, href: v }))}"],
  },
  {
    file: "src/hooks/use-spotlight-controller.ts",
    kind: "location",
    expr: "url",
    why: "同上：_self 分支复用过了安全闸的 url",
    evidence: ["const url = safeHref(site.url, '')", "window.location.href = url"],
  },
  {
    file: "src/hooks/use-search-palette-controller.ts",
    kind: "window.open",
    expr: "url",
    why: "openSite 与超级控制台同一条闸：safeHref + isSafeHttpUrl",
    evidence: ["const url = safeHref(site.url, '')", "if (!url || !isSafeHttpUrl(url)) return"],
  },
  {
    file: "src/hooks/use-search-palette-controller.ts",
    kind: "location",
    expr: "url",
    why: "同上：_self 分支复用过了安全闸的 url",
    evidence: ["const url = safeHref(site.url, '')", "window.location.href = url"],
  },
  {
    file: "src/components/site-peek-dialog.tsx",
    kind: "window.open",
    expr: "targetUrl",
    why: "深链模板先判 isSafeHttpUrl 才打开",
    evidence: ["if (!isSafeHttpUrl(targetUrl)) return"],
  },
  {
    file: "src/components/site-peek-dialog.tsx",
    kind: "window.open",
    expr: "u",
    why: "访问主站先 safeHref(item.href, '') 再 isSafeHttpUrl",
    evidence: ["const u = safeHref(item.href, '')", "if (!u || !isSafeHttpUrl(u)) return"],
  },
  {
    file: "src/components/site-peek-dialog.tsx",
    kind: "window.open",
    expr: "rel.targetUrl",
    why: "关联站点上一行就 return 掉非 http(s)",
    evidence: ["if (!isSafeHttpUrl(rel.targetUrl)) return"],
  },
  {
    file: "src/components/site-peek-dialog.tsx",
    kind: "window.open",
    expr: "alt.url",
    why: "双曲平替同一道闸（字段从 alt.site.url 简化为 alt.url，闸没动）",
    evidence: ["if (!isSafeHttpUrl(alt.url)) return"],
  },
  {
    file: "src/components/site-prompt-templates.tsx",
    kind: "window.open",
    expr: "target",
    why:
      "「复制并打开」先 `const target = safeHref(siteUrl)`，safeHref 把非 http(s) 落成空串；" +
      "`if (target)` 为假就直接不打开，所以 window.open 拿到的一定是过闸值。",
    evidence: ["const target = safeHref(siteUrl)", "if (target) {"],
  },
  // ---- 站内路径：值只由一个构造点生成，生成时就完成编码 ----
  {
    file: "src/components/modular/modules/custom-category-widget.tsx",
    kind: "href",
    expr: "selected.href",
    why:
      "三处渲染点共用同一个 CategoryTab，href 只在 toTab 里由 `lib/seo/category-url` 的 " +
      "categoryHref 产出（`/category/${encodeURIComponent(key)}`）：脏 slug 逃不出这一段路径，" +
      "也不可能是伪协议。这里刻意不再叠一层 safeHref——那只会把「构造点已编码」这件事变模糊。",
    evidence: ["href: categoryHref(c)", "import { categoryHref } from '@/lib/seo/category-url'"],
  },
  // ---- 引用行：过闸后只剩一个本地变量，href 位置拿不到未过闸的值 ----
  {
    file: "src/components/ai/ai-copilot-drawer.tsx",
    kind: "href",
    expr: "href",
    why:
      "引用地址来自中枢的 citations（服务端已按检索候选集校验过出处），渲染前一句 " +
      "`const href = safeHref(citation.url, '')` 再过第二道闸；" +
      "过不了就落到无链接的 <span> 分支，所以 href 这个位置不存在「外部数据直接进 href」。",
    evidence: ["const href = safeHref(citation.url, '')", 'rel="noopener noreferrer"'],
  },
  // ---- 公告条 / 我的站点：href 变量在渲染前一句已过 safeHref 闸 ----
  {
    file: "src/components/announcement-bar.tsx",
    kind: "href",
    expr: "href",
    why:
      "公告链接来自后台站点设置（管理员可控数据），渲染前一句 " +
      "`const href = announcement.linkUrl ? safeHref(announcement.linkUrl, '') : ''` 已过闸；" +
      "过不了就 href 为空串、链接不渲染，所以 href 位置不存在未过闸的外部数据。",
    evidence: ["const href = announcement.linkUrl ? safeHref(announcement.linkUrl, '') : ''"],
  },
  {
    file: "src/components/user-center/custom-sites-view.tsx",
    kind: "href",
    expr: "href",
    why:
      "用户自定义站点链接渲染前一句 `const href = safeHref(site.url, '')` 已过闸" +
      "（服务端写入时另有 http(s) 白名单校验），href 为空时不渲染链接。",
    evidence: ["const href = safeHref(site.url, '')"],
  },
  // ---- 我的收藏（P1 #8）：两处收藏行在渲染前一句已过 safeHref 闸 ----
  {
    file: "src/components/search/search-palette-presentation.tsx",
    kind: "href",
    expr: "href",
    why:
      "空面板「我的收藏」行的 href 是 `const href = safeHref(fav.href, '')` 的输出；" +
      "不安全地址落到 ''，`if (!href) return null` 让整行不渲染，所以 href 位置不存在未过闸的外部数据。",
    evidence: [
      "const href = safeHref(fav.href, '')",
      "我的收藏（P1 #8）：空查询时展示最近 8 条收藏，打字可在结果面板里筛选",
    ],
  },
  {
    file: "src/components/search/search-palette-presentation.tsx",
    kind: "href",
    expr: "href",
    why:
      "结果面板「我的收藏」行的 href 同样是 `const href = safeHref(fav.href, '')` 的输出；" +
      "不安全地址落到 ''，`if (!href) return null` 让整行不渲染（且 matchPaletteFavorites 已在源头过滤），" +
      "所以 href 位置不存在未过闸的外部数据。",
    evidence: [
      "const href = safeHref(fav.href, '')",
      "我的收藏（P1 #8）：只出现用户自己的收藏，命中查询词的排在站点之前；已在站点结果里的不重复出现",
    ],
  },
  {
    file: "src/app/pub/[slug]/page.tsx",
    kind: "href",
    expr: "href",
    why:
      "公开导航页的站点行 href 是 `const href = safeHref(item.url)` 的输出；不安全地址落到 '#' 不导航，" +
      "且条目已在中枢读端按 active 过滤（broken/停用/已删不进公开页），所以 href 位置不存在未过闸的外部数据。",
    evidence: ["const href = safeHref(item.url)"],
  },
  // ---- 本地写死的站内路径常量（功能图鉴与影院横幅，取值全是站内路径）----
  {
    file: "src/components/home-drama-cinema.tsx",
    kind: "href",
    expr: "link.href",
    why: "横幅链接来自同文件 BANNER_LINKS 常量表，href 取值全是写死的 /category/* 站内路径，不是外部数据（同文件的 s.href 是接口返回的目录数据，不在此列，须过 safeHref）",
    evidence: ["const link = BANNER_LINKS[b.key]", "href: '/category/ai-tools'"],
  },
  // ---- 第 2 批（P2-2 / P2-4）：市场分类与更新提醒入口，href/link 变量在渲染前已过 safeHref 闸 ----
  {
    file: "src/app/category/[slug]/category-board.tsx",
    kind: "href",
    expr: "href",
    why:
      "相关插件入口的 href 只由 marketplace-categories.ts 的 marketplaceSearchHref / " +
      "marketplaceKindHref 构造（`/marketplace` + URLSearchParams 编码后的 q/kind 参数），" +
      "拼不出伪协议与站外地址；渲染前一句 `const href = safeHref(relatedPlugin?.href ?? '', '')` " +
      "再过一道闸，不安全值落到 '' 时整个相关插件区不渲染，所以 href 位置不存在未过闸的外部数据。",
    evidence: ["const href = safeHref(relatedPlugin?.href ?? '', '')"],
  },
  {
    file: "src/app/marketplace/categories/page.tsx",
    kind: "href",
    expr: "href",
    why:
      "kind 卡片的两处链接共用同一个 href：group.href 只由 marketplaceKindHref 构造 " +
      "（`/marketplace?kind=<kind 联合类型>`，无外部输入）；渲染前一句 " +
      "`const href = safeHref(group.href, '')` 已过闸，过不了（''）时整张卡不渲染，" +
      "所以 href 位置不存在未过闸的外部数据。",
    evidence: ["const href = safeHref(group.href, '')"],
  },
  {
    file: "src/app/marketplace/categories/page.tsx",
    kind: "href",
    expr: "link",
    why:
      "主题/标签入口的 topic.href 只由 marketplaceSearchHref 构造（`/marketplace?q=<写死词>`，" +
      "q 经 URLSearchParams 编码）；渲染前一句 `const link = safeHref(topic.href, '')` 已过闸，" +
      "过不了（''）时该标签不渲染，所以 link 位置不存在未过闸的外部数据。",
    evidence: ["const link = safeHref(topic.href, '')"],
  },
  {
    file: "src/app/me/notifications/page.tsx",
    kind: "href",
    expr: "link",
    why:
      "更新提醒的 link 在类型上就是字面量 '/marketplace/installed' " +
      "（plugin-updates.ts 的 buildPluginUpdateReminder 写死）；渲染前一句 " +
      "`const link = safeHref(updateReminder?.link ?? '', '')` 再过一道闸，不安全值落到 '' " +
      "时提醒横幅不渲染，所以 link 位置不存在未过闸的外部数据。",
    evidence: ["const link = safeHref(updateReminder?.link ?? '', '')"],
  },
  // ---- Batch 1（03 活链打通 A 段）：卡片健康徽标 —— 徽标 prop 与「看存档」锚点 ----
  {
    file: "src/components/navigation-card.tsx",
    kind: "href",
    expr: "buildDeadLinkWaybackUrl(href)",
    why:
      "「看存档」锚点的值只由 buildDeadLinkWaybackUrl 构造：它经 normalizeTargetUrl " +
      "校验后拼成 `https://web.archive.org/web/<时间戳|*>/<目标 URL>`，非法输入返回 ''；" +
      "输出恒以固定 https://web.archive.org/web/ 前缀开头，不可能拼出 javascript: 等伪协议，" +
      "所以这个 href 位置不存在未过闸的外部数据。",
    evidence: ["href={buildDeadLinkWaybackUrl(href)}", 'title="查看最近存档快照"'],
  },
  {
    file: "src/components/navigation-card.tsx",
    kind: "href",
    expr: "item.href",
    why:
      "这三处不是 <a href>，是传给同文件 CardHealthBadge 组件的 prop：徽标本体是 " +
      "pointer-events-none 的内容层，href 只在组件内 feed 给 buildDeadLinkWaybackUrl " +
      "（见上一条）拼「看存档」链接，不直接进任何导航出口；卡片真正的站外跳转在同文件 " +
      "三处 href={safeHref(item.href)}，已过闸。",
    evidence: [
      "<CardHealthBadge href={item.href} health={item.health} state={healthState} />",
      "href={buildDeadLinkWaybackUrl(href)}",
    ],
  },
  // ---- 本地写死的站内路径常量（简报空态 / 相似枢纽 / 全局顶栏，取值全是站内路径）----
  {
    file: "src/app/brief/brief-empty-state.tsx",
    kind: "href",
    expr: "hub.href",
    why: "简报全空态的枢纽出口来自同文件 HUB_LINKS 常量表（as const，href 取值全是写死的 /scenes、/similar、/sites、/hot 站内路径），不是外部数据",
    evidence: ["const HUB_LINKS = [", "{ href: '/scenes', label: '逛场景包' }"],
  },
  {
    file: "src/app/similar/page.tsx",
    kind: "href",
    expr: "link.href",
    why: "相似枢纽页的 SSR 内链来自同文件 HUB_LINKS 常量表（as const，href 取值全是写死的 /scenes、/category、/sites、/graph、/hot 站内路径），不是外部数据",
    evidence: ["const HUB_LINKS = [", "{ href: '/scenes', label: '按场景找能办完一件事的网站流程' }"],
  },
  {
    file: "src/components/global-top-bar.tsx",
    kind: "href",
    expr: "link.href",
    why: "全局顶栏主导航来自同文件 NAV_LINKS 常量表（as const，href 取值全是写死的 /category、/collections、/scenes、/hot、/marketplace 站内路径），不是外部数据",
    evidence: ["const NAV_LINKS = [", "{ href: '/category', label: '分类' }"],
  },
  {
    file: "src/app/en/page.tsx",
    kind: "href",
    expr: "s.href",
    why: "英文入口页的分区内链来自同文件 SECTIONS 常量表（ReadonlyArray，href 取值全是写死的 /category、/scenes、/similar 等站内路径），不是外部数据（与 brief/similar/global-top-bar 常量表同口径）",
    evidence: ["const SECTIONS", "{ href: '/category', label: 'Categories'"],
  },
  {
    file: "src/app/changelog/page.tsx",
    kind: "href",
    expr: "href",
    why:
      "版本里程碑卡片的 href 只由 lib/changelog.ts 的 changelogFilterHref 构造：输出恒以写死的 /changelog 为前缀，" +
      "month/version/q 参数经 encodeURIComponent 编码，lang/group 为联合类型枚举，拼不出伪协议与站外地址，所以这个 href 位置不存在未过闸的外部数据。",
    evidence: ["const href = isSelected", "changelogFilterHref({ lang, version: rel.version, group: selectedGroup, q: query })"],
  },
];

describe("渲染期 URL 卫生：外部可控地址一律过安全闸", () => {
  const hits = collectHits();

  it("全部裸 URL 出口都在例外清单里（新代码想裸着写会在这里红）", () => {
    const offenders = hits
      .filter(
        (hit) =>
          !SANCTIONED.some(
            (entry) => entry.file === hit.file && entry.kind === hit.kind && entry.expr === hit.expr,
          ),
      )
      .map((hit) => `${hit.file}:${hit.line} ${hit.kind}={${hit.expr}}`);
    expect(offenders, "这些出口把外部数据直接交给 href / window.open / location：\n" + offenders.join("\n")).toEqual([]);
  });

  it("例外清单没有过期条目（每条都还对应一处真实命中）", () => {
    const stale = SANCTIONED.filter(
      (entry) => !hits.some((hit) => hit.file === entry.file && hit.kind === entry.kind && hit.expr === entry.expr),
    ).map((entry) => `${entry.file} ${entry.kind}={${entry.expr}}`);
    expect(stale, `这些例外已经不再对应任何裸出口，应当删掉：\n${stale.join("\n")}`).toEqual([]);
  });

  it("例外清单给出的理由仍然在代码里", () => {
    const missing: string[] = [];
    for (const entry of SANCTIONED) {
      const text = readFileSync(join(ROOT, entry.file), "utf8");
      for (const evidence of entry.evidence) {
        if (!text.includes(evidence)) missing.push(`${entry.file} 缺少证据：${evidence}`);
      }
    }
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("扫描机本身没有瞎掉：确实抓到了 href / window.open / location 三类出口", () => {
    // 这条不是形式主义：正则一旦写错，前三条会「全绿」但一台空转的机器什么都拦不住
    const kinds = new Set(hits.map((hit) => hit.kind));
    expect(kinds.has("href")).toBe(true);
    expect(kinds.has("window.open")).toBe(true);
    expect(kinds.has("location")).toBe(true);
    expect(hits.length).toBeGreaterThanOrEqual(SANCTIONED.length - 1);
  });
});

describe("这一批补齐的出口：确实换成了公共安全闸", () => {
  const cases: Array<[string, string]> = [
    ["src/app/hot/hot-view.tsx", "href={safeHref(site.url)}"],
    ["src/app/collections/[slug]/collection-detail-view.tsx", "href={safeHref(site.url)}"],
    ["src/components/tag-results-board.tsx", "overlayHref={safeHref(site.url)}"],
    ["src/app/admin/sitelist/page.tsx", "href={safeHref(site.url)}"],
    ["src/app/admin/resources/page.tsx", "href={safeHref(resource.items[0].url)}"],
    ["src/app/favorites/page.tsx", "href={safeHref(f.href)}"],
    ["src/components/modular/modules/rss-feed-widget.tsx", "href={safeHref(item.link)}"],
    ["src/components/modular/modules/iframe-widget.tsx", "safeSrc(config?.url)"],
    ["src/components/ai/ai-copilot-drawer.tsx", "const safe = safeHref(url, '')"],
    ["src/components/video-card.tsx", "safeWindowOpen(item.href)"],
    ["src/components/ecosystem-graph.tsx", "safeWindowOpen(selectedNode.url)"],
    ["src/components/graph/knowledge-star-map-modal.tsx", "safeWindowOpen(selectedNode.url)"],
    ["src/components/search-bar.tsx", "safeWindowOpen(matchedShortcut.directUrl)"],
    ["src/components/search/omnibar-extensions.tsx", "safeWindowOpen(res.saveUrl)"],
    ["src/app/marketplace/installed/page.tsx", "safeWindowOpen(eng.searchUrl.replace('{q}', ''))"],
    ["src/components/site-peek-dialog.tsx", "if (snap) safeWindowOpen(snap)"],
    // 该页的外链出口是锚点（要支持中键新标签/右键复制地址），所以合格写法是
    // `href={safeHref(item.href, '#')}`，不是 safeWindowOpen —— 两者都是同一个安全闸，
    // 区别只在「谁触发导航」。这里守的是「过了闸」，别锁死具体函数名。
    ["src/app/admin/videos/[id]/items/page.tsx", "safeHref(item.href"],
  ];

  it.each(cases)("%s 用上了 %s", (file, needle) => {
    expect(readFileSync(join(ROOT, file), "utf8"), file).toContain(needle);
  });

  it("短链跳转以解析结果为准，不再只看字面前缀", () => {
    const route = readFileSync(join(ROOT, "src/app/s/[code]/route.ts"), "utf8");
    expect(route).toContain("isInternalShortLinkTarget(target)");
    const lib = readFileSync(join(ROOT, "src/lib/shortlink-target.ts"), "utf8");
    expect(lib).toContain("resolved.pathname.startsWith('/marketplace/')");
  });
});
