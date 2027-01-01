/**
 * CSP 策略唯一事实源：enforce 与 report-only 必须逐字一致，
 * 否则「观察到的」与「实际拦截的」不是同一套策略。新增源只改这里。
 *
 * 2026-12-05 安全审计 W3（R23/R33）收敛记录——每一项保留/收窄都有实测依据，
 * 详见 W3 笔记（goals/efficiency-goal-2/hidden_files/security-fix-2026-12-05-w3.md）：
 *   - script-src 仍含 'unsafe-inline'：全站有 5 处首屏同步内联脚本（layout.tsx 的
 *     密度/字号/长辈/高对比预涂 + 插件隔离盾，须在水合前执行）与 Next 自身的动态
 *     内联启动脚本（每请求内容不同，hash 不可行），去掉须走 middleware 按请求
 *     发 nonce（proxy.ts + layout/JSON-LD 各脚本传 nonce 的联动改造），不在本轮
 *     文件边界内；硬去会打挂首屏。过渡方案：先默认 report-only 收集违规（R22），
 *     nonce 改造另立项再去 unsafe-inline。
 *   - style-src 仍含 'unsafe-inline'：React 行内 style 属性与组件库运行时注入的
 *     <style> 都走这条；去掉等于全站样式失效，无 nonce/hash 之外的可行替代。
 *   - frame-src 保持 https:：站点即时预览（site-peek-dialog）与 iframe 小组件
 *     嵌入的是任意站点 URL，域名不可枚举；收窄等于砍掉这两个功能。
 *   - img-src 保持 data: https:：全站 favicon/截图本就是任意第三方地址。
 *   - connect-src 已收窄：浏览器侧实测只连同源 API（/api/*、SSE）与 GA
 *    （googletagmanager.com 下发 gtag.js、google-analytics.com 收 beacon），
 *     无任何 WebSocket/第三方 API 调用，故去掉 https:/wss:/ws: 通配。
 *     2026-12-07 §6.1 实施补全：GA 外链脚本给 script-src 精确域名
 *     （enforce 下 GA 不再被拦；仍不加 https: 通配），connect-src 补
 *     region1 区域端点与 PostHog 成长埋点端点，media-src/frame-src 'self'/
 *     worker-src/manifest-src/img-src blob:/style 拆分/report-to 逐项
 *     处置依据见 CSP_DIRECTIVES 内注释与 src/lib/csp-policy.ts；
 *     nonce 路线已建成并默认开启（NAVHUB_CSP_NONCE=0 关，proxy 按请求下发），
 *     上文「nonce 改造另立项」至此落地，unsafe-inline 只保留在非 nonce 档。
 */
// PostHog 成长埋点直发端点（growth-analytics.ts 以 NEXT_PUBLIC_POSTHOG_HOST
// 构建期注入同一 env）：connect-src 必须与之同源，否则 enforce 下埋点被拦。
// 只接受 http(s) origin，非法值回落官方默认端点——绝不把任意 env 字符串拼进策略。
function resolvePosthogOriginForCsp() {
  const raw = process.env.NEXT_PUBLIC_POSTHOG_HOST;
  if (!raw) return "https://us.i.posthog.com";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "https://us.i.posthog.com";
    return url.origin;
  } catch {
    return "https://us.i.posthog.com";
  }
}

