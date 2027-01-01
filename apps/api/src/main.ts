/**
 * 服务入口。
 *
 * 为什么不直接在 server.ts 里判断 import.meta.url 来启动：
 *   Windows 上 process.argv[1] 的盘符大小写与斜杠形式与 import.meta.url 不一定一致，
 *   这种"是否作为主模块运行"的判断在跨平台时很脆，曾经导致直接运行 server.ts 时
 *   **静默退出且没有任何输出**（比报错更难排查）。
 *   因此把启动逻辑放在独立入口，导入即启动，不依赖任何主模块判断。
 */
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.ts";
import { createContext } from "./context.ts";
import { buildServer } from "./server.ts";
import { registerCompression } from "./http-compression.ts";
import { JobRunner, MAX_JOB_ATTEMPTS } from "./jobs.ts";
import { migrateLegacyAuditQueue, requeueShutdownCancelledAuditJobs } from "./audit-queue-service.ts";
import { sendWebhookAlert, validateAlertWebhookUrl, ALERT_DEDUPE_WINDOW_MS } from "./alerts.ts";
import { createStoreAlertDeduper } from "./alert-dedupe.ts";
import { reconcileVideoCatalogOnBoot } from "./video-catalog-boot.ts";
import { ensureNavigationShardsFresh } from "./storage.ts";
import { resolveSceneSummaries } from "./scene-resolve.ts";
import { bootLog, runPostListenBoot, waitForBackground } from "./boot.ts";

// 本地/容器启动时加载仓库根目录的 .env（Node 原生能力，零依赖）。
// 注意：dev-all 以 apps/api 为 CWD 启动，默认的 loadEnvFile() 会找 apps/api/.env，
// 因此这里显式指向 ../../../.env；文件不存在则回退进程环境变量。
const loadEnvFile = (process as unknown as { loadEnvFile?: (path?: string) => void }).loadEnvFile;
try {
  loadEnvFile?.(fileURLToPath(new URL("../../../.env", import.meta.url)));
} catch {
  try {
    loadEnvFile?.();
  } catch {
    // 没有 .env 文件：使用进程环境变量
  }
}

const config = loadConfig();
const createContextStartedAt = Date.now();
const ctx = await createContext(config);
bootLog("create-context", createContextStartedAt);
const buildServerStartedAt = Date.now();
const app = await buildServer(ctx);
bootLog("build-server", buildServerStartedAt);
// 响应压缩：必须早于 listen()（Fastify 在 ready 时固化钩子链）。
// 见 http-compression.ts 的文件头——插件列表单次响应 1.16MB，默认部署没有反代压缩。
registerCompression(app);

// 任务 Runner：定时健康巡检 / 元数据刷新 / 热度重算 / 索引重建。
// 默认开启（单实例锁保证多副本只有一个在跑）；NAVHUB_JOBS_ENABLED=0 关闭。
const jobsEnabled = process.env.NAVHUB_JOBS_ENABLED !== "0" && process.env.NAVHUB_JOBS_ENABLED !== "false";
// 任务告警接线：配置了 NAVHUB_ALERT_WEBHOOK 时，任务重试耗尽会额外投递一条 webhook
// （Runner 内已保证"只在重试耗尽时触发一次"，不会变成每次失败都喊的告警风暴）。
// fire-and-forget：投递失败只返回 false，不影响任务流。
// 去重走 system_states（多副本轮换时同一故障不会每个副本各喊一遍）。
const alertDeduper = createStoreAlertDeduper(ctx.repo, ALERT_DEDUPE_WINDOW_MS);
// 2026-12-05 R70：启动时校验告警 webhook（协议 + 拒绝 169.254/16 除非显式声明
// NAVHUB_ALERT_WEBHOOK_ALLOW_LINK_LOCAL=1）。只警告不阻断启动：告警通道坏了
// 不能把整个服务拖下水；无效 URL 在每次发送时仍会被 sendWebhookAlert 拒绝。
if (config.alertWebhook) {
  const checked = validateAlertWebhookUrl(config.alertWebhook, {
    allowLinkLocal: process.env.NAVHUB_ALERT_WEBHOOK_ALLOW_LINK_LOCAL === "1",
  });
  if (!checked.ok) {
    console.warn("[navhub-alert] NAVHUB_ALERT_WEBHOOK 未通过校验，任务告警投递将被拒绝", { reason: checked.reason });
  }
}
// P14-B：审计队列存量迁移与停机续跑清扫，必须在 Runner 开始认领之前完成。
// 迁移失败不阻断启动（旧文件留底、下次启动重试），但要大声记日志——
// 静默失败会让未终态审计任务无声消失。
// 冷启动异步化（2026-12-23）：本函数在 listen 后的后台串行链里执行
// （见文件下方 runPostListenBoot），不再阻塞 readiness；顺序不变。
async function runAuditMigration(): Promise<void> {
  try {
    const migrated = await migrateLegacyAuditQueue(ctx.repo);
    if (migrated.renamedTo) {
      console.info("[navhub-audit] 旧文件队列已迁移", migrated);
    }
    const requeued = await requeueShutdownCancelledAuditJobs(ctx.repo);
    if (requeued > 0) {
      console.info(`[navhub-audit] 停机中止的审计任务已重新排队续跑：${requeued} 个`);
    }
  } catch (err) {
    console.error("[navhub-audit] 审计队列迁移/清扫失败，旧文件保留待下次启动重试", err);
  }
}

