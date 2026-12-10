import { defineConfig, devices } from '@playwright/test';
import { E2E_DB_PATH } from './e2e/global-setup';
import { randomUUID } from 'node:crypto';

/**
 * 端口可覆盖（与本机常驻的开发服务器错开）：
 *   NAVHUB_WEB_PORT=3100 NAVHUB_API_PORT=8790 pnpm test:e2e
 * 默认仍是 3000 / 8787，与 CI 和日常开发一致。
 * `PLAYWRIGHT_TEST_BASE_URL` 仍可整体覆盖被测地址（webServer 也随之使用它）。
 */
const isCI = Boolean(process.env.CI);
/**
 * 响应式矩阵分层（与 e2e/responsive-matrix.spec.ts 头注释的既定设计对齐）：
 * - test-responsive-pr 作业经 run-responsive.mjs 显式设 RESPONSIVE_TIER=pr；
 * - responsive-nightly 每日显式设 nightly 跑全 6 档；
 * - test-e2e 主门禁不设该变量——此前因此把 6 档全量（492 条）塞进主门禁，
 *   与两个专用作业重复跑，是分片 30 分钟超时的最大单项来源。
 * CI 且未显式指定档位时默认 pr 档：主门禁只跑 390/1366（矩阵设计中的
 * PR 档），其余 4 档仍由 nightly 每日全量覆盖，用例与断言一条不少。
 */
const explicitResponsiveTier = (process.env.RESPONSIVE_TIER || '').toLowerCase();
if (isCI && !explicitResponsiveTier) {
  process.env.RESPONSIVE_TIER = 'pr';
}
/**
 * 生产构建模式（2026-12-05 E2E 提速线）：CI 主门禁改跑生产构建，
 * 消除 dev 模式每条路由首访的 turbopack 冷编译（分片超时的大头）。
 * 显式设了响应式档位的作业（responsive-pr / nightly）保持 dev 模式
 * 不变——它们已有各自的超时预算与绿灯基线，不随本次提速一起动。
 * DIY CI 已显式 NAVHUB_E2E_PROD=1，行为不变。
 */
const isProdE2E =
  process.env.NAVHUB_E2E_PROD === '1' || (isCI && !explicitResponsiveTier);
const WEB_PORT = Number(process.env.NAVHUB_WEB_PORT || 3000);
const API_PORT = Number(process.env.NAVHUB_API_PORT || 8787);
const BASE_URL =
  process.env.PLAYWRIGHT_BASE_URL ||
  process.env.PLAYWRIGHT_TEST_BASE_URL ||
  `http://${isProdE2E ? '127.0.0.1' : 'localhost'}:${WEB_PORT}`;

/**
 * E2E admin 口令（SEC-02）：只从环境注入（CI secret / 本地 env），仓库不写死任何可用口令。
 * 未提供时每轮生成一次随机口令并写回 process.env：服务端播种（e2eServerEnv）与
 * 用例进程（worker 继承 runner env）共用同一值；E2E 库每轮重建，口令随库一起销毁。
 * 曾硬编码的字面量已泄露——生产侧如曾复用该值，须由用户轮换（见 PR 正文）。
 */
const e2eAdminPassword = process.env.NAVHUB_E2E_ADMIN_PASSWORD?.trim() || randomUUID();
process.env.NAVHUB_E2E_ADMIN_PASSWORD = e2eAdminPassword;

/**
 * E2E 内部 token 与认证密钥（SEC-24）：只从环境注入；未提供时每轮生成一次随机值
 * 并写回 process.env（与 admin 口令同款做法）：服务端播种（e2eServerEnv）与
 * 用例进程（worker 继承 runner env）共用同一值。AUTH_SECRET 与 BETTER_AUTH_SECRET
 * 共用同一值（两边必须一致）。仓库不写死任何可用值；曾硬编码的字面量已泄露——
 * 生产侧如曾复用该值，须由用户轮换。
 */
const e2eInternalToken = process.env.NAVHUB_INTERNAL_TOKEN?.trim() || randomUUID();
process.env.NAVHUB_INTERNAL_TOKEN ??= e2eInternalToken;
const e2eAuthSecret = process.env.NAVHUB_E2E_AUTH_SECRET?.trim() || randomUUID();
process.env.NAVHUB_E2E_AUTH_SECRET ??= e2eAuthSecret;

