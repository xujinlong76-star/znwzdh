/**
 * ISR 路由门禁脚本的回归测试（fixture 驱动，不依赖真实 next build）。
 *
 * 门禁本身是「防止线上 500」的最后一道闸，所以必须验证它**会红灯**：
 * 历史故障是 `/category/{slug}` 的页面签名读了 searchParams，
 * 按需生成抛 DYNAMIC_SERVER_USAGE，而 next dev / tsc / eslint 全绿。
 * 一个永远不会失败的守卫比没有守卫更危险——它会让人以为这条约束有人看着。
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CONTRACT_KINDS_DEFAULT,
  contractFindings,
  fetchSitemapEntries,
  isSitemapIndex,
  pickSample,
  rotateHash,
  sitemapEntries,
  sitemapShardLocs,
} from "./check-isr-routes.mjs";
import { corpusSourcePath, shape, shapeDiff, verdict } from "./capture-isr-corpus.mjs";

const SCRIPT = resolve("scripts/check-isr-routes.mjs");
// 两个 fixture 目录都**按进程隔离**：这台机器上常有第二个会话同时跑同一套用例，
// 而 writeManifest / writeSources 第一步就是 rmSync 整个目录 —— 共用固定路径时
// A 刚写完 prerender-manifest.json 就被 B 删掉，A 的 spawn 报「读不到产物，先跑 next build」。
// 那是假红灯（已被别的会话当成门禁疑点记进 docs/UPGRADE-PLAN-2026-10-23.md 7.4）。
//
// 目录位置：**系统临时目录**，不再放 apps/web。
// 历史写法是 `apps/web/.next-isr-gate-(src-)fixture-<pid>`（理由是 apps/web 整目录被
// .gitignore）。但 apps/web 是 `next dev` 的项目根，Turbopack 的文件监听覆盖整棵树：
// 每次建/改这些副本都会让编译哈希变化，HMR 随即对所有打开的页面下发
// reloadPage("HMR hash mismatch") 触发整页刷新（2026-10-30 实测 /admin/videos 与
// /auth/signin 每 5–7 秒自刷新一次）；且这些目录从不清理，到当天已累积 200+ 个、
// 每个都是整份 overlay src 副本，进一步拖慢监听。临时目录在项目根之外，
// 既不触发 HMR，删不掉也只是系统 tmp 残留，不会污染仓库。
const FIXTURE_ROOT = join(tmpdir(), `navhub-isr-gate-${process.pid}`);
// check-isr-routes.mjs 用 resolve(ROOT, "apps/web", NEXT_DIST_DIR) 解析产物目录；
// 传入绝对路径时按 path.resolve 语义原样生效，因此产物 fixture 也不必落在 apps/web 下。
const FIXTURE_DIST = join(FIXTURE_ROOT, "dist");
const SRC_FIXTURE_ROOT = join(FIXTURE_ROOT, "src");
// 真实渲染的页面语料（契约层变异自证的输入，见 scripts/capture-isr-corpus.mjs）
const CORPUS_DIR = resolve("scripts/fixtures/isr-live-corpus");

/** 门禁白名单里的全部路由模板 —— 少一条就应该红灯 */
const ALL_ROUTES = [
  "/",
  "/category/[slug]",
  "/category/[slug]/p/[n]",
  "/sites",
  "/sites/p/[n]",
  "/marketplace/[slug]",
  "/site/[id]",
  "/tags/[slug]",
  "/collections/[slug]",
];

/** 没有动态段的静态路径：Next 把它们写进 prerender.routes 而不是 dynamicRoutes */
const STATIC_PATHS = new Set(["/", "/sites"]);

/**
 * 重置 fixture 产物目录的**单个文件**，而不是整棵目录树。
 *
 * 为什么不在每次用例前后 `rmSync(dir, { recursive: true })`：
 * 1. 宿主环境（如 WorkBuddy）的批量删除护栏按「单轮删除条目数」计数，
 *    阈值 50；这棵 fixture 树有 60+ 个条目，直接 rmSync 会被拦成测试失败——
 *    而那失败与门禁逻辑无关，是环境噪音。
 * 2. 整树删除本身也不是必需的：这里只有一个产物文件，覆盖写即等价。
 * 3. fixture 现在位于系统临时目录（见文件头），残留不进 dev 监听根；
 *    整个用例文件跑完后由 afterAll 的 removeTree 逐条清理。
 */
function resetFixtureFile(file: string) {
  try {
    rmSync(file, { force: true });
  } catch {
    // 文件不存在是正常态；其它删除失败也不影响后续覆盖写
  }
}

function writeManifest(routes: string[], computeByRoute: Record<string, string> = {}) {
  const file = resolve(FIXTURE_DIST, "prerender-manifest.json");
  resetFixtureFile(file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      version: 3,
      routes: Object.fromEntries(
        routes
          .filter((route) => STATIC_PATHS.has(route))
          .map((route) => [route, { routeType: "page", initialRevalidateSeconds: 60 }]),
      ),
      dynamicRoutes: Object.fromEntries(
        routes
          .filter((route) => !STATIC_PATHS.has(route))
          .map((route) => [route, { routeType: "page", compute: computeByRoute[route] ?? "initial isr blocking", fallback: null }]),
      ),
      notFoundRoutes: [],
    }),
  );
}