// P14-C2：订阅源 Blob 存量迁移（system_states['plugins:taps'] → plugin_taps 表）。
// 失败不阻断启动：Blob 留底，仓储首访还会再迁（ensurePluginTapsMigrated）。
// 同 audit：listen 后后台串行链执行。
async function runTapsMigration(): Promise<void> {
  try {
    const tapMigration = await ctx.repo.migratePluginTapsBlob();
    if (tapMigration.backupKey) {
      console.info("[navhub-taps] 订阅源 Blob 已迁入 plugin_taps 表", tapMigration);
    }
  } catch (err) {
    console.error("[navhub-taps] 订阅源存量迁移失败，Blob 保留待首访重试", err);
  }
}

const runner = jobsEnabled
  ? new JobRunner(ctx, {
      onAlert: config.alertWebhook
        ? (message, detail) => { void sendWebhookAlert(config.alertWebhook!, message, detail, config.alertTimeoutMs, alertDeduper); }
        : undefined,
    })
  : null;

// 启动对账（影子表自愈）：见 video-catalog-boot.ts 头注释。fire-and-forget，
// 绝不阻断/拖慢启动；NAVHUB_VIDEO_CATALOG_RECONCILE_ON_BOOT=0 可关闭。
if (process.env.NAVHUB_VIDEO_CATALOG_RECONCILE_ON_BOOT !== "0") {
  void reconcileVideoCatalogOnBoot(ctx, (line) => console.info(line));
}
// 导航分片启动预热与自愈：确保首次 SSR 请求即命中最新 data_version 分片，不再回落 2MB 整包读
void ensureNavigationShardsFresh(ctx);

// DS-11：裸机启动也要收敛分类树。种子唯一自动入口本是
// docker/entrypoint.sh（NAVHUB_SEED_ON_START=1 时跑全量 seed-main.ts）；
// 裸机 main.ts 启动全程不跑种子，新库 categories 为空直到手动 seed。
// 只跑 seedCategoryRegistry（幂等收敛：搬叶 + 删陈根），不跑全量 runSeed
// （143 站 + 向量化太重，不属于启动路径）。Docker 下 entrypoint 的全量
// seed 已含同一收敛（seed.ts:382），这里重跑一次是无改动的 no-op。
// 失败只告警、不阻断启动（与 entrypoint 同口径）；NAVHUB_SEED_ON_START=0
// 可关闭。启动期并发写若撞锁会进告警分支，分类树可稍后手动 seed。
// 同 audit：listen 后后台串行链执行，Runner 在其后启动。
async function runSeedCategoryRegistry(): Promise<void> {
  if (process.env.NAVHUB_SEED_ON_START !== "0") {
    await ctx.repo.seedCategoryRegistry().then(
      (r) => {
        if (r.moved > 0 || r.removedRoots.length > 0) {
          console.info(
            `[navhub] 启动分类树收敛：搬叶 ${r.moved} 片、删陈根 ${r.removedRoots.length} 个`,
          );
        }
        // 父级分叉只报告不自动搬（人工父级归人管）；非空必须可见，
        // 否则 sitemap 分片/面包屑与注册表不一致只能靠人工 curl 发现。
        if (r.parentForks.length > 0) {
          console.warn(
            `[navhub] 分类父级分叉 ${r.parentForks.length} 片（库内父级≠注册表父级，未自动搬）：` +
              r.parentForks.map((f) => `${f.slug}(库:${f.dbParent}≠注册表:${f.registryParent})`).join("、"),
          );
        }
      },
      (err) => {
        console.warn(
          "[navhub] 启动分类树收敛失败，继续启动（分类树可能为空，请手动跑 pnpm seed）：",
          err,
        );
      },
    );
  }
}