/**
 * E2E 缓存再验证密钥（2026-12-09 门槛①）：E2E 造数走中枢直写
 * （PUT /api/storage），不经 Web 写路径的 revalidateTag；首页
 * 'use cache' 60s 窗口 + 再生成耗时会顶穿播种 45s 自证预算
 * （CI 分片 4/4 实证）。生产口径里中枢写库完成后由
 * /api/revalidate 主动失效（见该路由头注释），E2E 播种按同一
 * 口径在写后调用它。密钥每轮随机生成、只注入 Playwright 起的
 * 服务端与用例进程，仓库不写死可用值。
 */
const e2eRevalidateSecret = process.env.NAVHUB_REVALIDATE_SECRET?.trim() || randomUUID();
process.env.NAVHUB_REVALIDATE_SECRET ??= e2eRevalidateSecret;

/**
 * E2E 全栈进程 env（dev / prod 两条起栈路径共用，语义必须一致，
 * 否则「prod 跑绿」证明不了「dev 语义没变」）。
 */
const e2eServerEnv = {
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
  NAVHUB_INTERNAL_TOKEN: e2eInternalToken,
  // 生产守卫（auth.config.ts）：next start 缺 AUTH_SECRET 时每请求 500
  // （ci.yml ISR 预览作业同款注释）。E2E 专用一次性测试密钥（每轮随机生成，
  // 见文件头 e2eAuthSecret），只作用于 Playwright 起的进程；dev 模式此前靠
  // 开发回退密钥，显式给值后两模式一致。
  AUTH_SECRET: e2eAuthSecret,
  BETTER_AUTH_SECRET: e2eAuthSecret,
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
  // 中枢直写播种后经 /api/revalidate 主动失效首页缓存（见文件头
  // e2eRevalidateSecret 注释）；只作用于 Playwright 起的服务端。
  NAVHUB_REVALIDATE_SECRET: e2eRevalidateSecret,
  // 关闭导航分片自愈派生（见 apps/api/src/storage.ts ensureNavigationShardsFresh 注释）：
  // 并行写站点递增 data_version 会让派生反复覆盖测试播种，首页数据中途漂移
  NAVHUB_E2E_DISABLE_NAV_DERIVE: '1',
  // E2E admin 播种（fix/admin-seed-e2e-1205）：空库无 admin 账号时管理后台登录恒 401。
  // 口令只从环境注入（见文件顶部 e2eAdminPassword；CI secret / 本地 env，未提供时
  // 每轮随机生成），仓库不写死任何可用口令；播种模块生产默认关（见 apps/api/src/admin-seed.ts）。
  // 登录页一键进入旁路已删除（SEC-02：旁路须把口令打进客户端包）；E2E 管理员登录
  // 改走正常密码表单（e2e/helpers.ts signInAsAdmin），口令只在用例进程内填写、不进包。
  NAVHUB_E2E_ADMIN_SEED: '1',
  NAVHUB_E2E_ADMIN_PASSWORD: e2eAdminPassword,
  // CI runner 内存有限（4 workers Chromium + Next + API 同机）：round10
  // E2E 分片 4/4 实证 Next prod 服务在后段被静默杀死（18:05:14 后无日志、
  // 18:13 用例 ERR_CONNECTION_REFUSED），连带 @touch 收敛与还原轮询假红。
  // 给服务端 Node 进程封堆上限，让 GC 提前回收而不是涨到被 OOM killer 选中；
  // 只作用于 Playwright 起的服务端进程，不影响生产与本地 dev。
  NODE_OPTIONS: '--max-old-space-size=2048',
};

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
  // 全局超时 90s：60s 实测误杀 revealHomeSections 等内部等待（其
  // deadline 须小于用例预算，见 helpers）；长预算用例各自 setTimeout
  // round25：90s→60s。revealHomeSections 默认 deadline 同步 40s→25s，
  // 种子收敛轮询 120s→45s（正常收敛远快于此，超限即真失败、早报
  // 真因）；失败尝试燃烧从 180s（90×2）降到 120s。显式 setTimeout
  // 的长用例（120–240s）不受影响。
  timeout: 60_000,
  expect: {
    // 15s→10s（round23）：失败尝试的 expect 燃烧是分片超时的大头；
    // 需要更长等待的断言都显式传了 timeout，不受此默认影响。
    timeout: 10_000,
  },
  forbidOnly: isCI,
  // CI 重试 1 次（原 2 次）：分片 1/2 两轮撞 30 分钟超时（run 47507838498 /
  // 47521554156），失败用例三跑的时间成本是超时大头；1 次重试仍吸收单次 flake。
  retries: isCI ? 1 : 0,
  // SQLite 已是 WAL + busy_timeout=10s（packages/store/src/driver.ts），
  // 并发写排队而非报错。本地 worker 1，避免与常驻开发栈抢 CPU 造成假红。
  // NAVHUB_E2E_WORKERS 可覆盖（量测与排障用）。
  // CI worker 4 + fullyParallel：文件级串行时长文件（responsive 48 组、
  // diy 系列）整段压在一个 worker 上形成长尾，两分片连环 30 分钟超时
  // （workers 3/4/6 均实测）。fullyParallel 按用例分发到空闲 worker，
  // 长尾被摊平；同文件共享状态的用例靠 describe.serial/唯一造数隔离，
  // 播种类 beforeAll 幂等重写。四分片已落地（ci.yml test-e2e matrix [1,2,3,4]，
  // job 超时 45 分钟为临时放宽，待分片稳定跑完后评估回切 30 分钟）。
  // 2026-12-07 round13：4 分片下分片 1/2/3 仍撞 45 分钟上限（服务存活、
  // 纯量×单例耗时超限）。扩片需 workflow 令牌（待 William 提交），先把
  // CI workers 4→6 提并行度；内存压力由 e2e-prod-server 看门狗重启兜底。
  // round21：6 workers 分片仍差数例撞 45 分钟上限（服务全程存活、纯
  // 吞吐不足）→ 8 workers（用例以等待为主，4 vCPU 超订可接受；监督
  // 进程兜底内存压力下的服务死亡）。扩片（4→8）落地后应回落评估。
  // round23：8 workers 实测更差（进度标记 382 < 6 workers 的 399，
  // CPU 超订互抢）→ 回 6 workers；expect 默认超时 15s→10s 削减
  // 失败尝试燃烧（单例 90s 不动：60s 曾误杀内部等待，见上）。
  // 扩片仍是正解（待 workflow 令牌），此为令牌到前最优组合。
  // DIY 专项（diy-layout-e2e.yml 单独跑 diy-layout.spec.ts）：RGL
  // 拖拽对 CPU 争抢极敏感，6 workers 并行时缩放拖拽连环落空
  // （round21/23/24 实证；本地单 worker 2.2 用例 45.8s 通过）。
  // 按 argv 识别 DIY 专项运行，workers 压到 2 保拖拽可靠性；
  // 主 E2E 分片不含该参数字面量，不受影响。
  // round29：6 workers 下 next-server 仍被 OOM 杀且监督重拉窗口连环
  // 假红（分片 2/4 完成但 30 红，REFUSED+基线恢复超时）。回 4 workers
  // 降内存压力（60s 单例超时+expect 10s 已削燃烧，吞吐靠这两项补）；
  // 扩片落地后再评估回升。
  workers: Number(
    process.env.NAVHUB_E2E_WORKERS ||
      (process.argv.some((a) => a.includes('diy-layout')) ? 2 : isCI ? 4 : 1),
  ),
  fullyParallel: isCI,
  reporter: isCI
    ? [['list'], ['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'on-failure' }]],
  use: {
    baseURL: BASE_URL,
    acceptDownloads: true,
    // CI 失败自动留存完整 Trace（DOM 快照、鼠标轨迹、控制台日志、网络请求）
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'off', // CI 4 核下全程录像编码吃 CPU（分片超时实证）；失败证据靠截图+重试 trace
    actionTimeout: 10_000,
    // 导航超时独立封顶 30s（round25）：goto 挂起不再烧满单例预算
    navigationTimeout: 30_000,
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
        // 生产构建全栈（scripts/e2e-prod-server.mjs）：重置 E2E 库 →
        // 缺构建则先构建 → 中枢 API + next start。与 dev 路径同 env、
        // 同 DB 隔离，断言面不变；消除 dev 冷编译成本（提速线主杠杆）。
        command: 'node scripts/e2e-prod-server.mjs',
        url: BASE_URL,
        // 必须独占启动（同 dev 路径）：复用已存在的服务器会让用例
        // 写回别的库。DIY CI 此前 reuseExistingServer=!isCI 在 CI 下
        // 本就是 false，行为不变。
        reuseExistingServer: false,
        // 含一次生产构建的时间（CI 约 3-4 分钟），上限给足；
        // 已有构建产物时（DIY CI / 本地复跑）跳过构建、秒级就绪。
        timeout: Number(process.env.NAVHUB_E2E_SERVER_TIMEOUT || 900_000),
        env: e2eServerEnv,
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
    env: e2eServerEnv,
  },
});