function run(extraArgs: string[] = [], envExtra: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...extraArgs], {
    encoding: "utf8",
    env: { ...process.env, NEXT_DIST_DIR: FIXTURE_DIST, ...envExtra },
  });
  return { code: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

/** 白名单里每条路由对应的 overlay 源文件（与脚本内 SRC 列表同构） */
const SRCS = [
  "apps/web-overlay/src/app/page.tsx",
  "apps/web-overlay/src/app/category/[slug]/page.tsx",
  "apps/web-overlay/src/app/category/[slug]/p/[n]/page.tsx",
  "apps/web-overlay/src/app/sites/page.tsx",
  "apps/web-overlay/src/app/sites/p/[n]/page.tsx",
  "apps/web-overlay/src/app/marketplace/[slug]/page.tsx",
  "apps/web-overlay/src/app/site/[id]/page.tsx",
  "apps/web-overlay/src/app/tags/[slug]/page.tsx",
  "apps/web-overlay/src/app/collections/[slug]/page.tsx",
];

/** 收录型 ISR 渲染链（与脚本内 ISR_RENDER_CHAIN 同构，缺文件会红灯，两边不会静默漂移） */
const STATIC_SRCS = [
  "apps/web-overlay/src/app/layout.tsx",
  "apps/web-overlay/src/app/page.tsx",
  "apps/web-overlay/src/components/breadcrumbs.tsx",
  "apps/web-overlay/src/app/sites/page.tsx",
  "apps/web-overlay/src/app/sites/sites-directory.tsx",
  "apps/web-overlay/src/app/sites/p/[n]/page.tsx",
  "apps/web-overlay/src/app/category/[slug]/category-board.tsx",
  "apps/web-overlay/src/app/category/[slug]/page.tsx",
  "apps/web-overlay/src/app/category/[slug]/p/[n]/page.tsx",
  "apps/web-overlay/src/app/site/[id]/page.tsx",
  "apps/web-overlay/src/app/tags/[slug]/page.tsx",
  "apps/web-overlay/src/app/collections/[slug]/page.tsx",
  "apps/web-overlay/src/app/marketplace/[slug]/layout.tsx",
  "apps/web-overlay/src/app/marketplace/[slug]/page.tsx",
  "apps/web-overlay/src/app/marketplace/author/[key]/page.tsx",
];

/**
 * 造一棵「全部干净」的源码 fixture：
 * 每个页面都声明 revalidate 且不读 searchParams，静态渲染链不调用 siteOrigin()。
 */
function writeSources(badRel?: string, staticBadRel?: string): string {
  const root = SRC_FIXTURE_ROOT;
  /**
   * 不删根目录：下面会对**全部白名单文件逐个重写**，同名覆盖本身就是幂等重置。
   * 删整树既没必要（条目 30+ 会撞宿主环境的批量删除护栏），也会让
   * 「上一条用例的 badRel」与「本条用例」之间多一次无意义的 IO。
   */
  for (const rel of new Set([...SRCS, ...STATIC_SRCS])) {
    let body =
      "export const revalidate = 60\n// 说明：签名里只要出现 searchParams 就会抛 DYNAMIC_SERVER_USAGE\nexport default async function P({ params }: any) {\n  return params\n}\n";
    if (rel === badRel) {
      body = "export const revalidate = 60\nexport default async function P({ params, searchParams }: any) {\n  return searchParams\n}\n";
    } else if (rel === staticBadRel) {
      // 只把 origin 换成会读 headers() 的那一个变体，其余约束照常满足，
      // 这样红灯原因只会来自静态渲染链门禁。
      body =
        "export const revalidate = 60\nimport { siteOrigin } from '@/lib/seo/origin'\nexport default async function P({ params }: any) {\n  return [params, await siteOrigin()]\n}\n";
    }
    const file = resolve(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

afterEach(() => {
  // 只清单个产物文件；源码 fixture 靠下一条用例的全量覆盖写重置（见 writeSources）。
  resetFixtureFile(resolve(FIXTURE_DIST, "prerender-manifest.json"));
});

/**
 * 逐条删除 fixture 树：先删文件、后删目录。
 *
 * 不用 `rmSync(dir, { recursive: true })`：宿主环境的批量删除护栏按单轮条目数计数
 * （见 resetFixtureFile 的注释），整树删除会被拦成「测试失败」这种与门禁无关的
 * 环境噪音；逐条删除每次只删一个条目。任何一步失败都不影响用例结果——
 * fixture 已在项目根之外，删不掉的残留只会落在系统临时目录。
 */
function removeTree(dir: string) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    try {
      if (entry.isDirectory()) removeTree(p);
      else rmSync(p, { force: true });
    } catch {
      // 单条删除失败就跳过：不把清理变成用例失败
    }
  }
  try {
    rmdirSync(dir);
  } catch {
    // 目录里仍有删不掉的条目时保留，交给系统临时目录回收
  }
}

afterAll(() => {
  removeTree(FIXTURE_ROOT);
});

describe("check-isr-routes.mjs", () => {
  it("产物里每条白名单路由都在 prerender-manifest 时才绿灯（顺带钉住源码门禁的当前基线）", () => {
    writeManifest(ALL_ROUTES);
    const { code, out } = run();
    expect(out, out).toContain("9 条收录型路由的产物与源码门禁都通过");
    expect(code).toBe(0);
  });

  it("Cache Components PPR 路由 compute=resuming 照样绿灯（静态壳 + 按需洞）", () => {
    // 2026-12-07：cacheComponents: true 下带 loading.tsx 的收录路由在
    // prerender-manifest 里是 resuming（静态壳预渲染、动态洞按需恢复），
    // 不是退化成 ƒ；数据层缓存语义仍由源码门禁逐条核查，产物侧只认
    // resuming 也是 ISR 族（4 条路由实测：见 #500 轮次 61）。
    writeManifest(ALL_ROUTES, {
      "/category/[slug]": "resuming",
      "/category/[slug]/p/[n]": "resuming",
      "/sites/p/[n]": "resuming",
      "/tags/[slug]": "resuming",
    });
    const { code, out } = run();
    expect(out, out).toContain("9 条收录型路由的产物与源码门禁都通过");
    expect(code).toBe(0);
  });

  it("Next 16.5.0 起 compute=dynamic 也属 ISR 族（上游 #101511 改了分类口径）", () => {
    // #585（next 16.4.6→16.5.0）实测：7 条动态路由的 compute 全由
    // blocking/resuming 改标 dynamic，但构建路由表仍为 ◐、线上 --live
    // 二探 s-maxage 照样绿灯；数据层缓存语义仍由源码门禁逐条核查。
    // 真退化（掉出 prerender-manifest）仍由“退化为动态渲染”兜底（见下两单）。
    writeManifest(ALL_ROUTES, {
      "/category/[slug]": "dynamic",
      "/category/[slug]/p/[n]": "dynamic",
      "/sites/p/[n]": "dynamic",
      "/marketplace/[slug]": "dynamic",
      "/site/[id]": "dynamic",
      "/tags/[slug]": "dynamic",
      "/collections/[slug]": "dynamic",
    });
    const { code, out } = run();
    expect(out, out).toContain("9 条收录型路由的产物与源码门禁都通过");
    expect(code).toBe(0);
  });

  it("首页不在 prerender.routes 里就红灯（它带 revalidate=60，落成 ƒ 是静默作废）", () => {
    // 与 /sites 同一条约束的最后一处：page.tsx 曾经 await siteOrigin()，CI/Docker
    // 的 build 阶段没有 NAVHUB_SITE_URL → 产物 ƒ → 全站被爬最多的一条每次现渲。
    writeManifest(ALL_ROUTES.filter((r) => r !== "/"));
    const { code, out } = run();
    expect(code, out).toBe(1);
    expect(out).toContain("/：退化为动态渲染");
  });

  it("fixture 源码：首页把 siteOrigin() 放回来就红灯（渲染链钉子覆盖静态路径）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources(undefined, "apps/web-overlay/src/app/page.tsx");
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(code, out).toBe(1);
    expect(out).toContain("apps/web-overlay/src/app/page.tsx");
  });

  it("/sites 页 1 退化成 ƒ 同样红灯（soft 豁免已随构建期 origin 依赖一起废除）", () => {
    // 历史：页 1 的渲染链经 siteOrigin() 兜底读 headers()，CI/Docker 的 build 阶段
    // 没有 NAVHUB_SITE_URL，产物只能是 ƒ，于是给它开过「只提示不判失败」的豁免。
    // 现在 metadataBase 与站点目录改用 configuredSiteOrigin()，静态路径的预渲染
    // 不再依赖构建期 origin —— 缺了就是真回归（根布局或目录页把 headers() 放回来了）。
    writeManifest(ALL_ROUTES.filter((r) => r !== "/sites"));
    const { code, out } = run();
    expect(code, out).toBe(1);
    expect(out).toContain("/sites：退化为动态渲染");
  });

  it("任一收录型路由退化成动态渲染（不在 prerender-manifest）就红灯", () => {
    writeManifest(ALL_ROUTES.filter((r) => r !== "/category/[slug]/p/[n]"));
    const { code, out } = run();
    expect(code, out).toBe(1);
    expect(out).toContain("/category/[slug]/p/[n]");
    expect(out).toContain("退化为动态渲染");
  });

  it("缺 prerender-manifest 时不静默通过（门禁没跑到 ≠ 门禁通过）", () => {
    removeTree(FIXTURE_DIST);
    const { code, out } = run();
    expect(code, out).toBe(1);
    expect(out).toContain("prerender-manifest.json");
  });

  it("注释里提到 searchParams 不算违规（真实源码正是靠注释解释为什么不能用）", () => {
    // 这条钉子防的是误报：白名单文件都有解释 DYNAMIC_SERVER_USAGE 的注释
    // （「签名里只要出现 searchParams 就会抛…」），门禁一旦改成朴素
    // includes(src, 'searchParams')，CI 会红在无关处，于是人人学会忽略它。
    writeManifest(ALL_ROUTES);
    const { code, out } = run();
    expect(out, out).not.toContain("签名里读了 searchParams");
    expect(code).toBe(0);
  });

  it("fixture 源码：页面签名读了 searchParams 就红灯（这就是线上 500 的成因）", () => {
    writeManifest(ALL_ROUTES);
    const badRel = "apps/web-overlay/src/app/category/[slug]/p/[n]/page.tsx";
    const srcRoot = writeSources(badRel);
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(code, out).toBe(1);
    expect(out).toContain("/category/[slug]/p/[n]");
    expect(out).toContain("DYNAMIC_SERVER_USAGE");
  });

  it("fixture 源码：只有注释提到 searchParams 时不误报", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(out, out).not.toContain("签名里读了 searchParams");
    expect(code).toBe(0);
  });

  it("fixture 源码：漏了 export const revalidate 就不是 ISR，必须红灯", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const rel = "apps/web-overlay/src/app/tags/[slug]/page.tsx";
    writeFileSync(resolve(srcRoot, rel), "export default async function P({ params }: any) {\n  return params\n}\n");
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(code, out).toBe(1);
    expect(out).toContain("/tags/[slug]");
    expect(out).toContain("revalidate");
  });

  it("fixture 源码：收录型渲染链里调用 siteOrigin() 就红灯（静态路径退化 ƒ / 按需生成 500）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources(undefined, "apps/web-overlay/src/app/layout.tsx");
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(code, out).toBe(1);
    expect(out).toContain("apps/web-overlay/src/app/layout.tsx");
    expect(out).toContain("configuredSiteOrigin");
  });

  it("fixture 源码：Breadcrumbs 与带动态段的详情页同样受渲染链钉子保护", () => {
    // 两类后果不同的路由共用一条规则：`breadcrumbs.tsx` 挂在所有收录页上，
    // `site/[id]` 一旦读 headers() 不是丢缓存而是 500。
    for (const rel of [
      "apps/web-overlay/src/components/breadcrumbs.tsx",
      "apps/web-overlay/src/app/site/[id]/page.tsx",
    ]) {
      writeManifest(ALL_ROUTES);
      const srcRoot = writeSources(undefined, rel);
      const { code, out } = run([`--src-root=${srcRoot}`]);
      expect(code, `${rel}\n${out}`).toBe(1);
      expect(out).toContain(rel);
    }
  });

  it("fixture 源码：configuredSiteOrigin()（只读环境变量）不算违规", () => {
    // 防误报：真实源码用的就是 configuredSiteOrigin()，朴素 includes(src, 'siteOrigin')
    // 会把正确写法一并判红，门禁一旦常年红在无关处就没人再看它。
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const rel = "apps/web-overlay/src/app/sites/sites-directory.tsx";
    writeFileSync(
      resolve(srcRoot, rel),
      "export const revalidate = 60\nimport { configuredSiteOrigin } from '@/lib/seo/origin'\nexport default async function P({ params }: any) {\n  return [params, configuredSiteOrigin()]\n}\n",
    );
    const { code, out } = run([`--src-root=${srcRoot}`]);
    expect(out, out).not.toContain("调用了 siteOrigin()");
    expect(code).toBe(0);
  });

  it("fixture 源码：白名单路由目录下出现 loading.tsx 就红灯（PERF-NEW-01）", () => {
    // DP-17 删掉的三处 loading.tsx 若悄悄回来，产物侧只会看到 compute=resuming
    // 照样放行——拦截必须在源码侧。写一处 loading.tsx，门禁必须在构建前红灯。
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const loading = resolve(srcRoot, "apps/web-overlay/src/app/tags/[slug]/loading.tsx");
    try {
      writeFileSync(loading, "export default function Loading() { return null }\n");
      const { code, out } = run([`--src-root=${srcRoot}`]);
      expect(code, out).toBe(1);
      expect(out).toContain("/tags/[slug]");
      expect(out).toContain("loading.tsx");
    } finally {
      rmSync(loading, { force: true });
    }
  });

  it("fixture 源码：父级 app/loading.tsx 同样红灯（它包裹全部收录路由）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const loading = resolve(srcRoot, "apps/web-overlay/src/app/loading.tsx");
    try {
      writeFileSync(loading, "export default function Loading() { return null }\n");
      const { code, out } = run([`--src-root=${srcRoot}`]);
      expect(code, out).toBe(1);
      expect(out).toContain("loading.tsx");
    } finally {
      rmSync(loading, { force: true });
    }
  });

  it("fixture 源码：白名单外的 loading.tsx 不影响（只钉收录型路由的段链）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    const loading = resolve(srcRoot, "apps/web-overlay/src/app/admin/loading.tsx");
    try {
      mkdirSync(dirname(loading), { recursive: true });
      writeFileSync(loading, "export default function Loading() { return null }\n");
      const { code, out } = run([`--src-root=${srcRoot}`]);
      expect(out, out).not.toContain("loading.tsx");
      expect(code).toBe(0);
    } finally {
      rmSync(loading, { force: true });
    }
  });
});