const CSP_DIRECTIVES = [
  "default-src 'self'",
  // 投机算式已改为纯递归下降求值（apps/web-overlay/src/lib/arithmetic.ts），
  // 生产 CSP 不再需要 'unsafe-eval'；保留 'unsafe-inline' 是 Next 内联脚本/样式的边界（见文件头注释）。
  // GA 外链脚本给精确域名（enforce 下 GA 不被拦；绝不加 https: 通配）。
  // nonce 档（默认开，NAVHUB_CSP_NONCE=0 关）由 proxy 按请求下发
  // 'self' + 'nonce-…' + 预绘脚本哈希并去掉 unsafe-inline（不用
  // 'strict-dynamic'：PPR 静态壳实测证伪，见 src/lib/csp-policy.ts），
  // 本清单是其非 script-src 部分的逐字同源（守卫见
  // test/security-headers.test.ts 与 src/lib/csp-policy.ts）。
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.youtube.com https://zz.bdstatic.com",
  // style 拆分：elem 保留 unsafe-inline（组件库运行时注入 <style>，如 chart.tsx；
  // 样式注入面远小于脚本），attr 单独成策（React 行内 style 属性，nonce 管不到属性）；
  // style-src 本体留作不支持 elem/attr 拆分的旧浏览器回落。
  "style-src 'self' 'unsafe-inline'",
  "style-src-elem 'self' 'unsafe-inline'",
  "style-src-attr 'unsafe-inline'",
  // img-src 含 blob:：marketplace 详情校验允许 blob: 预览图。
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // connect-src：同源 API/SSE + GA（下发 + 两个 beacon 端点，含 region1 区域端点）
  // + PostHog 成长埋点直发端点（与 NEXT_PUBLIC_POSTHOG_HOST 同源）。
  `connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com https://region1.google-analytics.com ${resolvePosthogOriginForCsp()}`,
  // media-src：video-bilibili-hd-player 的 direct 阶段用外部 https streamUrl 直链，
  // 缺本指令时回落 default-src 'self' 会把直链视频全拦；blob: 覆盖
  // createObjectURL 媒体路径。
  "media-src 'self' https: blob:",
  // frame-src 补 'self'：同源/相对 iframe（沙盒 harness、预览）须放行；
  // http iframe 由 upgrade-insecure-requests 升级，http-only 站点预览在
  // enforce 下降级（site-peek 有失败兜底），不为 http 开口子。
  "frame-src 'self' https:",
  // worker-src/manifest-src 显式化：PWA 同源 /sw.js 与 /manifest.webmanifest，
  // 不再靠 default-src 回落语义。
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // R33：frame-ancestors 是 X-Frame-Options 的 CSP 继任者（SAMEORIGIN 头仍保留，两道防线）；
  // upgrade-insecure-requests 把 http 子资源升级到 https（img-src 已禁 http，本项不新增破坏面）。
  "frame-ancestors 'self'",
  "upgrade-insecure-requests",
].join("; ");

