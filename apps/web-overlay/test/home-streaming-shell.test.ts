/**
 * 首页流式先行字节守卫（2026-12-24，108 线规格 / 102 线零字节定性）。
 *
 * 旧形态的病：HomePage 是 async 且五路 Promise.all 全部结算才返回 JSX，
 * 根布局 children 不在任何 Suspense 内——TTFB = 排队 + 取数 + 全量渲染
 * 全部完成之时，任一环堵住客户端就是零字节（连响应头都不先发）。
 *
 * 新形态契约（本文件逐条锁定，旧代码上必须先红，R7）：
 * 1. HomePage 是同步壳：立即返回 JSX，数据区收进页内 <Suspense>，
 *    fallback 是 RouteSkeleton 的 home 同构骨架（先行字节 + 骨架可见）；
 * 2. 禁止根 app/loading.tsx：祖先段 loading 会覆盖全部子段，给
 *    site/[id]、collections 等软 404 锁路由先刷 200 骨架、
 *    notFound 改不了状态码（route-skeleton.tsx 文件头回归锁）；
 * 3. getHomeSeo 只喂 JSON-LD、零客户端耦合，拆成独立 HomeJsonLd
 *    async 组件自带 Suspense fallback={null}，移出数据区关键路径；
 *    两份 JSON-LD 与 generateMetadata 的 SEO 口径一字不丢（G2 回归锁）；
 * 4. home 骨架与真实首页同构（侧栏宽 / 搜索框 h-10 / 胶囊行 /
 *    卡 min-h-[68px]），防骨架→内容替换跳版；骨架仍是 RouteSkeleton
 *    唯一体系内的新形态，不许手写第二套（route-state-coverage 门禁）；
 * 5. /vm/[mode] 重导出同一 HomePage，其 loading 骨架同步 home 形态，
 *    两处同形防双闪。
 *
 * 行为级验收（慢数据桩下首 chunk 先行、CLS、bot metadata 口径）属
 * 隔离栈实测（108 规格 G1(b)/G3/G4），不在本结构守卫内冒充。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行，读 overlay 事实源。 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

function overlayExists(rel: string): boolean {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  return candidates.some((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
}

const page = overlayFile("src/app/page.tsx");
const skeleton = overlayFile("src/components/route-skeleton.tsx");
const vmLoading = overlayFile("src/app/vm/loading.tsx");

/** 截取某个顶层函数体（从签名到下一个顶层 export/function 为止的近似段）。 */
function section(src: string, startMarker: string): string {
  const start = src.indexOf(startMarker);
  expect(start, `找不到段落起点 ${startMarker}`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(start + startMarker.length);
  const next = rest.search(/\n(?:export |async function |function )/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("G1(a) 首页同步壳 + 页内 Suspense 先行骨架", () => {
  it("HomePage 不再 async：同步返回壳，取数不堵首字节", () => {
    expect(page).toMatch(/export default function HomePage\(/);
    expect(page).not.toMatch(/export default async function HomePage\(/);
  });

  it("数据区包在 Suspense 内，fallback 是 RouteSkeleton home 形态", () => {
    expect(page).toContain('<Suspense fallback={<RouteSkeleton variant="home" />}>');
    expect(page).toMatch(/import \{[^}]*\bSuspense\b[^}]*\} from "react";/);
    expect(page).toContain('from "@/components/route-skeleton"');
  });

  it("Promise.all 四路在 HomeDataSection 内，getHomeSeo 已移出关键路径", () => {
    const dataSection = section(page, "async function HomeDataSection");
    expect(dataSection).toContain("Promise.all([");
    for (const call of ["getData()", "loadDirectoryLinks()", "getFirstDramaPoster()", "loadFeaturedPlugins()"]) {
      expect(dataSection, `HomeDataSection 应并行 ${call}`).toContain(call);
    }
    expect(dataSection).not.toContain("getHomeSeo()");
    expect(dataSection).toContain("<NavigationContent");
  });

  it("同步壳本身不 await 任何取数（壳先行刷出的前提）", () => {
    const shell = section(page, "export default function HomePage");
    expect(shell).not.toContain("await ");
    expect(shell).toContain("<HomeDataSection");
    expect(shell).toContain("<HomeJsonLd");
  });

  it("禁止根 app/loading.tsx（软 404 锁：祖先段骨架先刷 200）", () => {
    expect(overlayExists("src/app/loading.tsx")).toBe(false);
  });
});

describe("G2 SEO 内容不丢：JSON-LD 独立边界 + metadata 口径保留", () => {
  it("HomeJsonLd 自带 Suspense fallback={null}，内含两份 JSON-LD", () => {
    expect(page).toContain("<Suspense fallback={null}>");
    const jsonLd = section(page, "async function HomeJsonLd");
    expect(jsonLd).toContain("getHomeSeo()");
    expect(jsonLd).toContain("webSiteLd(");
    expect(jsonLd).toContain("organizationLd(");
    expect(jsonLd).toContain("configuredSiteOrigin()");
  });

  it("HomeJsonLd 错误隔离：getHomeSeo 抛错降级 null，不冒泡根 error 整页替换", () => {
    // Suspense fallback={null} 只承接等待、不承接错误（337 复核次要项）：
    // getHomeSeo 必须在 try 内，catch 必须 return null（不输出 JSON-LD、
    // 不编造兜底结构化数据），首页数据区与骨架不受 SEO 读取失败拖累。
    const jsonLd = section(page, "async function HomeJsonLd");
    expect(jsonLd).toMatch(/try \{[\s\S]*?await getHomeSeo\(\);[\s\S]*?\} catch \(error\) \{[\s\S]*?return null;/);
    // 正常时两份 JSON-LD 构造逐字不变（参数口径锁，防隔离改动顺手改 SEO 内容）。
    expect(jsonLd).toContain("data={webSiteLd(");
    expect(jsonLd).toContain("`${origin.replace(/\\/+$/, \"\")}/search?q={search_term_string}`");
    expect(jsonLd).toContain("data={organizationLd(origin, seo.brand, '/icons/icon-512.png', seo.description)}");
  });

  it("generateMetadata 错误隔离：getHomeSeo 抛错降级安全默认，不冒泡整页", () => {
    // 348 残余：generateMetadata 与 HomeJsonLd 共用同一份 cache 的
    // getHomeSeo，只隔离 JSON-LD 时 metadata 路径抛错仍冒泡整页。
    // 降级口径与 HomeJsonLd 同源：console.error 留痕后返回安全默认——
    // 只保留不依赖 SEO 取数的 canonical/hreflang/icons/verification，
    // title/description/分享卡/keywords 省略、继承根布局默认，不编造
    // SEO 文案；正常时下方 metadata 构造逐字不变（参数口径锁）。
    const meta = section(page, "export async function generateMetadata");
    expect(meta).toMatch(
      /try \{[\s\S]*?await getHomeSeo\(\);[\s\S]*?\} catch \(error\) \{[\s\S]*?console\.error\("\[home\] metadata SEO 读取失败/,
    );
    const fbStart = meta.indexOf("if (!seo) {");
    expect(fbStart, "找不到 metadata 降级分支").toBeGreaterThanOrEqual(0);
    // 508 订正截取终点：降级分支后插入了 share 预计算，以正常 return
    // 为终点会把 share 的 title/description 误算进降级分支；改以
    // if (!seo) 块结尾为界，断言意图不变。
    const fbEnd = meta.indexOf("\n  }\n", fbStart);
    expect(fbEnd, "找不到正常 metadata return").toBeGreaterThan(fbStart);
    const fallback = meta.slice(fbStart, fbEnd);
    expect(fallback).toContain("canonical: '/'");
    expect(fallback).toContain("'zh-CN': '/', en: '/en', 'x-default': '/'");
    expect(fallback).toContain("icon: siteData.appearance.favicon");
    expect(fallback).toContain("...(verification ? { verification } : {})");
    // 降级分支不编造 SEO 内容：无 title/description/keywords/分享卡/seo 引用。
    expect(fallback).not.toMatch(/\btitle:|\bdescription:|\bkeywords:|pageShareMetadata|seo\./);
    // 正常时 metadata 构造口径锁（防隔离改动顺手改 SEO 内容）。
    expect(meta).toContain("title: { absolute: seo.title }");
    expect(meta).toContain("description: seo.description,");
    expect(meta).toContain("url: '/',\n      title: seo.title,\n      description: seo.description,");
    expect(meta).toContain(
      "keywords: sanitizeBrandText(homeMetaKeywords(siteData.basic.keywords, seo.brand))",
    );
  });

  it("generateMetadata 残余隔离①：首行 getData 抛错降级安全默认，不冒泡整页", () => {
    // 494 残余：366 只隔离 getHomeSeo，但 generateMetadata 首行裸 await
    // getData() 在其 try 之外，且 getHomeSeo 降级分支的 icons 依赖
    // getData 的 siteData——getData 源失败时 366 降级根本走不到。
    // 口径：getData 必须在 try 内；catch console.error 留痕后只返回
    // canonical/hreflang/verification，icons/title/description/分享卡/
    // keywords 省略、继承根布局默认，不编造 SEO 文案、不引用 siteData。
    const meta = section(page, "export async function generateMetadata");
    expect(meta).toMatch(
      /try \{[\s\S]*?await getData\(\)[\s\S]*?\} catch \(error\) \{[\s\S]*?console\.error\("\[home\] metadata 站点数据读取失败/,
    );
    // getData 隔离必须排在 getHomeSeo 隔离之前（首行源先兜住）。
    expect(meta.indexOf("await getData()")).toBeLessThan(meta.indexOf("await getHomeSeo()"));
    const fbStart = meta.indexOf('console.error("[home] metadata 站点数据读取失败');
    expect(fbStart, "找不到 getData 降级分支").toBeGreaterThanOrEqual(0);
    const fbEnd = meta.indexOf("\n  }\n", fbStart);
    expect(fbEnd, "找不到 getData 降级分支结尾").toBeGreaterThan(fbStart);
    const fallback = meta.slice(fbStart, fbEnd);
    expect(fallback).toContain("canonical: '/'");
    expect(fallback).toContain("'zh-CN': '/', en: '/en', 'x-default': '/'");
    expect(fallback).toContain("...(verification ? { verification } : {})");
    expect(fallback).not.toMatch(
      /\btitle:|\bdescription:|\bkeywords:|\bicons:|pageShareMetadata|seo\.|siteData/,
    );
  });

  it("generateMetadata 残余隔离②：pageShareMetadata 抛错只省略分享卡", () => {
    // 494 残余：正常路径裸 await pageShareMetadata(...) 无 catch，
    // 分享卡是纯增强信息，失败应只省略 openGraph/twitter（继承根布局
    // 默认分享卡），title/description/alternates/keywords/icons/
    // verification 照常输出；不改 lib/seo/metadata.ts 全站工厂。
    const meta = section(page, "export async function generateMetadata");
    expect(meta).toMatch(
      /try \{[\s\S]*?share = await pageShareMetadata\(\{[\s\S]*?\}\);[\s\S]*?\} catch \(error\) \{[\s\S]*?console\.error\("\[home\] metadata 分享卡读取失败[\s\S]*?share = \{\};/,
    );
    // 裸内联 await 已消除，正常 return 只展开已隔离的 share。
    expect(meta).not.toContain("...(await pageShareMetadata(");
    expect(meta).toContain("...share,");
    // 分享卡失败时其余正常字段保留（构造口径锁）。
    expect(meta).toContain("title: { absolute: seo.title }");
    expect(meta).toContain("description: seo.description,");
    expect(meta).toContain("canonical: '/'");
    expect(meta).toContain(
      "keywords: sanitizeBrandText(homeMetaKeywords(siteData.basic.keywords, seo.brand))",
    );
    expect(meta).toContain("icon: siteData.appearance.favicon");
    expect(meta).toContain("...(verification ? { verification } : {})");
  });

  it("generateMetadata 仍在：canonical / 与 zh-CN/en/x-default hreflang 不丢", () => {
    expect(page).toContain("export async function generateMetadata()");
    expect(page).toContain("canonical: '/'");
    expect(page).toContain("'zh-CN': '/'");
    expect(page).toContain("en: '/en'");
    expect(page).toContain("'x-default': '/'");
  });

  it("目录带内链仍随数据区下发（directoryLinks 进 NavigationContent）", () => {
    const dataSection = section(page, "async function HomeDataSection");
    expect(dataSection).toContain("directoryLinks={directoryLinks}");
  });
});

describe("home 骨架形态：RouteSkeleton 唯一体系内、与真实首页同构", () => {
  it("variant 联合类型含 home，且有 home 分支渲染", () => {
    expect(skeleton).toMatch(/type RouteSkeletonVariant = [^;]*"home"/);
    expect(skeleton).toContain('variant === "home"');
  });

  it("骨架带 aria-busy 与 sr-only 加载文案（不冒充可交互）", () => {
    expect(skeleton).toContain('aria-busy="true"');
    expect(skeleton).toContain("正在加载内容");
  });

  it("同构尺寸：侧栏 w-64 桌面列 / 搜索占位 h-10 / 胶囊 min-h-9 / 卡 min-h-[68px]", () => {
    const home = section(skeleton, 'variant === "home"');
    expect(home).toContain("hidden md:block");
    expect(home).toContain("w-64");
    expect(home).toContain("h-10");
    expect(home).toContain("min-h-9");
    expect(home).toContain("pointer-coarse:min-h-11");
    expect(home).toContain("min-h-[68px]");
    expect(home).toContain("min-h-screen");
  });

  it("/vm loading 同步 home 形态（与首页骨架同形防双闪）", () => {
    expect(vmLoading).toContain('<RouteSkeleton variant="home" />');
    expect(vmLoading).not.toContain('variant="detail"');
  });
});

describe("route-state 豁免口径订正：页内 Suspense 取代旧 ISR 理由", () => {
  it('"" 豁免理由写明页内 Suspense home 骨架，不再声称 ISR 首字节即到', () => {
    const coverage = overlayFile("test/route-state-coverage.test.ts");
    // 只取首页豁免条目本身（其后是 auth/* 等其它豁免，含同款旧文案，
    // 整段截取会把别人的理由算到首页头上）。
    const homeExempt = section(coverage, '"": {').slice(0, 600);
    expect(homeExempt).toContain("页内 Suspense");
    expect(homeExempt).toContain("home");
    // 旧理由后半已被 102 线证伪（nonce 档现渲、无整页 HTML 缓存）：
    // 断言按新行为改写并在此注释原因，不删除豁免本身——根 loading 仍
    // 不存在，loadingVia("") 仍为 null，删豁免会让覆盖门禁误红。
    expect(homeExempt).not.toContain("缓存命中后首字节即到");
  });
});