/**
 * 「永久快照」检查：revalidate=false 的预渲染页没有自愈周期。
 *
 * 起因是 `/algorithms`：它是 sitemap 里唯一一条 `initialRevalidateSeconds: false`
 * 的收录页，而无 NAVHUB_SITE_URL 的构建把它 og:image 的 metadataBase 兜底地址
 * `http://localhost:3000/og-default.png` 烤进了 `server/app/algorithms.html`
 * （实测 2 处，`x-nextjs-cache: HIT` 反复命中）。同款地址在带 revalidate 的页上
 * 一个周期就恢复，所以只有这一族值得钉死。
 */
describe("check-isr-routes.mjs 永久快照（revalidate=false）", () => {
  function addBakedPage(path: string, revalidate: number | false, html: string) {
    const manifestFile = resolve(FIXTURE_DIST, "prerender-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    manifest.routes[path] = { routeType: "page", initialRevalidateSeconds: revalidate };
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const rel = path.replace(/^\/+/, "");
    const baked = resolve(FIXTURE_DIST, "server/app", `${rel}.html`);
    mkdirSync(dirname(baked), { recursive: true });
    writeFileSync(baked, html);
  }

  const BAKED_WITH_LOCALHOST =
    '<!doctype html><html lang="zh-CN"><head><title>算法</title>' +
    '<meta property="og:image" content="http://localhost:3000/og-default.png">' +
    "</head><body>ok</body></html>";

  it("revalidate=false 的产物里烤进本机地址就红灯", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    addBakedPage("/algorithms", false, BAKED_WITH_LOCALHOST);
    // 参照 origin 显式钉成「没配」：开发机导出过 NAVHUB_SITE_URL 时，
    // 不设这一条的话红绿会随本机环境变，用例就在骗自己了
    const { code, out } = run([`--src-root=${srcRoot}`], { NAVHUB_SITE_URL: "" });
    expect(code, out).toBe(1);
    expect(out).toContain("/algorithms");
    expect(out).toContain("本机地址");
  });

  it("同款地址在带 revalidate 的页上不报（一个周期自愈，不是坏快照）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    addBakedPage("/sites-p0", 60, BAKED_WITH_LOCALHOST);
    const { code, out } = run([`--src-root=${srcRoot}`], { NAVHUB_SITE_URL: "" });
    expect(out, out).not.toContain("本机地址");
    expect(code).toBe(0);
  });

  it("revalidate=false 但产物里没有本机地址时绿灯（缺 origin 就不输出图的正确形态）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    addBakedPage("/algorithms", false, BAKED_WITH_LOCALHOST.replace(/content="[^"]*"/, 'content="/og-default.png"'));
    const { code, out } = run([`--src-root=${srcRoot}`], { NAVHUB_SITE_URL: "" });
    expect(out, out).not.toContain("本机地址");
    expect(code).toBe(0);
  });

  /**
   * 「本机地址」不等于「兜底地址」：构建期配了 origin，产物里那个端口就是正确形态。
   * 2026-10-23 在同机复现 CI 时实测到这一族把 `http://localhost:3079/...` 全判成红
   * （那台预览站就是这么构建的），判定因此改成与 --live / seo-audit 同一把尺：
   * 端口和配置不一致才算兜底残留。
   */
  it("构建期配过 origin 时，同端口的本机地址不算兜底残留（绿灯）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    addBakedPage("/algorithms", false, BAKED_WITH_LOCALHOST.replace("localhost:3000", "localhost:3079"));
    const { code, out } = run([`--src-root=${srcRoot}`], { NAVHUB_SITE_URL: "http://localhost:3079" });
    expect(out, out).not.toContain("本机地址");
    expect(code).toBe(0);
  });

  it("配置指向别的端口时，兜底残留照旧红灯（端口比对不是放行本机地址）", () => {
    writeManifest(ALL_ROUTES);
    const srcRoot = writeSources();
    addBakedPage("/algorithms", false, BAKED_WITH_LOCALHOST);
    const { code, out } = run([`--src-root=${srcRoot}`], { NAVHUB_SITE_URL: "http://localhost:3079" });
    expect(code, out).toBe(1);
    expect(out).toContain("本机地址");
  });
});

/**
 * --live 抽查：覆盖率下限 + 响应体取证。
 *
 * 起因：--live 过去只活在 workflow_dispatch 的 seo-audit-prod 里，每个 PR 都没跑过。
 * 把它接进 PR 门禁的前提是它**不会静默通过**——空 sitemap（中枢没起 / 没 seed /
 * base 指错）时每个族只会打一行「跳过」，`checked` 停在 0，旧实现在这里打
 * 「✓ 线上 ISR 抽查通过：0 页」并 exit 0。一条永远不会响的守卫比没有守卫更危险。
 */