// listen 后后台串行链（audit→taps→seed→Runner 启动）的 promise，
// listen 后赋值；停机时先等它 settle（带超时）再关 app/ctx，避免
// 迁移/seed 写库中途被关连接。shuttingDown 防止链在停机后才启动 Runner。
let backgroundChain: Promise<void> | null = null;
let shuttingDown = false;

// 优雅停机：等后台链、停 Runner、等 in-flight 轮次、关服务与上下文后退出
const shutdown = async (signal: string) => {
  shuttingDown = true;
  app.log.info({ signal }, "正在关闭");
  await waitForBackground(backgroundChain, 30_000);
  try {
    runner?.stop();
    // 优雅停机：等 in-flight 任务轮次完成再关连接（最多 30s）
    await runner?.drain(30_000);
  } catch { /* 尽力而为 */ }
  try { await app.close(); await ctx.close(); } catch { /* 尽力而为 */ }
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

const listenStartedAt = Date.now();
await app.listen({ port: config.port, host: config.host });
bootLog("listen", listenStartedAt);

// 冷启动异步化：audit/taps/seed/Runner 启动移到 listen 后后台串行链，
// health/ready 先 200，不再被迁移与分类收敛拖到 readiness 超时。
// 顺序与失败语义与原启动路径一致（失败只记日志、Runner 最后启动）。
// listen 期间已收到停机信号则不再 kick 后台链，避免关停后又启动迁移/seed。
backgroundChain = shuttingDown ? null : runPostListenBoot({
  audit: runAuditMigration,
  taps: runTapsMigration,
  seed: runSeedCategoryRegistry,
  startRunner: () => {
    // 分类注册表已收敛后再启动调度器，避免 taxonomy_audit 与播种并发写分类树；
    // 停机已开始则不再启动（shutdown 正在等本链 settle）。
    if (!shuttingDown && runner) runner.start();
  },
  onStepError: (step, err) => {
    console.error(`[navhub-boot] 后台启动链 ${step} 步失败（不阻断服务）`, err);
  },
});

// 场景包摘要启动预热：24 个场景 × 三步 × 检索词首次展开约 6–12s（SQLite 冷缓存），
// 而 web 页面取数有 10s 超时。listen 后再异步预热，首个访问和预热共用同一个
// in-flight Promise，不会重复展开；NAVHUB_SCENES_WARM_ON_BOOT=0 可关闭。
if (process.env.NAVHUB_SCENES_WARM_ON_BOOT !== "0") {
  const warmStartedAt = Date.now();
  void resolveSceneSummaries(ctx, { forceRefresh: true })
    .then(() => {
      console.info(`[navhub] 场景包预热完成：${Date.now() - warmStartedAt}ms`);
    })
    .catch((err) => {
      console.warn("[navhub] 场景包预热失败（不影响启动，首次请求会重试）：", err);
    });
}

// 启动横幅：把"能不能用 AI"这类关键信息直接打出来，便于排障
console.info("=".repeat(64));
console.info("58q8已启动");
console.info("  监听    http://" + config.host + ":" + config.port);
console.info("  模式    " + config.mode);
console.info("  语义检索 " + (ctx.capabilities.semantic ? "可用" : "不可用"));
console.info("  全文检索 " + (ctx.capabilities.fts ? "可用" : "不可用"));
console.info("  LLM 富化 " + (ctx.capabilities.llm ? "可用" : "不可用（降级为启发式）"));
console.info("  任务队列 " + (runner ? "后台启动中（audit/taps/seed 后启动，" + Math.round(runner.interval / 1000) + "s 轮询，单实例锁；失败指数退避重试 " + MAX_JOB_ATTEMPTS + " 次）" : "已关闭（NAVHUB_JOBS_ENABLED=0）"));
console.info("  任务告警 " + (config.alertWebhook ? "webhook 已配置" : "未配置（仅 console.error）"));
// 身份签名默认关闭，且关掉之后没有任何提示：收藏/历史/画像/私有草稿这些
// 「按身份隔离」的数据，实际隔离强度只是一个可自报的字符串。横幅把它显式化。
console.info(
  "  身份签名 " +
    (config.identitySecret
      ? "已启用（带 userId/anonId 的请求必须携带 x-navhub-identity-signature）"
      : "未启用（NAVHUB_IDENTITY_SECRET 为空 → 任何请求可自称任意身份）"),
);
for (const n of ctx.capabilities.notes) console.info("  · " + n);
console.info("=".repeat(64));