/** @type {import("next").NextConfig} */
const nextConfig = {
  // R27：不下发 X-Powered-By: Next.js（默认会暴露技术栈）。实际响应头须运行时抓包确认，标待验证。
  poweredByHeader: false,
  // 本地开发允许的来源：Next.js 14.2+ 默认阻断非 localhost 的 HMR WebSocket 跨源连接以防御 CSWSH。
  // 通过 127.0.0.1 访问时，Origin 会被 blockCrossSiteDEV 拦截为 403，此处放行。
  allowedDevOrigins: [
    '127.0.0.1',
    '127.0.0.1:3000',
    '127.0.0.1:3111',
    'localhost',
    'localhost:3000',
    'localhost:3111',
    ...(process.env.NAVHUB_DEV_ORIGINS ? process.env.NAVHUB_DEV_ORIGINS.split(',').map((s) => s.trim()) : []),
  ],
  // 构建输出目录可用 NEXT_DIST_DIR 覆盖（默认 .next）。
  // 用途：CI / 验证构建不想动现有产物时指定独立目录。
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // standalone 产物用于自包含部署（Docker / Cloudflare），它需要在构建期创建符号链接。
  // Windows 上若未开启"开发者模式"，创建符号链接会 EPERM 失败，
  // 因此改为**按需开启**：设置 NAVHUB_WEB_STANDALONE=1 时才生成 standalone 产物。
  // 本仓库的 Docker 部署走普通 next start，不需要 standalone。
  ...(process.env.NAVHUB_WEB_STANDALONE === "1" ? { output: "standalone" } : {}),

  // 2026-11-09 S-6：前端 tsc 已收敛到 0 error（scripts/check-frontend-typecheck.mjs 持续把关），
  // 构建期恢复类型门禁。此前 vendored 上游（NavSphere）的表单组件与严格类型配置不兼容的
  // 历史问题已不复现；若再引入类型错误，应修类型而不是重新关掉这个开关。
  // 自研的 packages/* 与 apps/api 由 scripts/typecheck.mjs 单独检查。
  typescript: { ignoreBuildErrors: false },

  // React Compiler 分批开启（2026-12-04 试点第一批）：Next 16.4 顶层 reactCompiler
  // 已稳定；annotation 模式只编译带 "use memo" 的组件/hook，按目录逐批推进，
  // 批次与门禁口径见 docs/REACT-COMPILER-ROLLOUT-2026-12-04.md。
  // enablePreserveExistingMemoizationGuarantees 显式 true：保留既有手写
  // useMemo/useCallback/memo 的语义保证（官方建议显式设置，避免实现默认值漂移）。
  reactCompiler: {
    compilationMode: 'annotation',
    environment: {
      enablePreserveExistingMemoizationGuarantees: true,
    },
  },

  // 不在构建期跑 ESLint。Next 16 起 next build 不再内置 lint，`next lint`
  // 命令与 next.config 的 eslint 键都被移除——门禁没有因此缺失：
  // CI 的 test-web job 单独执行 `eslint .`（ESLint CLI + eslint-config-next@16
  // 扁平配置），本地 `pnpm lint` 同样可用。
  // 历史故障：本机 pnpm 链接层断裂导致 eslint-config-next 及其依赖未链入 apps/web，
  // `eslint .` 直接报 couldn't find the config "next/core-web-vitals"（2026-10-17 修复：
  // 重建 .pnpm 实例内的包链接）。若再次出现，先跑一次干净的 `pnpm install` 再重试。

  images: {
    // 导航站要展示任意站点的 favicon / 截图，域名天然不可枚举，
    // 因此默认保持 https 通配；需要收紧的部署可用 NAVHUB_IMAGE_HOSTS
    // 指定白名单（逗号分隔，如 "cdn.example.com,img.example.com"）。
    // unoptimized 必须写在 images 里（next 的 config-schema 里它是 images.strictObject
    // 的字段）；写在 nextConfig 顶层时 Next 只会把未知键忽略掉——名字叫 unoptimized
    // 却一点没生效，正是「看起来生效」那类陷阱。开启后图片直出、不再过 /_next/image
    // 优化器：与媒体代理同向（任意第三方图不必由我们抓取/缓存）。
    //
    // 2026-11-07 SEO 扫描复核：维持开启。全仓 next/image 仅 sidebar（图标/logo）与
    // video-card（封面）两处，拿到的都是后台/用户可填的任意远端地址，或可能为 SVG。
    // 一旦打开优化器：1) /_next/image 会以本服务身份 fetch 这些第三方地址，媒体代理
    // 刻意规避的 SSRF / 抓取噪音会从优化器长回来；2) logo 这类 SVG 需要
    // dangerouslyAllowSVG，等于给用户可控的 SVG 开脚本执行面；3) 首页卡片 favicon 走
    // <img>（site-favicon），根本不经过 next/image，对 LCP 零收益。
    // 若未来确有第一方位图要走优化：先给上述两处远端/SVG 图加 unoptimized 属性，再在
    // 同一个改动里关掉这个开关——不要只关一半。
    unoptimized: true,
    remotePatterns: (process.env.NAVHUB_IMAGE_HOSTS || "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean)
      .map((hostname) => ({ protocol: "https", hostname }))
      .concat([{ protocol: "https", hostname: "**", pathname: "/**" }].filter(() => !process.env.NAVHUB_IMAGE_HOSTS)),
  },
  // 安全响应头：Docker 自托管走 `next start`，vercel.json 里的头在那种形态下不生效，
  // 因此把头下沉到应用本身，任何部署形态都一致。
  // HSTS 生产构建默认下发（2026-12-18 深测 N1：旧「明确 https 才下发」口径
  // 在宝塔生产构建 env 全缺时应用层无 HSTS）；NAVHUB_HSTS=0 或显式 http
  // 公开地址关闭（http 自托管一旦下发就会被浏览器强制升级）；
  // CSP 默认 enforce + nonce 路线默认开（2026-12-07 拍板，§6.1 实测证据见
  // docs/CSP-ROLLOUT.md §7）；逃生门 NAVHUB_CSP_REPORT_ONLY=1 / NAVHUB_CSP=off。
  async headers() {
    const hosts = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Permissions-Policy", value: "geolocation=(), microphone=(), camera=()" },
      // COOP：same-origin-allow-popups 兼顾 OAuth 弹窗登录（GitHub）。
      // 裸 same-origin 会切断 opener 关系，弹窗回跳后前端收不到登录结果。
      //
      // 但它会让 Lighthouse 打不出性能分（2026-11-22 实测定位）：COOP 把页面放进
      // 独立的 browsing context group，导航提交时发生进程切换，Chromium 随之
      // 丢失真实导航的 navigationStart trace 事件；Lighthouse 的 trace 处理器
      // 找不到可用 navstart，于是**所有**性能审计整体报 NO_NAVSTART（表现成
      // "页面性能全红"，其实与页面快慢无关）。受控实验（同一份 HTML、同一个
      // Chrome、只改这一个响应头）：带上 COOP → NO_NAVSTART；去掉 → 正常出分。
      // 因此做成**构建期开关**：默认保持现状（开），性能基线/审计构建时用
      // NAVHUB_COOP=off 关掉。Next 的 headers() 在 next build 时求值并写入
      // routes-manifest，故这是构建期环境变量（与 CSP 开关同一纪律）。
      ...(process.env.NAVHUB_COOP === "off"
        ? []
        : [{ key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" }]),
      // CORP：本站资源（favicon / 预取快照）只准被同站点页面引用，
      // 挡住其它站点把我们的接口当图像端点白蹭。
      // 实测 CORP 不影响 Lighthouse 出分（同一组对照实验里只有 COOP 是元凶）。
      { key: "Cross-Origin-Resource-Policy", value: "same-site" },
      // R33：X-Permitted-Cross-Domain-Policies: none——Flash 已死，禁掉跨域策略文件。
      // COEP 刻意不加：require-corp 会拦掉本站大量无 CORP 的第三方图/嵌入
      // （favicon 与视频嵌入均不经过我们控制的上游），credentialless 又会改
      // 变跨源请求的凭据语义；评估结论见 W3 笔记。
      { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
    ];
    // HSTS（R24）：统一为 max-age=31536000; includeSubDomains，与中枢
    // apps/api/src/server.ts 及生产 nginx 的取值对齐。2026-12-18 深测 N1：
    // 旧口径「NAVHUB_HSTS=1 或 NAVHUB_PUBLIC_URL=https 才下发」在宝塔生产
    // 构建上两个 env 都没设，应用层 HTML 响应实测无 HSTS（nginx 侧有）。
    // 改为生产构建默认下发；逃生门保留两条：NAVHUB_HSTS=0 显式关闭、
    // NAVHUB_PUBLIC_URL 显式 http://（明确 http-only 自托管不强制升级）。
    // NAVHUB_HSTS=1 仍可强制开（非生产亦开）。preload 暂不加：提交后难以
    // 快速撤销，且要求全部子域都支持 https——自托管部署形态各异，见 W3 笔记。
    const publicUrl = process.env.NAVHUB_PUBLIC_URL || "";
    const hsts =
      process.env.NAVHUB_HSTS === "1" ||
      (process.env.NAVHUB_HSTS !== "0" &&
        !publicUrl.startsWith("http://") &&
        (publicUrl.startsWith("https://") || process.env.NODE_ENV === "production"));
    if (hsts) {
      hosts.push({ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" });
    }
    // CSP（2026-12-07 改默认 enforce + nonce 路线默认开）：默认由 proxy 按
    // 请求 nonce 下发 enforce 头（本文件构建期不下发，见下方 cspNonceMode）；
    // 上报端点默认走内置 /api/csp-report（不配 NAVHUB_CSP_REPORT_URI 时的
    // 默认值），enforce 后仍持续收集违规供回滚判定。
    // 为什么现在敢默认 enforce：R22 时默认 report-only 的理由是没有任何一轮
    // 满足 §6 门槛的观察数据；§6.1 实施线已补齐——nonce 档 enforce 实测零
    // 拦截（11 页全 200、cspFailures 0）+ report-only 采集零 CSP 违规，
    // William 2026-12-07 拍板切默认（知晓 nonce 档路由动态化代价，见
    // docs/CSP-ROLLOUT.md §7）。逃生门：NAVHUB_CSP_REPORT_ONLY=1 回观察档、
    // NAVHUB_CSP=off 全关、NAVHUB_CSP_NONCE=0 回本文件构建期路径。
    // 注意：Next 的 headers() 在 `next build` 时求值并写入 routes-manifest，
    // 因此 CSP 开关是**构建期**环境变量；运行时改 env 不会生效（Docker 用 --build-arg 传入）。
    // 两种档位共用 CSP_DIRECTIVES（唯一事实源），避免「观察策略」与「拦截策略」漂移；
    // NAVHUB_CSP_REPORT_URI 在两种档位都会追加 report-uri，enforce 后仍可持续收集违规。
    const cspReportUri = process.env.NAVHUB_CSP_REPORT_URI || "/api/csp-report";
    // report-to 与 report-uri 双通道并存：report-to（Reporting API）是现代浏览器
    // 的结构化上报（数组载荷，收集端点已兼容），report-uri 保留兼容旧浏览器；
    // Reporting-Endpoints 头声明 report-to 的端点名映射。
    const cspValue = `${CSP_DIRECTIVES}; report-uri ${cspReportUri}; report-to csp-endpoint`;
    const cspOff = process.env.NAVHUB_CSP === "off";
    // nonce 档（默认开，NAVHUB_CSP_NONCE=0 关）：CSP 改由 proxy 按请求生成
    // nonce 下发（src/proxy.ts + src/lib/csp-policy.ts），构建期不再下发 CSP
    // 与 Reporting-Endpoints，避免双份策略。档位（enforce/report-only/off）
    // 仍由 NAVHUB_CSP* 决定，只是改在 proxy 运行时求值——nonce 档下
    // NAVHUB_CSP* 成为运行时变量（与本文件其余构建期开关不同，见
    // docs/CSP-ROLLOUT.md nonce 节）。构建期与运行时必须同口径：默认两边
    // 都是开；关 nonce 须构建期与运行时同设 NAVHUB_CSP_NONCE=0，只设一边
    // 会双下发或无 CSP。
    const cspNonceMode = process.env.NAVHUB_CSP_NONCE !== "0";
    // 构建期档位与 lib/csp-policy.ts resolveCspMode 逐字同口径（守卫断言）：
    // off 全关；NAVHUB_CSP=1 enforce（优先于观察档）；REPORT_ONLY=1 观察档；
    // dev 默认观察档（HMR 依赖 eval）；其余默认 enforce（2026-12-07 拍板）。
    const cspReportOnly =
      process.env.NAVHUB_CSP !== "1" &&
      (process.env.NAVHUB_CSP_REPORT_ONLY === "1" || process.env.NODE_ENV === "development");
    if (!cspNonceMode && !cspOff && !cspReportOnly) {
      hosts.push({ key: "Content-Security-Policy", value: cspValue });
      hosts.push({ key: "Reporting-Endpoints", value: `csp-endpoint="${cspReportUri}"` });
    } else if (!cspNonceMode && !cspOff) {
      // 观察档：只下发 Report-Only，避免同源策略双份报告。
      hosts.push({ key: "Content-Security-Policy-Report-Only", value: cspValue });
      hosts.push({ key: "Reporting-Endpoints", value: `csp-endpoint="${cspReportUri}"` });
    }
    return [
      { source: "/:path*", headers: hosts },
      // P0-3 静态资源长缓存策略：避免回访时 public/* 静态资产反复 304 回源
      {
        source: "/brand-icons/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=2592000, stale-while-revalidate=86400" }],
      },
      {
        source: "/assets/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=2592000, stale-while-revalidate=86400" }],
      },
      {
        source: "/xiaomaomao/:path*.min.js",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" }],
      },
      {
        source: "/xiaomaomao/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
      {
        source: "/drama-media.json",
        headers: [{ key: "Cache-Control", value: "public, max-age=300, stale-while-revalidate=3600" }],
      },
    ];
  },
  async redirects() {
    // 两条都是「分页/预览从 query 迁到路径段」的兜底，动机相同：
    // 这些路由带 revalidate + generateStaticParams，页面签名一读 searchParams
    // 就会在按需生成阶段抛 DYNAMIC_SERVER_USAGE（生产构建实测 500），
    // 所以查询参数形态只能由配置层接住，不能进页面代码。
    return [
      {
        // 插件预览 `?preview=1` → `/marketplace/{slug}/preview`。
        // 非永久跳转：预览是内部通道，留回退余地。
        source: "/marketplace/:slug",
        has: [{ type: "query", key: "preview", value: "1" }],
        destination: "/marketplace/:slug/preview",
        permanent: false,
      },
      {
        // 分类分页 `?page=N`（N≥2）→ `/category/{slug}/p/{n}`。
        // 永久：旧形态是已收录 URL，要把权重一次性交给新形态。
        // `:slug` 只匹配一段，不会吃掉 `/category/x/p/2` 自身，不构成环。
        // `?page=1` 不拦：裸 URL 忽略多余 query，canonical 自指会自行归一。
        source: "/category/:slug",
        has: [{ type: "query", key: "page", value: "(?<n>[2-9]|[1-9][0-9]+)" }],
        destination: "/category/:slug/p/:n",
        permanent: true,
      },
      {
        // 站点目录分页 `?page=N`（N≥2）→ `/sites/p/{n}`。
        // 同上：`/sites` 带 revalidate，页面签名不能读 searchParams。
        // 永久：`/sites?page=N` 是已收录 URL，权重一次性交给新形态。
        // `?page=1` 不拦：裸 URL 忽略多余 query，canonical 自指会自行归一。
        source: "/sites",
        has: [{ type: "query", key: "page", value: "(?<n>[2-9]|[1-9][0-9]+)" }],
        destination: "/sites/p/:n",
        permanent: true,
      },
      {
        // 第 1 页变体 `/sites/p/1` → `/sites`（永久）。
        // 为什么放配置层而不只留页面 permanentRedirect：页面跳转在流式壳
        // 之后才抛，壳已刷出 HTTP 200 就改不了状态码（CI 线上抽查实测
        // `/sites/p/1` 回 200）。配置层跳转在渲染前执行，不受流式竞态
        // 影响；页面里的跳转保留作兜底。
        // 注意：不要写到 apps/web/next.config.js——vendor 步骤会把本文件
        // （overlay）覆盖过去，那边的改动构建期即被抹掉（2026-12-07 实测）。
        source: "/sites/p/1",
        destination: "/sites",
        permanent: true,
      },
      {
        // 分类第 1 页变体 `/category/{slug}/p/1` → `/category/{slug}`（永久）。
        // 同上：配置层兜底页面跳转。
        source: "/category/:slug/p/1",
        destination: "/category/:slug",
        permanent: true,
      },
      {
        // /plugins 是用户与外部链接最自然的叫法，实际市场在 /marketplace。
        // 此前直达 /plugins 回 404（fullscan-1211 现网实测）；永久跳转把
        // 权重与书签一并交给正址。子路径（/plugins/{slug} 等）同样映射。
        source: "/plugins",
        destination: "/marketplace",
        permanent: true,
      },
      {
        source: "/plugins/:path*",
        destination: "/marketplace/:path*",
        permanent: true,
      },
      {
        // /auth/register 是注册页最自然的叫法，实际注册页在 /auth/signup
        // （2026-12-12 全站实测直达 404）；永久跳转把书签与外链交给正址。
        source: "/auth/register",
        destination: "/auth/signup",
        permanent: true,
      },
      // 直觉别名（2026-12-12 58q8 深测实测均 404）：访客按站内文案拼 URL
      // 必然撞墙。配置层永久跳到真实路由，不留 404；真实路由改名时同步
      // 改这里，守卫 test/public-alias-redirects.test.ts 盯着不丢。
      { source: "/login", destination: "/auth/signin", permanent: true },
      // 真实段名就叫 signin，去掉 /auth 前缀是最自然拼法（2026-12-27 公网实测均 404）
      { source: "/signin", destination: "/auth/signin", permanent: true },
      { source: "/sign-in", destination: "/auth/signin", permanent: true },
      { source: "/diy", destination: "/custom", permanent: true },
      { source: "/categories", destination: "/category", permanent: true },
      // 旧复数子路径同理（2026-12-12 多平台实测 #641）：`:slug` 单段
      // 不吃 `/marketplace/categories`。
      { source: "/categories/:slug", destination: "/category/:slug", permanent: true },
      // 直觉别名（与 fix/public-deep-1212 四条同型，合并时去重）：
      // 访客按 /register、/signup、/forgot-password 直觉拼 URL，
      // 配置层 308 到真实 auth 路由，不留 404。
      { source: "/register", destination: "/auth/signup", permanent: true },
      { source: "/signup", destination: "/auth/signup", permanent: true },
      { source: "/forgot-password", destination: "/auth/forgot-password", permanent: true },
      {
        // 用户中心旧路径别名：收藏/偏好的权威路由是 /favorites、/preferences
        // （src/config/userCenterNav.ts 单一数据源），/me/favorites、
        // /me/preferences 从未建页，直达在旧部署上回纯文本 500
        // （2026-12-12 手机端复测）。配置层永久跳转到权威路由，
        // 与底栏/用户中心导航口径一致；渲染前执行，不受流式竞态影响。
        // 双设置面合并（2026-12-11）：/preferences 的画像与 AI 配置已迁入
        // /me/settings，旧书签/外链永久重定向过去（308），不留双入口。
        // 放配置层：路由段已删除，页面级 redirect 无从挂起；且渲染前
        // 执行不受流式竞态影响（同上 /sites/p/1 的教训）。
        source: "/preferences",
        destination: "/me/settings",
        permanent: true,
      },
      {
        // 用户中心旧路径别名：收藏的权威路由是 /favorites
        // （src/config/userCenterNav.ts 单一数据源），/me/favorites
        // 从未建页，直达在旧部署上回纯文本 500（2026-12-12 手机端复测）。
        // 配置层永久跳转到权威路由；渲染前执行，不受流式竞态影响。
        source: "/me/favorites",
        destination: "/favorites",
        permanent: true,
      },
      {
        // /me/preferences 同理跳权威设置面 /me/settings（/preferences
        // 本身已按上方双设置面合并重定向到 /me/settings，不绕一跳）。
        source: "/me/preferences",
        destination: "/me/settings",
        permanent: true,
      },
      // 单数/直觉别名（2026-12-18 战略轮次51，现网实测均 404）：规范
      // 路由是复数形，单数拼法一跳 308 到最接近的等价页；/feed、/rss
      // 是订阅入口直觉叫法，真实 feed 在 /feed.xml。与 proxy 运行时判定
      // lib/public-alias-redirects.ts 同口径，守卫同时盯两边。
      { source: "/tag", destination: "/tags", permanent: true },
      { source: "/tag/:slug", destination: "/tags/:slug", permanent: true },
      { source: "/collection", destination: "/collections", permanent: true },
      { source: "/collection/:slug", destination: "/collections/:slug", permanent: true },
      { source: "/scene", destination: "/scenes", permanent: true },
      { source: "/scene/:slug", destination: "/scenes/:slug", permanent: true },
      { source: "/feed", destination: "/feed.xml", permanent: true },
      { source: "/rss", destination: "/feed.xml", permanent: true },
      // 旧部署独有页承接（2026-12-24 实测：/topic×4、/workspace×4 在
      // 新部署全回 404，sitemap/首页内链已无引用，但旧收录/外链权重
      // 还在旧 URL 上）。逐页 308 到语义最接近的现行枢纽页，不往首页
      // 倾倒；与 proxy 运行时 lib/public-alias-redirects.ts 同口径，
      // 守卫 test/public-alias-redirects.test.ts 同时盯两边。处置表见
      // docs/strategy/seo-legacy-pages-20261224.md。
      { source: "/topic/cn-direct-ai", destination: "/cn-direct", permanent: true },
      { source: "/topic/open-source-ai", destination: "/tags/%E5%BC%80%E6%BA%90", permanent: true },
      { source: "/topic/free-ai-tools", destination: "/tags/%E5%85%8D%E8%B4%B9%E9%A2%9D%E5%BA%A6", permanent: true },
      { source: "/topic/efficiency-office", destination: "/category/ai-writing-office", permanent: true },
      { source: "/workspace/efficiency", destination: "/scenes", permanent: true },
      { source: "/workspace/dev", destination: "/category/developer-resources", permanent: true },
      { source: "/workspace/design", destination: "/category/design-and-creative", permanent: true },
      { source: "/workspace/ai", destination: "/category/ai-tools", permanent: true },
    ];
  },
  async rewrites() {
    // /api/hub/* 不走 rewrite：改用 src/app/api/hub/[...path]/route.ts 运行时转发
    // （rewrite 目标在构建期固化，改中枢地址要重新构建；路由在运行时读环境变量）。
    const rules = [
      { source: "/api/auth/:path*", destination: "/api/auth/:path*" },
      { source: "/auth/:path*", destination: "/auth/:path*" },
    ];
    // IndexNow 默认位置的 key 文件：/{key}.txt → /indexnow-key.txt。
    // 注意这里与 /api/hub 同一个约束：rewrite 在构建期求值，key 必须在
    // build 时就注入（Docker 用 --build-arg）；运行时才给 key 的部署走
    // keyLocation 形态（提交脚本恒带，指向 /indexnow-key.txt 路由），
    // 不依赖这条 rewrite。格式校验与路由侧保持一致，非法值不生成规则。
    const indexNowKey = (process.env.NAVHUB_INDEXNOW_KEY || "").trim();
    if (/^[A-Za-z0-9-]{8,128}$/.test(indexNowKey)) {
      rules.push({ source: `/${indexNowKey}.txt`, destination: "/indexnow-key.txt" });
    }
    return rules;
  },
  devIndicators: false,
  // §4.2：管理端拖拽已收敛到 @dnd-kit 单栈（AdminSortableList 经
  // next/dynamic 懒加载），@hello-pangea/dnd 的别名代理已移除。
  // 原 webpack 函数（dev 时把 filesystem cache 切成 memory，规避 Windows 上
  // pack.gz 重命名锁竞争与 ENOENT 损坏）已移除：Next 16 起 Turbopack 是
  // dev/build 的默认打包器，且 next.config 里残留 webpack 函数会直接导致
  // next build 失败。Turbopack 的缓存机制不同，不存在该 Windows 问题，
  // 故整体移除而非迁移到 turbopack 配置项。
  // Cache Components（Next 16 稳定模型）：显式 'use cache' 分档缓存 + 静态壳 +
  // Suspense 流式洞，取代段级 dynamic/revalidate/fetchCache。试点范围与迁移口径见
  // docs/CACHE-COMPONENTS-PILOT-2026-12-03.md；partialPrefetching 按官方要求显式开。
  cacheComponents: true,
  partialPrefetching: true,
  // 内存缓存封顶 32MB（2026-12-26 生产慢根因）：2GiB 主机上 Next
  // 内存缓存与 OS 页缓存抢内存，页缓存被挤出后 SQLite 回盘读放大。
  cacheMaxMemorySize: 32 * 1024 * 1024,

  experimental: {
    // 限制页面构建并发 Worker 数（默认 os.cpus()-1 在多核机器拉起 7+ 个进程易导致 OOM）
    cpus: Number(process.env.NEXT_BUILD_CPUS ?? 2),
    serverActions: {
      // Server Action 的 Origin 白名单（运行时读取，改配置不用重新构建）。
      // 生产域名不进版本库（审计 P1-5）：公网部署用 NAVHUB_SERVER_ACTION_ORIGINS
      // 逗号分隔提供（docker-compose.yml 已接线透传）；缺省只放行本地开发。
      allowedOrigins: (process.env.NAVHUB_SERVER_ACTION_ORIGINS || "localhost")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    optimizePackageImports: ["lucide-react", "date-fns", "lodash"],
    // 关闭 Windows 本地开发时 Turbopack 的持久化磁盘缓存，规避 RocksDB .sst 文件被并发删除导致的 Rust panic 中断
    turbopackFileSystemCacheForDev: true,
  },
};

module.exports = nextConfig;