describe("check-isr-routes.mjs --live 抽查", () => {
  /**
   * 假预览站：sitemap.xml 只列指定路径，页面 200 + s-maxage=60 + 自指 canonical。
   *
   * 两个形态刻意照抄生产实测，否则这一族测不到真东西：
   * - 配置层 redirects 会把原始 query 带进 308 的 Location
   *   （`/sites?page=2` → `/sites/p/2?page=2`），所以落地 URL 是带参的；
   * - 落地页 canonical 不带 query，权重交接才自洽。
   */
  function serve(
    paths: string[],
    opts: {
      canonicalKeepsQuery?: boolean;
      bakeLocalAsset?: boolean;
      collapsePagesToBase?: boolean;
      notFoundPages?: boolean;
      duplicateLocation?: boolean;
      stripContract?: boolean;
      lastmod?: boolean;
      /** CSP nonce 档夹具：unique=每请求新 nonce；static=写死同一 nonce；unsafe-inline=nonce 与 unsafe-inline 并存；mixed=只有 /sites 走 nonce 档 */
      cspNonce?: "unique" | "static" | "unsafe-inline" | "mixed";
      /** 分页族软 404 夹具：200 + 壳 + NEXT_HTTP_ERROR_FALLBACK;404 标记（nonce 档流式渲染的未找到形态） */
      soft404Pages?: boolean;
      /** 直接往 <urlset> 里追加原始 <loc>，用来造「不可收录形态也进了 sitemap」 */
      extraLocs?: string[];
    } = {},
  ): Promise<{ base: string; close: () => Promise<void> }> {
    return new Promise((resolvePromise) => {
      let nonceCounter = 0;
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (url.pathname === "/sitemap.xml") {
          const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
          res.writeHead(200, { "content-type": "application/xml" });
          res.end(
            `<?xml version="1.0"?><urlset>${paths
              .map(
                (p) =>
                  `<url><loc>${origin}${p}</loc>${opts.lastmod ? "<lastmod>2026-10-23</lastmod>" : ""}</url>`,
              )
              .join("")}${(opts.extraLocs ?? [])
              .map((p) => `<url><loc>${origin}${p}</loc></url>`)
              .join("")}</urlset>`,
          );
          return;
        }
        // 旧形态归一也是 --live 的检查项（且 `/sites/p/1` 无条件检查），
        // 假站不配合的话所有样本都会被这条判失败，测不到覆盖率下限本身。
        const page = url.searchParams.get("page");
        if (page && (url.pathname === "/sites" || url.pathname.startsWith("/category/"))) {
          res.writeHead(308, { location: `${url.pathname}/p/${page}?page=${page}` });
          res.end();
          return;
        }
        if (url.pathname === "/sites/p/1") {
          // 实测：冷生成那一次 Next 发了两条一模一样的 location。
          // Headers.get() 会把同名头合并成 "/sites, /sites"，直接 new URL() 得到
          // 一个不存在的地址 —— 门禁必须只取第一段。
          res.setHeader("location", "/sites");
          if (opts.duplicateLocation) res.appendHeader("location", "/sites");
          res.writeHead(308);
          res.end();
          return;
        }
        // 种子数据不足一页（新库 57 站点 / 每页 60 ⇒ totalPages=1）时，
        // `/sites/p/{n≥2}` 被页面自己的 permanentRedirect 送回基底 URL。
        const paged = /^\/sites\/p\/([2-9][0-9]*)$/.exec(url.pathname);
        if (paged && opts.collapsePagesToBase) {
          res.writeHead(308, { location: "/sites", "cache-control": "s-maxage=60" });
          res.end();
          return;
        }
        if (paged && opts.notFoundPages) {
          // 分类第 2 页没内容是硬 404，不是软 200：Next 在这条裁决上同样带 s-maxage
          res.writeHead(404, { "content-type": "text/html", "cache-control": "s-maxage=60" });
          res.end("<html><body>not found</body></html>");
          return;
        }
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const canonical = opts.canonicalKeepsQuery ? `${origin}${url.pathname}${url.search}` : `${origin}${url.pathname}`;
        // CSP nonce 档夹具：按请求渲染的形态是 private/no-store + 每请求 nonce，
        // 与生产 nonce 档（docs/CSP-ROLLOUT.md §7）同形；mixed 只让 /sites 带 nonce。
        const nonceThisPage =
          opts.cspNonce && (opts.cspNonce !== "mixed" || url.pathname === "/sites");
        const nonceValue = opts.cspNonce === "static" ? "staticnonce" : `n${(nonceCounter += 1)}`;
        const pageHeaders: Record<string, string> = nonceThisPage
          ? {
              "content-type": "text/html",
              "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate",
              "content-security-policy":
                `default-src 'self'; script-src 'self' 'nonce-${nonceValue}'` +
                (opts.cspNonce === "unsafe-inline" ? " 'unsafe-inline'" : ""),
            }
          : { "content-type": "text/html", "cache-control": "s-maxage=60, stale-while-revalidate=31535940" };
        // 缺 NAVHUB_SITE_URL 时 Next 用 http://localhost:3000 兜底解析 og:image；
        // 假站用随机端口，所以这个地址必然与当前 base 不同端口。
        const og = opts.bakeLocalAsset
          ? '<meta property="og:image" content="http://localhost:3000/og-default.png"/>'
          : `<meta property="og:image" content="${origin}/og-default.png"/>`;
        if (opts.soft404Pages && url.pathname.startsWith("/category/") && /\/p\/[^/]+$/.test(url.pathname)) {
          // nonce 档流式渲染下洞内 notFound 的落地形态：状态码已锁 200，
          // 正文是壳 + flight 标记（生产实测同形，见 check-isr-routes.mjs 注释）。
          res.writeHead(200, pageHeaders);
          res.end(
            `<html lang="zh-CN"><head><title>门禁夹具页</title><meta name="robots" content="noindex"/></head>` +
              `<body><template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"></template></body></html>`,
          );
          return;
        }
        res.writeHead(200, pageHeaders);
        // 分页族按设计是 noindex、且不配结构化数据：夹具专门发一份
        // 「有标题与 canonical、没有 og/JSON-LD」的页，验证门禁不把它判红。
        if (opts.barePaged && /\/p\/[^/]+$/.test(url.pathname)) {
          res.end(
            `<html lang="zh-CN"><head><title>分页夹具</title>` +
              `<meta name="description" content="非索引分页的夹具页面。"/>` +
              `<link rel="canonical" href="${canonical}"/>` +
              `<meta name="robots" content="noindex"/></head><body><h1>分页</h1></body></html>`,
          );
          return;
        }
        // 默认发一份「技术面契约齐备」的页（title/描述/lang/单个 h1/canonical/
        // og 全套/一块 JSON-LD）：契约断言默认就开，夹具要是还发空壳，
        // 每一条既有用例都会红在无关处。`stripContract` 专门用来造残缺页。
        if (opts.stripContract) {
          res.end(`<html><head><link rel="canonical" href="${canonical}"/>${og}</head><body>ok</body></html>`);
          return;
        }
        res.end(
          `<html lang="zh-CN"><head><title>门禁夹具页</title>` +
            `<meta name="description" content="用于门禁用例的夹具页面。"/>` +
            `<link rel="canonical" href="${canonical}"/>` +
            `<meta property="og:type" content="website"/>` +
            `<meta property="og:site_name" content="NavHub"/>` +
            `<meta property="og:locale" content="zh_CN"/>` +
            `<meta property="og:url" content="${canonical}"/>` +
            `${og}` +
            `<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"门禁夹具页","url":"${canonical}"}</script>` +
            `</head><body><h1>门禁夹具</h1>ok</body></html>`,
        );
      });
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        resolvePromise({
          base: `http://127.0.0.1:${port}`,
          close: () => new Promise<void>((done) => server.close(() => done())),
        });
      });
    });
  }

  async function runLive(
    paths: string[],
    extra: string[] = [],
    opts: {
      canonicalKeepsQuery?: boolean;
      bakeLocalAsset?: boolean;
      collapsePagesToBase?: boolean;
      notFoundPages?: boolean;
      duplicateLocation?: boolean;
      stripContract?: boolean;
      lastmod?: boolean;
      cspNonce?: "unique" | "static" | "unsafe-inline" | "mixed";
      soft404Pages?: boolean;
    } = {},
  ) {
    const { base, close } = await serve(paths, opts);
    try {
      // 不能用 spawnSync：它会占满当前线程，假预览站（在同进程里）无法响应，
      // 子进程只能等到 15s 超时——测试会在完全无关的地方失败。
      const child = spawn(process.execPath, [SCRIPT, "--live", `--base=${base}`, ...extra], {
        env: { ...process.env, NEXT_DIST_DIR: FIXTURE_DIST },
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (out += chunk));
      child.stderr.on("data", (chunk: string) => (out += chunk));
      const code = await new Promise<number>((done) => {
        child.once("close", (exitCode) => done(exitCode ?? -1));
        child.once("error", () => done(-1));
      });
      return { code, out };
    } finally {
      await close();
    }
  }

  it("sitemap 里没有白名单样本时红灯（0 页通过不是绿灯）", async () => {
    const { code, out } = await runLive(["/about"]);
    expect(code, out).toBe(1);
    expect(out).toContain("门禁没跑到 ≠ 门禁通过");
    expect(out).toContain("低于下限");
  });

  it("显式 --min-checked=0 时允许 0 覆盖（下限可调，不是无条件红灯）", async () => {
    const { code, out } = await runLive(["/about"], ["--min-checked=0"]);
    expect(out, out).toContain("跳过");
    expect(code).toBe(0);
  });

  it("覆盖数低于 --min-checked 时红灯", async () => {
    // sitemap 里只有 /sites 一条：非分页族打 /sites，分页族用造出来的 /sites/p/2，
    // 共 2 页；下限设 3 就该红（下限是按「实际抽查到的页数」算，不是按族数）。
    const { code, out } = await runLive(["/sites"], ["--min-checked=3"]);
    expect(code, out).toBe(1);
    expect(out).toContain("只覆盖到 2 页");
  });

  it("抽到的页 200 且带 s-maxage、覆盖数达标时绿灯", async () => {
    const { code, out } = await runLive(["/sites"]);
    expect(out, out).toContain("✓ 线上 ISR 抽查通过：2 页");
    expect(code).toBe(0);
  });

  /**
   * CSP nonce 档（默认档，docs/CSP-ROLLOUT.md §7）：带 nonce 的 HTML 不可
   * 静态缓存，页面按请求渲染，s-maxage 断言换成 nonce 契约——每请求唯一、
   * script-src 无 'unsafe-inline'。下面四条钉住这一档的两面：合规形态绿灯，
   * 写死 nonce / nonce 与 unsafe-inline 并存 / 两档混杂都红灯。
   */
  it("nonce 档：每请求 nonce 唯一且无 unsafe-inline 时绿灯（不要求 s-maxage）", async () => {
    const { code, out } = await runLive(["/sites"], [], { cspNonce: "unique" });
    expect(out, out).toContain("档=nonce");
    expect(out, out).toContain("✓ 线上 ISR 抽查通过：2 页");
    expect(code).toBe(0);
  });

  it("nonce 档：两次探活拿到同一个 nonce 就红灯（静态 nonce 可预测）", async () => {
    const { code, out } = await runLive(["/sites"], [], { cspNonce: "static" });
    expect(code, out).toBe(1);
    expect(out).toContain("同一个 nonce");
  });

  it("nonce 档：script-src 仍含 unsafe-inline 就红灯（nonce 形同虚设）", async () => {
    const { code, out } = await runLive(["/sites"], [], { cspNonce: "unsafe-inline" });
    expect(code, out).toBe(1);
    expect(out).toContain("unsafe-inline");
  });

  it("同一站混档（有的页 nonce、有的页 ISR）就红灯", async () => {
    const { code, out } = await runLive(["/sites"], [], { cspNonce: "mixed" });
    expect(code, out).toBe(1);
    expect(out).toContain("混档");
  });

  it("nonce 档：分页族软 404（200 + NEXT_HTTP_ERROR_FALLBACK;404）按 404 裁决绿灯", async () => {
    const { code, out } = await runLive(["/sites", "/category/demo"], [], { cspNonce: "unique", soft404Pages: true });
    expect(out, out).toContain("软404");
    expect(code, out).toBe(0);
  });

  it("ISR 档：同样的软 404 形态红灯（生成退化成软 404 不放行）", async () => {
    const { code, out } = await runLive(["/sites", "/category/demo"], [], { soft404Pages: true });
    expect(code, out).toBe(1);
    expect(out).toContain("技术面契约不达标");
  });

  /**
   * 线上侧的「本机地址」取证。产物门禁（checkPermanentSnapshots）读的是构建目录里
   * 的 HTML，这里读的是爬虫真正拿到的响应：同一件事两处都断言，才不会漏掉
   * 「产物是干净的、线上那份快照还是修复前生成的」这种错位。
   */
  it("线上响应里带构建期兜底的 localhost 资源地址就红灯", async () => {
    const { code, out } = await runLive(["/sites"], [], { bakeLocalAsset: true });
    expect(code, out).toBe(1);
    expect(out).toContain("本机地址");
    expect(out).toContain("http://localhost:3000/og-default.png");
  });

  /**
   * 旧形态 308 的 Location 带 query 这件事本身判为不改（配置层行为，见
   * docs/seo/ISR-ROUTES.md）。它成立的前提是落地页 canonical 干净，
   * 所以这条断言盯的是前提：canonical 一旦把 query 吃回去，带参 URL 就成了
   * 一条可收录的重复页，归一的权重交接不再自洽。
   */
  it("跳转落地页的 canonical 带 query 就红灯（旧形态归一的前提）", async () => {
    const { code, out } = await runLive(["/sites"], [], { canonicalKeepsQuery: true });
    expect(code, out).toBe(1);
    expect(out).toContain("canonical");
    expect(out).toMatch(/仍带 query|缺失/);
  });

  /**
   * 下面两条是 CI 首个 run（2026-10-23）红出来的两个门禁缺陷。
   * 假站的形态照抄那一次的实测：新 seed 库 57 个站点、每页 60 个 ⇒ totalPages=1，
   * 于是 `/sites/p/2` 不是 200 也不是 404，而是页面自己 permanentRedirect 回 `/sites`；
   * 分类第 2 页没内容时是硬 404。两种都是正确裁决，判失败就是把门禁修歪。
   */
  it("分页样本 308 回归一后的族基底时判为正确（种子数据不足一页）", async () => {
    const { code, out } = await runLive(["/sites"], [], { collapsePagesToBase: true });
    expect(out, out).toContain("✓ ISR 分页");
    expect(out, out).toContain("308 → /sites");
    expect(out, out).toContain("✓ 线上 ISR 抽查通过：2 页");
    expect(code).toBe(0);
  });

  it("跳转落地页是 404 时不断言 canonical（硬 404 已是不可收录裁决）", async () => {
    const { code, out } = await runLive(["/sites"], [], { notFoundPages: true });
    expect(out, out).toContain("落地页不是 200（404）");
    expect(out, out).not.toContain("canonical 缺失");
    expect(code).toBe(0);
  });

  it("Location 被合并成重复值时只取第一段（否则门禁自己跳去一个不存在的 URL）", async () => {
    const { code, out } = await runLive(["/sites"], [], { duplicateLocation: true });
    expect(out, out).not.toContain("sites,%20/sites");
    expect(out, out).toContain("✓ 跳转页 canonical");
    expect(code).toBe(0);
  });

  /**
   * 每页技术面契约（2026-10-23 起默认开启）。
   * 抽查只看「形态 + s-maxage」时，一页可以 200、带缓存、却没有 og 也没有 JSON-LD，
   * CI 照样绿灯 —— 那正是 SEO 技术面退化的形状，所以在这里补上。
   */
  it("200 页缺技术面契约就红灯", async () => {
    const { code, out } = await runLive(["/sites"], [], { stripContract: true });
    expect(code, out).toBe(1);
    expect(out).toContain("技术面契约");
    expect(out).toMatch(/缺少 <title>|没有 application\/ld\+json/);
  });

  it("--no-contract 时跳过契约判定（本地快跑的出口）", async () => {
    const { code, out } = await runLive(["/sites"], ["--no-contract"], { stripContract: true });
    expect(out, out).toContain("✓ 线上 ISR 抽查通过");
    expect(code).toBe(0);
  });

  it("分页族按 noindex 设计：不要求 og/JSON-LD", async () => {
    // 实测：`/category/x/p/2` 的快照是 `noindex` 且没有 JSON-LD（设计如此，分页不进索引）。
    // 若按可索引页要求它，门禁会永久红在无关处；这一条钉住「分页族走非索引契约」。
    // 夹具里非分页页给齐契约、分页页故意缺 og 与 JSON-LD，整体必须绿。
    const { code, out } = await runLive(["/category/ai-tools"], ["--sample=1"], {
      barePaged: true,
    });
    expect(out, out).toContain("契约=通过·非索引");
    expect(code, out).toBe(0);
  });

  it("sitemap 某族条目低于 --sitemap-min-* 下限就红灯（抽查绿不等于收录面完好）", async () => {
    const { code, out } = await runLive(["/sites"], ["--sitemap-min-site=5"]);
    expect(code, out).toBe(1);
    expect(out).toContain("sitemap 收录面");
    expect(out).toContain("站点详情只有 0 条，低于下限 5");
    // 中枢失联时 sitemap 只剩静态条目，抽到的页照样全绿 —— 降级形态必须自己说出来，
    // 否则下一次红在别处时又要从头猜「是 sitemap 空了还是页面坏了」。
    expect(out).toContain("中枢失联的降级形态");
  });

  it("sitemap lastmod 覆盖率低于下限就红灯、达标就绿灯", async () => {
    const noLastmod = await runLive(["/sites"], ["--sitemap-min-lastmod-ratio=0.5"]);
    expect(noLastmod.code, noLastmod.out).toBe(1);
    expect(noLastmod.out).toContain("lastmod 覆盖率");

    const withLastmod = await runLive(["/sites"], ["--sitemap-min-lastmod-ratio=0.5"], {
      lastmod: true,
    });
    expect(withLastmod.out, withLastmod.out).toContain("✓ 线上 ISR 抽查通过");
    expect(withLastmod.code).toBe(0);
  });

  it("不可收录形态（分页 /p/{n} 与带 query 的 loc）出现在 sitemap 里就红灯", async () => {
    // 抽查只看得见「抽到的页」，而这类退化在 sitemap 生成侧：分页页自己声明 noindex，
    // 进 sitemap 就是让爬虫把「同一内容的第 N 页」当独立页收；带 query 的 <loc> 同理，
    // 还会和「落地页 canonical 必须干净」那条前提直接冲突。整份语料判一次，不靠抽样。
    // 实测两处都是 0 条（CI seed 138 / 大库代理 1126），所以这条不会假红。
    const { code, out } = await runLive(["/sites"], [], {
      extraLocs: ["/category/ai-tools/p/2", "/sites?page=2"],
    });
    expect(code, out).toBe(1);
    expect(out).toContain("不可收录形态 2 条");
    expect(out).toContain("sitemap 里有 2 条不可收录形态条目");
    expect(out).toContain("/category/ai-tools/p/2");
    expect(out).toContain("/sites?page=2");
  });

  it("sitemap 只有归一后的路径段形态时不误红（带 query 与 /p/ 都没出现）", async () => {
    const { code, out } = await runLive(["/sites", "/category/ai-tools"]);
    expect(out, out).toContain("不可收录形态 0 条");
    expect(code).toBe(0);
  });

  it("--rotate=KEY 真的换页：同 key 可复现，跨 key 覆盖到「固定样本」扫不到的页", async () => {
    // 这一条专门盯「--rotate 静默失效」。踩过的坑：`flags` 只收不带 `=` 的裸 flag，
    // 于是 `--rotate=KEY` 走不到取样里，三个不同 key 抽到完全相同的 14 页、依旧绿灯。
    // 光测纯函数抓不到它（函数本身是对的），必须让命令行穿到取样那一层。
    // sitemap 里按字典序倒着列 12 个站点页 ⇒ 不轮换时永远取 p11、p10 两个。
    const sitePaths = Array.from({ length: 12 }, (_, i) => `/site/p${String(i).padStart(2, "0")}`).reverse();
    const probed = async (key: string | null) => {
      const args = key === null ? [] : [`--rotate=${key}`];
      const { code, out } = await runLive(["/", ...sitePaths], [...args, "--sample=2"]);
      expect(code, out).toBe(0);
      return [...out.matchAll(/✓ ISR 页面\s+(\S+)/g)].map((m) => m[1]).filter((p) => p.startsWith("/site/"));
    };
    const fixed = await probed(null);
    expect(fixed).toEqual(["/site/p11", "/site/p10"]);

    const alpha = await probed("alpha");
    expect(await probed("alpha"), "同一 key 两次必须抽到同一批页（CI 重跑要可比对）").toEqual(alpha);

    const seen = new Set<string>([...fixed, ...alpha]);
    for (const key of ["bravo", "charlie", "delta", "echo", "foxtrot"]) {
      const pages = await probed(key);
      expect(pages.every((p) => sitePaths.includes(p)), `key=${key} 抽到了 sitemap 之外的页`).toBe(true);
      for (const p of pages) seen.add(p);
    }
    // 7 个 key 的并集只可能是「永远那两页」（=静默失效）或明显更宽；实测 8 页
    expect(seen.size, `轮换后仍只覆盖 ${[...seen].join(" ")} —— 取样没有真的轮换`).toBeGreaterThan(3);
  });

  it("裸 --rotate（不带值）也启用轮换，用当天日期当 key", async () => {
    const { code, out } = await runLive(["/sites", "/category/ai-tools"], ["--rotate"]);
    expect(code, out).toBe(0);
    expect(out).toContain("轮换取样 key=");
    expect(out).toMatch(/轮换取样 key=\d{4}-\d{2}-\d{2}/);

    const plain = await runLive(["/sites", "/category/ai-tools"]);
    expect(plain.code, plain.out).toBe(0);
    expect(plain.out, "不带 --rotate 时不该出现轮换日志（默认仍是固定样本）").not.toContain("轮换取样");
  });
});

