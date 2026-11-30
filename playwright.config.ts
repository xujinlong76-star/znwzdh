import { defineConfig, devices } from '@playwright/test';
import { E2E_DB_PATH } from './e2e/global-setup';

/**
 * 端口可覆盖（与本机常驻的开发服务器错开）：
 *   NAVHUB_WEB_PORT=3100 NAVHUB_API_PORT=8790 pnpm test:e2e
 * 默认仍是 3000 / 8787，与 CI 和日常开发一致。
 * `PLAYWRIGHT_TEST_BASE_URL` 仍可整体覆盖被测地址（webServer 也随之使用它）。
 */
const isCI = Boolean(process.env.CI);
const isProdE2E = process.env.NAVHUB_E2E_PROD === '1';
const WEB_PORT = Number(process.env.NAVHUB_WEB_PORT || 3000);
const API_PORT = Number(process.env.NAVHUB_API_PORT || 8787);
const BASE_URL =
  process.env.PLAYWRIGHT_BASE_URL ||
  process.env.PLAYWRIGHT_TEST_BASE_URL ||
  `http://${isProdE2E ? '127.0.0.1' : 'localhost'}:${WEB_PORT}`;

/**
 * NavHub Playwright 端到端 (E2E) 自动化测试配置。
 *
 * 覆盖三大核心用户主干旅程：
 * 1. 首页混合检索与 0-RTT 意图微部件召回 (e2e/search.spec.ts)
 * 2. 模块化工作台快捷启动坞与看板持久化 (e2e/workbench.spec.ts)
 * 3. 管理后台 API Token 签发、明文保护与生命周期管理 (e2e/admin-token.spec.ts)
 *
 * 数据隔离：webServer 用独立数据库（data/e2e/navhub-e2e.db），每轮 globalSetup 清空重建。
 * 此前 E2E 直接写开发库 data/navhub.db，污染了 48 条 e2e-* 测试插件。
 */
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  workers: 1, // 单 Worker 避免本地 SQLite 锁争用与拖拽/框选焦点抖动
  reporter: isCI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'on-failure' }]],
  use: {
    baseURL: BASE_URL,
    acceptDownloads: true,
    // CI 失败自动留存完整 Trace（DOM 快照、鼠标轨迹、控制台日志、网络请求）
    trace: isCI ? 'retain-on-failure' : 'on-first-retry',
    screenshot: 'only-on-failure',
    video: isCI ? 'retain-on-failure' : 'off',
    actionTimeout: 10_000,
    headless: true,
  },
  projects: [
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        channel: isCI ? undefined : 'chrome',
      },
      // 触屏用例（标题含 @touch）只跑在 mobile-touch project。
      grepInvert: /@touch/,
    },
    {
      name: 'desktop-chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        channel: isCI ? undefined : 'chrome',
      },
      grepInvert: /@touch/,
    },
    {
      name: 'mobile-narrow',
      use: {
        ...devices['Desktop Chrome'],
        // 390x844 窄视口且保持指针语义，避免与 @dnd-kit PointerSensor 鼠标拖拽脚本冲突
        viewport: { width: 390, height: 844 },
        isMobile: false,
        hasTouch: false,
        channel: isCI ? undefined : 'chrome',
      },
      // 自动跳过显式标记为仅限宽屏 12 列的用例（标题含 @desktop-only）与触屏用例（@touch）
      grepInvert: /@desktop-only|@touch/,
    },
    {
      // 真触屏移动端（展示分层 E2E 用）：390x844 + isMobile + hasTouch。
      // mobile-narrow 是 Desktop Chrome + 390 视口（isMobile: false,
      // hasTouch: false），touchscreen.tap 与触屏语义须由本 project 覆盖。
      // 只跑标题含 @touch 的用例（其它 spec 不受影响）。
      name: 'mobile-touch',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        channel: isCI ? undefined : 'chrome',
      },
      grep: /@touch/,
    },
  ],
  webServer: isProdE2E
    ? {
        // 生产构建模式（DIY Layout CI 专用）：直起编译产物，避免 HMR 干扰拖拽坐标与 CLS 断言
        command: `pnpm --filter navsphere exec next start -p ${WEB_PORT} -H 127.0.0.1`,
        url: BASE_URL,
        reuseExistingServer: !isCI,
        timeout: Number(process.env.NAVHUB_E2E_SERVER_TIMEOUT || 120_000),
      }
    : {
    // 包装层先重置 E2E 库再启动 dev-all：Playwright 先起 webServer 后跑 globalSetup，
    // 重置放在 globalSetup 会在 Windows 上因 API 已打开 SQLite 文件而 EBUSY。
    command: 'node scripts/e2e-web-server.mjs',
    url: BASE_URL,
    // 必须独占启动：复用端口上已存在的开发服务器会让用例重新写回开发库。
    // 因此本地跑 E2E 前请先停掉 pnpm dev:all（端口冲突会以明确报错终止，而不是静默污染）。
    // 若本机确实有常驻开发服务器，改用 NAVHUB_WEB_PORT / NAVHUB_API_PORT 换一套端口。
    reuseExistingServer: false,
    /**
     * 冷启动等待上限。
     *
     * 120 秒在 CI（Linux + 预热）够用，但在本机不够：Next 16 用 turbopack 首次
     * 编译 `.next-e2e`，叠加同机器上另一套开发栈的 CPU 占用，实测会超过 120 秒，
     * 表现为「Web 已经 Ready 但 webServer 等待超时」——错误信息完全指不到真正原因。
     * 因此允许按环境放宽；默认值不变，CI 行为不变。
     */
    timeout: Number(process.env.NAVHUB_E2E_SERVER_TIMEOUT || 120_000),
    env: {
      NAVHUB_WEB_PORT: String(WEB_PORT),
      NAVHUB_API_PORT: String(API_PORT),
      NAVHUB_SQLITE_PATH: E2E_DB_PATH,
      // Next 16 的 dev server 按「输出目录」加单实例锁：本机已有 pnpm dev:all 在跑时，
      // 换端口也会被判定为「另一个 next dev 已运行」。E2E 用独立输出目录避开这把锁，
      // 同时不会读到/污染开发服务器的 .next 产物。
      // Next 16 按「输出目录」加单实例锁：同一目录只能有一个 next dev。
      // 本机常有第二个 E2E（别的会话 / 上一次残留）占着默认目录，于是报
      // 「Another next dev server is already running」而不是端口冲突——这个错误
      // 完全指不到「是输出目录撞了」。本地入口（scripts/e2e-local.mjs）会传一个
      // 独立目录名，与 CI/其他会话的 .next-e2e 分开；CI 不传，行为不变。
      NEXT_DIST_DIR: process.env.NAVHUB_E2E_DIST_DIR || '.next-e2e',
      // 举报接口按 IP 限流 5 次/小时；E2E 用不同 XFF 模拟独立举报人，
      // 避免测试重试累计超过配额（仅测试进程生效，生产默认不信任 XFF）。
      NAVHUB_TRUST_PROXY: '1',
      // 单个页面 SSR 会扇出多次中枢取数，整套 E2E 共用本机出口 IP；沿用生产
      // 300/min 会把正常页面加载误判成 429。路由级限流仍保留，专门限流用例不受影响。
      NAVHUB_RATE_LIMIT_MAX: '10000',
      NAVHUB_INTERNAL_TOKEN: 'navhub-e2e-internal-token-0123456789',
      // 审核上架/安装会同步重建向量索引。CI 冷启动没有模型缓存，首次
      // embedding 要从 hf-mirror 下载 ~24MB 模型（本地实测 9s，CI 更慢），
      // 足以把 15s/30s 的 UI 断言拖成超时且随网络抖动时绿时红。
      // E2E 不验证语义排序（search.spec 只测意图微部件），关掉后走关键词
      // 检索，安装/审核路径与状态机完全一致。
      NAVHUB_EMBEDDING_ENABLED: '0',
      /*
       * 2026-11-22：关掉后台定时任务。
       *
       * plugin_url_health 启动时会探活几十个外部检索 URL（ScienceDirect / CNKI /
       * 芒果TV…），实测单个任务就要 24–34 秒，403/超时还会重试；叠加 Next 16
       * turbopack 首次编译，webServer 轻松超过 120s 超时，E2E 根本起不来。
       * 这类巡检对 E2E 断言毫无价值（不验证外网站点可达性），只做事件记录。
       */
      NAVHUB_JOBS_ENABLED: '0',
      /*
       * 2026-11-28：关掉中枢读的 Next Data Cache（置 0 = 每次实时读，见
       * `apps/web-overlay/src/lib/github.ts:62` `revalidateFromEnv` 的既定语义：
       * 0 表示禁用缓存，回到「后台改完立即生效」的旧行为）。
       *
       * 为什么 E2E 必须关：E2E 造数走**中枢直写**（`PUT /api/storage`，见
       * `e2e/first-visit-module-toggle.spec.ts` 与 `e2e/videos-smoke.spec.ts:67-80`），
       * 这条路径**不经过** Web 侧的 `revalidateTag`——Web 侧共 9 处调用
       * （`app/api/hub/[...path]/route.ts:313`、`app/api/site/route.ts:139`、
       * `app/api/revalidate/route.ts:43`、`lib/github.ts:320/:332/:333/:341/:362/:370/:372`），
       * 全是 Web 自己的写路径，都要管理员会话才走得到；中枢侧
       * `apps/api/src/**` 里 `revalidateTag|revalidatePath` 实测命中 0。
       * 于是写进去的值要等一个 60s 缓存窗口才可见、还原也一样——「写→断言→还原」
       * 会跨 spec 泄漏状态（AC-1.6b 实测踩到）。
       *
       * 为什么不是「为了让测试变绿而放宽」：
       *   ① E2E 验的是「用户看到什么」，不是「缓存多久生效」；缓存 TTL 的语义
       *      已由 `apps/web-overlay/test/storage-revalidate-env.test.ts` 的 5 条单测
       *      锁死（含 `0 = 显式禁用缓存`、脏值回退 60），这里不重复验。
       *   ② `e2e/` 里没有 spec 依赖缓存行为：grep `revalidate|Data ?Cache` 的 8 处命中
       *      全部是 `first-visit-module-toggle.spec.ts` 自己的说明注释，无功能性引用。
       *   ③ 本行只作用于 Playwright 起的 webServer 进程，不影响生产、不影响 `pnpm dev`。
       */
      NAVHUB_STORAGE_REVALIDATE_S: '0',
    },
  },
});