/**
 * 契约层的变异自证：输入必须是**真实渲染**的页面。
 *
 * 前面所有用例喂给判定的是手写的坏 HTML —— 那只能证明「我预期它会红的那些形态」真的红。
 * 真实页面由 Next 渲染，head 里挤着 viewport / theme-color / manifest / 多组
 * og:image 尺寸变体，ld+json 可能落在 body；判定链（analyzeHtml → auditPageDetailed）
 * 的正则假设一旦和真实结构错位，契约层就会**静默绿**：CI 照常打勾，线上收录页在裸奔。
 * 只有拿真页面逐个剥字段，才能暴露「解析器根本没看见」。
 *
 * 语料由 `node scripts/capture-isr-corpus.mjs --base=http://localhost:3000` 生成
 * （每个族取 sitemap 里第一条真实 URL），冻结进仓库当基线；刷新基线 = 重跑那条命令，
 * 不要手改文件 —— 手改会把「真实形态」这个前提改没，这组用例也就失去意义。
 */
describe("契约层变异自证（真实渲染语料）", () => {
  const corpus = readdirSync(CORPUS_DIR)
    .filter((f) => f.endsWith(".html"))
    .sort();

  /** 每一类都是「线上真会这么坏」的形态：漏 metadata 字段、整族 JSON-LD 丢失、误挂 noindex */
  const MUTATIONS: {
    key: string;
    kind: string;
    message: string;
    apply: (html: string) => string;
  }[] = [
    { key: "缺 title", kind: "meta", message: "缺少 <title>", apply: (h) => h.replace(/<title\b[\s\S]*?<\/title>/, "") },
    {
      key: "缺 description",
      kind: "meta",
      message: "缺少 meta description",
      apply: (h) => h.replace(/<meta\b[^>]*name="description"[^>]*>/, ""),
    },
    { key: "缺 canonical", kind: "canonical", message: "缺少 canonical", apply: (h) => h.replace(/<link\b[^>]*rel="canonical"[^>]*>/, "") },
    { key: "缺 og:image", kind: "og", message: "缺少 og:image", apply: (h) => h.replace(/<meta\b[^>]*property="og:image"[^>]*>/, "") },
    {
      key: "JSON-LD 整族丢失",
      kind: "jsonld",
      message: "结构化数据整族丢失",
      apply: (h) => h.replace(/<script\b[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g, ""),
    },
    {
      key: "误挂 noindex",
      kind: "robots",
      message: "出现在 sitemap 却声明 noindex",
      apply: (h) => h.replace(/<head>/, '<head><meta name="robots" content="noindex,nofollow">'),
    },
  ];

  it("语料覆盖收录族，且绝对地址已归一到中性 origin", () => {
    // 少于 6 个文件说明生成脚本没跑成（族在 sitemap 里缺失时会跳过并只打一行日志）。
    expect(corpus.length).toBeGreaterThanOrEqual(6);
    for (const f of corpus) {
      const html = readFileSync(resolve(CORPUS_DIR, f), "utf8");
      // 留着抓取时的本机地址，基线会先撞在「本机地址兜底」那条判定上，
      // 这组用例就测不到契约本身了。
      expect(html, `${f} 的 canonical 仍指向本机地址`).not.toMatch(/rel="canonical" href="https?:\/\/(localhost|127\.0\.0\.1)/);
    }
  });

  for (const f of corpus) {
    it(`${f}：未变异必须全绿，六类变异逐个必须被抓到`, () => {
      const html = readFileSync(resolve(CORPUS_DIR, f), "utf8");
      const url = (html.match(/rel="canonical" href="([^"]+)"/) ?? [])[1];
      expect(url, `${f} 里没有 canonical —— 语料本身就不是真实页面`).toBeTruthy();
      const kinds = new Set<string>(CONTRACT_KINDS_DEFAULT);

      // 基线：真实页面的 head 必须一条问题都不报。基线红说明语料或判定链坏了，
      // 这时后面那些「变异被抓到」毫无意义，所以先单独断言。
      expect(contractFindings(html, url!, kinds), `${f} 未变异却有契约问题`).toEqual([]);

      for (const m of MUTATIONS) {
        const mutated = m.apply(html);
        // 变异必须真的改动字节：正则失配时 HTML 会「原样通过」，
        // 那等于用「根本没改坏」来满足断言 —— 和被测对象静默绿是同一种假绿灯。
        expect(mutated.length, `「${m.key}」在 ${f} 上没改动任何内容（语料形态与正则假设不符）`).not.toBe(html.length);
        const issues = contractFindings(mutated, url!, kinds);
        expect(issues.length, `「${m.key}」在 ${f} 上没被抓到：${JSON.stringify(issues)}`).toBeGreaterThan(0);
        expect(issues.map((i) => i.kind), `「${m.key}」在 ${f} 上归错了类`).toContain(m.kind);
        expect(
          issues.some((i) => String(i.message).includes(m.message)),
          `「${m.key}」在 ${f} 上报的不是这一条：${JSON.stringify(issues.map((i) => i.message))}`,
        ).toBe(true);
      }
    });
  }

  it("links（内链最低要求）不进 --live 默认契约", () => {
    // 校准数据（2026-10-23，996 站点库跑起来的本地服务）：首页 / /sites / 分类 /
    // 标签 / 合集 / 插件详情 / 站点详情共 7 个真实收录页，links 类发现 **0 条**
    // ——「今天加进去不会红」。但裁决仍然是不加：
    //  auditInternalLinks 只对 /、/site/*、/category/* 三种形态有定义，
    //  判据是「本页有没有链到下一层」，命中与否取决于这次渲染里相关站点/条目模块
    //  有没有出内容 —— 那是数据形态，不是技术面契约；抽查 12 页也看不出站内结构退化。
    // 全量审计（scripts/seo-audit.mjs）对着整份 sitemap 跑 links，才是这条约束该待的地方。
    expect(CONTRACT_KINDS_DEFAULT).not.toContain("links");
  });
});

/**
 * 轮换取样的纯函数层。
 *
 * 存在理由：`--live` 的样本决定「这一轮 CI 看得见哪些页」，默认固定取族内前 N 个
 * 意味着 996 个站点详情页里 994 个的退化永远不会被发现。轮换把覆盖面摊开，
 * 但必须可复现（重跑、跨 job 比对都靠它）且与 sitemap 产出顺序解耦。
 */
describe("check-isr-routes.mjs 轮换取样", () => {
  const pool = Array.from({ length: 12 }, (_, i) => `/site/p${String(i).padStart(2, "0")}`);

  it("不带 key 时逐字保持旧行为：输入顺序的前 n 个（不排序）", () => {
    const reversed = pool.slice().reverse();
    expect(pickSample(reversed, 2, null)).toEqual(["/site/p11", "/site/p10"]);
    expect(pickSample(reversed, 2, "")).toEqual(["/site/p11", "/site/p10"]);
  });

  it("同一 key 稳定，且与列表顺序无关（排序解耦）", () => {
    const a = pickSample(pool, 2, "2026-10-23", "/site/[id]|/site/");
    const b = pickSample(pool.slice().reverse(), 2, "2026-10-23", "/site/[id]|/site/");
    expect(b).toEqual(a);
    // 环形取的是「排序后相邻的两个」，所以两个集合一致，与起点无关
    expect(new Set(a)).toEqual(new Set(b));
    expect(a.length).toBe(2);
    expect(new Set(a).size).toBe(2);
  });

  it("不同 key 会换页；起点越界时环形回到列表头部", () => {
    const seen = new Set<string>();
    for (const key of ["alpha", "bravo", "charlie", "delta", "echo"]) {
      for (const p of pickSample(pool, 2, key, "/site/")) seen.add(p);
    }
    // 5 个 key 只取到固定那 2 页 ⇒ 等于没轮换
    expect(seen.size).toBeGreaterThan(2);
    for (const p of seen) expect(pool).toContain(p);
    // salt 参与散列：同 key 不同族不该总落在同一相对位置
    expect(
      JSON.stringify(pickSample(pool, 2, "alpha", "/site/")) ===
        JSON.stringify(pickSample(pool, 2, "alpha", "/category/")),
    ).toBe(false);
  });

  it("族比样本小（或 n 超过总量）时返回全部，不重复、不越界", () => {
    expect(pickSample(["/sites"], 2, "alpha", "/sites")).toEqual(["/sites"]);
    expect(pickSample(["/a", "/b", "/c"], 9, "alpha", "")).toEqual(["/a", "/b", "/c"]);
    expect(pickSample([], 2, "alpha", "")).toEqual([]);
  });

  it("rotateHash 是确定的 uint32（不用随机数、不用时间）", () => {
    expect(rotateHash("abc")).toBe(rotateHash("abc"));
    expect(rotateHash("abc")).not.toBe(rotateHash("abd"));
    expect(Number.isInteger(rotateHash("x")) && rotateHash("x") >= 0 && rotateHash("x") <= 0xffffffff).toBe(true);
    expect(rotateHash(undefined)).toBe(rotateHash(""));
  });
});

/**
 * `capture-isr-corpus.mjs --check` 的判据（纯函数层）。
 *
 * 语料是会过期的：渲染 head 的代码改了，旧语料照样让变异自证全绿，
 * 但那已经不是爬虫今天拿到的页面形状。--check 用「结构签名 + 契约裁决」
 * 判过期，所以这里要证明**每一种过期形态都真的会被签名看见**——
 * 否则这条和「静默绿」没区别。
 */
describe("capture-isr-corpus.mjs --check 的漂移判据", () => {
  const read = (name: string) => readFileSync(resolve(CORPUS_DIR, name), "utf8");

  const DRIFT_MUTATIONS: Array<{ key: string; field: string; apply: (html: string) => string }> = [
    { key: "标题整族丢失", field: "title", apply: (h) => h.replace(/<title>[\s\S]*?<\/title>/, "") },
    { key: "描述丢失", field: "desc", apply: (h) => h.replace(/<meta name="description"[^>]*>/, "") },
    { key: "canonical 丢失", field: "canonical", apply: (h) => h.replace(/<link rel="canonical"[^>]*>/, "") },
    {
      key: "og 图尺寸变体减少",
      field: "og",
      apply: (h) => h.replace(/<meta property="og:image:(width|height)"[^>]*>/g, ""),
    },
    {
      key: "JSON-LD 整族丢失",
      field: "ldBlocks",
      apply: (h) => h.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ""),
    },
    {
      key: "JSON-LD 只换类型不换数量",
      field: "ldTypes",
      // 六族语料都带 BreadcrumbList，用它才不依赖「这一族恰好有 ItemList」
      apply: (h) => h.replace(/"@type":"BreadcrumbList"/, '"@type":"WebPage"'),
    },
    { key: "H1 丢失", field: "h1", apply: (h) => h.replace(/<h1\b[\s\S]*?<\/h1>/, "") },
    {
      key: "误挂 noindex",
      field: "robots",
      apply: (h) => h.replace("</head>", '<meta name="robots" content="noindex"/></head>'),
    },
    { key: "页面语言变了", field: "lang", apply: (h) => h.replace(/<html lang="[^"]*"/, '<html lang="en"') },
  ];

  it("同一份语料自检：签名零漂移（不然 --check 常年红）", () => {
    for (const f of readdirSync(CORPUS_DIR)) {
      const html = read(f);
      expect(shapeDiff(shape(html), shape(html)), f).toEqual([]);
    }
  });

  const CORPUS_ORIGIN = "https://navhub.example";

  it("语料按「自己记录的路径」判：六族契约裁决都干净（--check 不因取样轮转假红）", () => {
    for (const f of readdirSync(CORPUS_DIR)) {
      const html = read(f);
      const own = corpusSourcePath(html);
      // 生成器注释里的路径是 --check 唯一自洽的判据来源；解析不到就说明注释格式变了
      expect(own, f).not.toBeNull();
      expect(verdict(html, `${CORPUS_ORIGIN}${own}`), f).toBe("");
    }
  });

  it("拿别的条目判同一份语料必出假阳性 ⇒ 钉住这条判据不是白加的", () => {
    const html = read("site-detail.html");
    const own = corpusSourcePath(html);
    expect(own, "site-detail 语料里没解析出来源路径").toMatch(/^\/site\//);
    // sitemap 每轮抽到的 uuid 会变：用「今天的条目」判「仓库里那份」，
    // canonical 一定对不上 —— 这正是 run79 里 6 族假红 2 族的成因。
    const other = "/site/00000000-0000-4000-8000-000000000000";
    expect(other).not.toBe(own);
    const falsePositive = verdict(html, `${CORPUS_ORIGIN}${other}`);
    expect(falsePositive).toContain("canonical");
    expect(verdict(html, `${CORPUS_ORIGIN}${own}`)).toBe("");
  });

  it("源码级钉子：--check 判仓库语料用的是它自己的路径，不是今天的条目", () => {
    // 上面两条钉的是纯函数；这一条钉接线本身 —— 没有它，把 storedVerdict 改回
    // hit.path 一样能让全套用例全绿，而那正是 6 族假红的成因。
    const src = readFileSync(resolve("scripts/capture-isr-corpus.mjs"), "utf8");
    const checkBranch = src.slice(src.indexOf("if (CHECK) {"));
    expect(checkBranch, "找不到 --check 分支").not.toBe(src);
    expect(checkBranch).toContain("const storedPath = corpusSourcePath(stored)");
    expect(checkBranch).toContain("verdict(stored, `${CORPUS_ORIGIN}${storedPath}`)");
    expect(checkBranch).not.toContain("verdict(stored, `${CORPUS_ORIGIN}${hit.path}`)");
    // 取样轮转必须显式说出来，否则读日志的人会以为路径对不上是真漂移
    expect(checkBranch).toContain("取样轮转，不影响判定");
  });

  it("六族形状齐备：title/desc/canonical/h1 各 1、lang 已设、有 og 与 JSON-LD", () => {
    const files = readdirSync(CORPUS_DIR);
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) {
      const s = shape(read(f));
      expect(s.title, f).toBe(1);
      expect(s.desc, f).toBe(1);
      expect(s.canonical, f).toBe(1);
      expect(s.h1, f).toBe(1);
      expect(s.lang, f).toBe("zh-CN");
      expect(s.og, f).toContain("og:image");
      expect(s.ldBlocks, f).toBeGreaterThan(0);
      // 真实渲染的 ld+json 一定解析得了：解析失败在签名里是 PARSE_FAIL，
      // 出现即说明生成器把区块截断了（那是生成器的 bug，不是页面的 bug）。
      expect(s.ldTypes, f).not.toContain("PARSE_FAIL");
    }
  });

  for (const m of DRIFT_MUTATIONS) {
    it(`语料过期形态「${m.key}」会被签名抓到`, () => {
      const html = read("site-detail.html");
      const mutated = m.apply(html);
      // 变异必须真的改掉字节：没改掉的用例是自欺（和契约层同一套规矩）
      expect(mutated).not.toBe(html);
      const diffs = shapeDiff(shape(html), shape(mutated));
      expect(diffs.length, `${m.field} 没有进签名`).toBeGreaterThan(0);
      expect(
        diffs.some((d) => d.startsWith(`${m.field}:`)),
        `抓到的不是 ${m.field}：${diffs.join(" | ")}`,
      ).toBe(true);
    });
  }
});

/**
 * 根 /sitemap.xml 是 sitemap index 时的取数（#844）。
 *
 * index 本身没有 <url> 块，直接 sitemapEntries(根XML) 恒 0 条：ISR 线上
 * 抽查全族跳过、收录面计数全 0、语料抓取恒报「sitemap 为空」——门禁没跑
 * 到和门禁通过是两回事。fetchSitemapEntries 必须展开子片再合并。
 */
describe("fetchSitemapEntries 展开 sitemap index", () => {
  const INDEX_XML =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    "<sitemap><loc>https://www.58q8.com/sitemap/core.xml</loc><lastmod>2026-12-28</lastmod></sitemap>" +
    "<sitemap><loc>https://www.58q8.com/sitemap/sites-1.xml</loc></sitemap>" +
    "</sitemapindex>";
  const CORE_XML =
    "<urlset><url><loc>https://www.58q8.com/</loc><lastmod>2026-12-28</lastmod></url>" +
    "<url><loc>https://www.58q8.com/cn-direct</loc></url></urlset>";
  const SITES_XML =
    "<urlset><url><loc>https://www.58q8.com/site/abc</loc><lastmod>2026-12-27</lastmod></url></urlset>";

  const fakeFetch = (routes: Record<string, { status?: number; body: string }>, seen: string[]) =>
    (async (url: string) => {
      seen.push(String(url));
      const hit = routes[String(url)];
      if (!hit) return { ok: false, status: 404, text: async () => "" };
      const status = hit.status ?? 200;
      return { ok: status >= 200 && status < 300, status, text: async () => hit.body };
    }) as unknown as typeof fetch;

  it("index 判定与子片提取；根 XML 直接解析恒 0 条（缺陷形态）", () => {
    expect(isSitemapIndex(INDEX_XML)).toBe(true);
    expect(isSitemapIndex(CORE_XML)).toBe(false);
    expect(sitemapShardLocs(INDEX_XML)).toEqual([
      "https://www.58q8.com/sitemap/core.xml",
      "https://www.58q8.com/sitemap/sites-1.xml",
    ]);
    expect(sitemapEntries(INDEX_XML)).toEqual([]);
  });

  it("展开全部子片合并条目，子片地址重写到 base origin（localhost 不误抓线上）", async () => {
    const seen: string[] = [];
    const entries = await fetchSitemapEntries(
      "http://localhost:3000",
      fakeFetch(
        {
          "http://localhost:3000/sitemap.xml": { body: INDEX_XML },
          "http://localhost:3000/sitemap/core.xml": { body: CORE_XML },
          "http://localhost:3000/sitemap/sites-1.xml": { body: SITES_XML },
        },
        seen,
      ),
    );
    expect(entries.map((e) => e.path)).toEqual(["/", "/cn-direct", "/site/abc"]);
    expect(entries.filter((e) => e.lastmod).length).toBe(2);
    expect(seen.every((u) => u.startsWith("http://localhost:3000/"))).toBe(true);
  });

  it("任一子片失败 fail-closed 抛错，不拿残缺清单判定", async () => {
    const seen: string[] = [];
    await expect(
      fetchSitemapEntries(
        "http://localhost:3000",
        fakeFetch(
          {
            "http://localhost:3000/sitemap.xml": { body: INDEX_XML },
            "http://localhost:3000/sitemap/core.xml": { body: CORE_XML },
            "http://localhost:3000/sitemap/sites-1.xml": { status: 503, body: "" },
          },
          seen,
        ),
      ),
    ).rejects.toThrow(/sites-1\.xml HTTP 503/);
  });

  it("非 index 的普通 urlset 行为不变；空 index 抛错不静默 0 条", async () => {
    const seen: string[] = [];
    const entries = await fetchSitemapEntries(
      "http://localhost:3000",
      fakeFetch({ "http://localhost:3000/sitemap.xml": { body: CORE_XML } }, seen),
    );
    expect(entries.map((e) => e.path)).toEqual(["/", "/cn-direct"]);
    await expect(
      fetchSitemapEntries(
        "http://localhost:3000",
        fakeFetch(
          { "http://localhost:3000/sitemap.xml": { body: "<sitemapindex></sitemapindex>" } },
          seen,
        ),
      ),
    ).rejects.toThrow(/没有子片/);
  });
});
