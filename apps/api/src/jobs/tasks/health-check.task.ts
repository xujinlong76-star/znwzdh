/**
 * 可用性巡检任务（health_check）。
 *
 * 职责：
 * 1. 批量安全探测站点连通性与 HTTP 状态；
 * 2. 识别软 404 与域名停靠；
 * 3. 统计连续失败判定 broken 状态，避免抖动误杀；
 * 4. 协作式限时退出（run.shouldStop()）与顺延。
 */

import { auditPageHealth, BOT_BLOCKED_ERROR_PREFIX, classifyCorporateTerminalRedirect, classifyProbeStatus, classifyShutdownRedirect } from "@navhub/core";
import type { DnsResolverLike } from "@navhub/ai";
import type { AppContext } from "../../context.ts";
import {
  HEALTH_FAIL_THRESHOLD,
  shouldMarkBroken,
  type JobRunHandle,
  type PatrolSelection,
} from "../../jobs.ts";

type SiteRow = Awaited<ReturnType<AppContext["repo"]["listSites"]>>[number];

/**
 * 第二层重试用的桌面浏览器请求头（U-13 分层探活）。
 *
 * 第一层用 NavHubBot UA 被 WAF/风控拦截（403/429/503）时，再发一次桌面 Chrome
 * 口径的请求：很多站只拦机器人 UA、不拦浏览器。本层只换请求头、不伪装其它
 * 身份（不带 Cookie、不登录、不绕过认证），且只对 blocked/server-error 状态
 * 重试一次；两层都被拒时记 bot-blocked verdict、不判死链（见下）。
 */
export const DESKTOP_RETRY_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * 巡检专用抓取超时（阶段3a 误伤修复）。
 *
 * 全局 NAVHUB_FETCH_TIMEOUT_MS 默认 10s 对慢站/境外站过严：实测 246 条超时里
 * consecutive_failures>=3 仅 1 条，绝大多数是一次性抖动。巡检单独放宽到 15s，
 * 不改全局默认、不影响其它抓取路径；软预算/并发窗仍在，单站变慢不会拖垮整轮。
 * 环境变量可覆盖，沿用仓内 NAVHUB_HEALTH_* 的 env 模式。
 */
export const HEALTH_FETCH_TIMEOUT_MS = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_FETCH_TIMEOUT_MS ?? 15_000);
  return Number.isFinite(raw) && raw >= 1_000 ? Math.floor(raw) : 15_000;
})();

export const DESKTOP_RETRY_HEADERS: Record<string, string> = {
  "User-Agent": DESKTOP_RETRY_USER_AGENT,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
};

/**
 * BOT_BLOCKED 前缀与识别函数由 @navhub/core 的 probe-policy 导出（探活判定的
 * 唯一事实源）；这里再导出一次，只为兼容既有测试的导入路径。
 */
export { BOT_BLOCKED_ERROR_PREFIX, isBotBlockedHealthRecord } from "@navhub/core";

/**
 * 第一层状态码是否值得发第二层（桌面 UA）重试。
 *
 * 判定复用 probe-policy 的唯一事实源，不自造第二套分类：只有 blocked
 * （401/403/405/412/418/429，WAF/风控）与 server-error（5xx，常是
 * Cloudflare 的 503 挑战页）才重试——这两类都是“服务端活着、但这一层
 * 不让过”。dead（404/410/451）与其它 4xx 不重试：页面确定不存在或请求
 * 本身被拒，换 UA 也不会变。
 */
export function needsDesktopRetry(status: number): boolean {
  const outcome = classifyProbeStatus(status);
  return outcome?.kind === "blocked" || outcome?.kind === "server-error";
}

/**
 * 本次失败是否足以把站点标为 broken。
 *
 * 读持久计数，不再现扫 health_checks：连续失败计数已持久化在
 * `sites.consecutive_failures`（与 updateSiteHealth 的 health 写回 +
 * lastCheckedAt 同一次写入、同一事务可见；03 §3.3，W1 §13 第 2 条 verdict ①）。
 * 本函数在 updateSiteHealth 写本次结果之前调（只在本次失败时调），所以读到
 * 的是上一次巡检结束后的计数，本次失败再 +1 后与阈值比较。
 *
 * bot-blocked 行在写入时已把计数清零（打断链，见 updateSiteHealth），
 * 这里无需再扫历史识别 BOT_BLOCKED 前缀；永久 WAF 站因此永远到不了阈值，
 * 与旧实现的行为一致（2026-10-18 事故：kubernetes.io / figma.com / npmjs.com）。
 *
 * 阈值取 HEALTH_FAIL_THRESHOLD，其默认值就是 core 的
 * CONSECUTIVE_FAILURES_THRESHOLD（= 2，03 §3.3 已裁决）；环境变量
 * NAVHUB_HEALTH_FAIL_THRESHOLD 仍可临时覆盖（§11 风险 5 的回退：阈值 2→3）。
 */
export async function shouldBreak(ctx: AppContext, siteId: string): Promise<boolean> {
  try {
    const previous = await ctx.repo.getConsecutiveFailures(siteId);
    return shouldMarkBroken(false, previous, HEALTH_FAIL_THRESHOLD);
  } catch {
    // 查不到计数（新库/表缺失/列未迁移）时保守处理：不标 broken，等下一轮
    return false;
  }
}

/**
 * 死链提案生命周期与巡检转态同步（P1-2 线C）：
 *  - 首次转 broken（willBreak 且原状态非 broken）→ 入队 site_self_healing
 *    生成修复提案（转态触发，提案当天就绪，不等每日 sweep）；
 *  - broken 站巡检恢复（healthy）→ 活跃提案置 expired（不留僵尸提案）。
 * 入队/失效都是提案层的尽力而为动作：失败只告警不阻断巡检——每日 sweep
 * 兜底补生成，任务侧执行时也会对非 broken 站做 expire。
 */
async function syncHealingProposalLifecycle(
  ctx: AppContext,
  site: SiteRow,
  healthy: boolean,
  willBreak: boolean,
): Promise<void> {
  try {
    if (healthy && site.status === "broken") {
      await ctx.repo.expireHealingProposalsForSite(site.id);
    } else if (!healthy && willBreak && site.status !== "broken") {
      await ctx.repo.enqueueJob("site_self_healing", { siteId: site.id });
    }
  } catch (err) {
    console.warn("[navhub-job] 死链提案生命周期同步失败（sweep 兜底）", {
      siteId: site.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface HealthCheckOptions {
  /**
   * 启用巡检专用 DNS（B 方案）：用 8.8.8.8 解析器 + 金丝雀自检。
   * 仅 JobRunner 的 health_check 任务传入；其它调用方不传时保持旧行为
   * （系统解析器、无金丝雀），已有测试不受影响。
   */
  patrolDns?: boolean;
  /** 注入的解析器（测试用；传入时优先于 patrolDns 创建的真实解析器）。 */
  dnsResolver?: DnsResolverLike;
  /** 注入的系统回退解析器（测试用；专用解析器金丝雀失败时回退到它再过金丝雀）。 */
  systemResolver?: DnsResolverLike;
}

/**
 * 站点健康巡检任务：按配额挑站探活，写巡检结果并标 broken；金丝雀失败时整轮直接失败不探活。
 * @param ctx 应用上下文
 * @param payload 目标站点或数量上限
 * @param run 执行句柄
 * @param getTargets 巡检目标选择器
 * @param options 巡检专用 DNS 配置
 */
export async function handleHealthCheck(
  ctx: AppContext,
  payload: { siteId?: string; limit?: number },
  run: JobRunHandle,
  getTargets: (limit: number) => Promise<PatrolSelection>,
  options: HealthCheckOptions = {},
): Promise<void> {
  const {
    guardedFetch,
    createExternalDnsResolver,
    createSystemDnsResolver,
    verifyPatrolDnsResolver,
    isDnsResolverFailure,
    isTlsHandshakeReset,
    PATROL_DNS_TIMEOUT_MS,
  } = await import("@navhub/ai");
  // B 方案：巡检专用 DNS（8.8.8.8）+ 金丝雀自检。仅 JobRunner 传入
  // patrolDns/dnsResolver 时启用；不传时保持旧行为。
  let patrolResolver =
    options.dnsResolver ?? (options.patrolDns ? createExternalDnsResolver() : undefined);
  if (patrolResolver) {
    const canary = await verifyPatrolDnsResolver(patrolResolver);
    if (!canary.ok) {
      // 专用解析器不可达（如服务器网络拦截 8.8.8.8 UDP）时回退系统
      // 解析器再过金丝雀：系统解析器在 fake-IP 环境会解析到受保护
      // 网段、照样被金丝雀拦下；两路都不可信才整轮失败。
      const systemResolver = options.systemResolver ?? createSystemDnsResolver();
      const systemCanary = await verifyPatrolDnsResolver(systemResolver);
      if (!systemCanary.ok) {
        throw new Error(
          "健康巡检 DNS 金丝雀自检失败（专用解析器：" + canary.reason + "；系统解析器：" + systemCanary.reason + "），本轮直接失败，不探活、不标 broken",
        );
      }
      patrolResolver = systemResolver;
    }
  }
  // 阶段3a 误伤修复：巡检与采集(crawl-engine.ts makeDefaultCrawlFetch)同口径放行
  // 透明出口网关的 Fake-IP 合成段(198.18/15、2001:2::/48)。此前巡检未带此标志，
  // ssrf.ts:826 把公网域名经 fake-ip 解析出的合成地址判 blocked-ip，954 条健康站
  // 被误标 health_ok=0。该标志只豁免合成段，私网/环回/云元数据仍硬拦。
  // 超时与采集口径解耦：巡检放宽到 15s（见 HEALTH_FETCH_TIMEOUT_MS），不改全局默认。
  const fetchOpts = patrolResolver
    ? {
        ...ctx.config.fetch,
        dnsResolver: patrolResolver,
        dnsTimeoutMs: PATROL_DNS_TIMEOUT_MS,
        timeoutMs: HEALTH_FETCH_TIMEOUT_MS,
        allowBenchmarkNet: true,
      }
    : { ...ctx.config.fetch, timeoutMs: HEALTH_FETCH_TIMEOUT_MS, allowBenchmarkNet: true };
  // TLS 握手重置的复探口径：去掉注入解析器、走系统解析器路径新连一次。
  // 直连固定 IP 在 SNI 过滤下握手期被 RST 时，系统路径可能解析到不同
  // 出口 IP 或经系统代理绕开过滤；复探拿到真实结果就按真实结果判定，
  // 复探仍重置才归「未证实」（见下方跳过分支）。无注入解析器时两口径
  // 相同，复探退化为同口径新连接重试（瞬时 RST 同样可能自愈）。
  // 同样带 allowBenchmarkNet：复探若也走 fake-ip 出口，缺此标志会再次被
  // blocked-ip 误拦，与首探口径不一致（首探已放行、复探却失败）。
  const tlsFallbackOpts = { ...ctx.config.fetch, timeoutMs: HEALTH_FETCH_TIMEOUT_MS, allowBenchmarkNet: true };
  const limit = payload.limit ?? 50;
  let selection: PatrolSelection;
  if (payload.siteId) {
    // 单站点巡检：不走队列，配额与基数没有意义，显式置空而不是伪造。
    const one = await ctx.repo.getSite(payload.siteId);
    selection = {
      targets: one ? [one] : [],
      quota: { backfill: 0, refresh: 0 },
      picked: { backfill: 0, refresh: 0 },
      depth: { unchecked: 0, checked: 0 },
    };
  } else {
    selection = await getTargets(limit);
  }
  const targets = selection.targets.filter((s): s is SiteRow => Boolean(s));
  let ok = 0;
  let checked = 0;
  // U-13 可观测：两层都被拦截的站数 / 第二层救回来的站数（进 job 事件 meta）。
  let botBlocked = 0;
  let desktopRescued = 0;
  // B 方案：注入解析器本身失败/超时而跳过的站数（不写库、不记失败、不标 broken）。
  let dnsSkipped = 0;
  // TLS 握手重置（复探后仍重置）而跳过的站数：未证实，不写库、不记失败、
  // 不标 broken（2026-12-03 broken 峰值 351 的误判源头，见 ssrf.ts 分类）。
  let tlsUnverified = 0;

  /**
   * 抓取并发度（窗口大小）。
   *
   * 原实现是**串行**抓取：50 个站点 × 每次最长 fetch 超时 = 最坏数百秒，而任务预算
   * 只有 240s、单实例锁心跳 TTL 120s（见 DEFAULT_SCHEDULES / LOCK_HEARTBEAT），
   * 于是"一轮巡检跑不完"本身就成了常态（剩余顺延）。
   * 现在按窗口**并发抓取**、**落库仍串行**：
   *   - 抓取是 IO 密集，并发能近似线性缩短总时长（默认 6；NAVHUB_HEALTH_POOL 可调，钳在 1..16）；
   *   - 写必须串行：存储层是单写者（见 DbAccessGate），且 shouldBreak 要按站点读历史。
   * 协作式取消语义不变：每个窗口前后都检查 run.shouldStop()，到点后不再开新窗口。
   */
  const pool = (() => {
    const raw = Number(process.env.NAVHUB_HEALTH_POOL ?? 6);
    return Number.isFinite(raw) ? Math.min(16, Math.max(1, Math.floor(raw))) : 6;
  })();
  // 单轮软时间预算（默认 180s，留 60s 余量给落库收尾，防触达 240s 硬超时）
  const softBudgetMs = (() => {
    const raw = Number(process.env.NAVHUB_HEALTH_SOFT_BUDGET_MS ?? 180_000);
    return Number.isFinite(raw) && raw >= 5_000 ? Math.floor(raw) : 180_000;
  })();
  const patrolStartedAt = Date.now();

  // Phase C：按主机名轮转打散探测队列，避免同一并发窗口内集中轰炸同一域名触发 WAF/429
  const interleavedTargets = (() => {
    const buckets = new Map<string, typeof targets>();
    for (const s of targets) {
      let host = "unknown";
      try {
        host = new URL(s.url).hostname.toLowerCase();
      } catch {
        // 保留 fallback host
      }
      const list = buckets.get(host);
      if (list) list.push(s);
      else buckets.set(host, [s]);
    }
    const ordered: typeof targets = [];
    let progress = true;
    while (progress) {
      progress = false;
      for (const list of buckets.values()) {
        const next = list.shift();
        if (next) {
          ordered.push(next);
          progress = true;
        }
      }
    }
    return ordered;
  })();

  for (let i = 0; i < interleavedTargets.length; i += pool) {
    if (run.shouldStop()) break;
    if (Date.now() - patrolStartedAt >= softBudgetMs) break;
    const window = interleavedTargets.slice(i, i + pool);
    const fetched = await Promise.all(
      window.map(async (site) => {
        const startedAt = Date.now();
        try {
          let res;
          try {
            res = await guardedFetch(site!.url, fetchOpts);
          } catch (err) {
            // TLS 握手期连接重置：先走系统解析器路径复探一次。复探成功
            // 按真实结果走下方判定；复探仍重置（或其它错误）则把复探的
            // 错误带回判定层——重置类在落库层归未证实跳过，其它真实
            // 错误照旧记失败，不把真死站放过。
            if (!isTlsHandshakeReset(err)) throw err;
            res = await guardedFetch(site!.url, tlsFallbackOpts);
          }
          let layer1Status: number | null = null;
          let retried = false;
          let layer2Error: unknown = null;
          if (needsDesktopRetry(res.status)) {
            // 分层探活第 2 层：第一层被 WAF/风控拦下时，换桌面浏览器口径再试一次。
            // 只重试一次；第二层发不出去（超时/断连）时保留第一层结果，不把
            // “第二层没发出去”写成站点的错。
            layer1Status = res.status;
            retried = true;
            try {
              res = await guardedFetch(
                site!.url,
                fetchOpts,
                { headers: DESKTOP_RETRY_HEADERS },
              );
            } catch (err2) {
              layer2Error = err2;
            }
          }
          return {
            site: site!,
            res,
            error: null as unknown,
            elapsedMs: Date.now() - startedAt,
            layer1Status,
            retried,
            layer2Error,
          };
        } catch (err) {
          return {
            site: site!,
            res: null,
            error: err,
            elapsedMs: Date.now() - startedAt,
            layer1Status: null as number | null,
            retried: false,
            layer2Error: null as unknown,
          };
        }
      }),
    );

    for (const item of fetched) {
      const site = item.site;
      // B 方案：注入解析器本身失败/超时 → 跳过该站，不写库、不记失败、不标 broken；
      // 保持原状态，下一轮再试。blocked-ip 不走这里（那是解析成功后的正常拦截）。
      if (!item.res && patrolResolver && isDnsResolverFailure(item.error)) {
        dnsSkipped++;
        continue;
      }
      // TLS 握手重置且系统路径复探仍重置：未证实。跳过本轮判定——不写库、
      // 不计入连续失败链、不改站点状态，下一轮再试（同 dnsSkipped 口径）；
      // 计数进事件 meta，巡检报告可见。真实 HTTP 错误/超时/证书错误不走
      // 这里，判定口径不变。
      if (!item.res && isTlsHandshakeReset(item.error)) {
        tlsUnverified++;
        continue;
      }
      checked++;
      if (item.res) {
        const res = item.res;
        let healthy = res.status >= 200 && res.status < 400;
        let reason: string | null = null;

        if (healthy && res.body) {
          const audit = auditPageHealth(site.url, res.body, undefined, undefined, { truncated: res.truncated });
          if (audit.status === "SUSPICIOUS_PARKED" || audit.status === "SOFT_404") {
            healthy = false;
            reason = `伪健康识别: ${audit.reason}`;
          }
        }

        // U-429：301/302 终点为 corporate/企业站域名时，终点 200 只是企业官网
        // 内容，不得判健康——记未证实（ok=false + 原因），需浏览器层复核。
        if (healthy) {
          const corporate = classifyCorporateTerminalRedirect(site.url, res.finalUrl, res.status);
          if (corporate) {
            healthy = false;
            reason = corporate.reason;
          }
        }

        // A-15：重定向终点是停服公告页时，终点 200 只是一纸讣告（Sora 案例），
        // 不得判健康——记未证实进连续失败链与治愈提案，人工确认下架/更新。
        if (healthy && res.body) {
          const shutdown = classifyShutdownRedirect(site.url, res.finalUrl, res.body, res.status);
          if (shutdown) {
            healthy = false;
            reason = shutdown.reason;
          }
        }

        if (healthy) {
          ok++;
          if (item.retried) desktopRescued++;
        }
        const nextStatus = healthy && site.status === "broken" ? "active" : site.status;
        const outcome = healthy ? null : classifyProbeStatus(res.status);
        if (!healthy && outcome?.kind === "blocked") {
          // 两层都被 WAF/风控拦截：站点在线但拒绝巡检抓取 —— 记 verdict，不判死链。
          // ok=false 照实记（本次确实没取到内容），但 markBroken 恒为 false，且该行
          // 不计入连续失败链（shouldBreak 见到 BOT_BLOCKED 前缀即打断），永久 WAF
          // 站因此永远到不了 broken 阈值；error 带层数+状态码+复核指向，供 U-10 复核。
          botBlocked++;
          const layer2Note =
            item.layer2Error != null
              ? `第 2 层桌面 UA 未能发出请求（${item.layer2Error instanceof Error ? item.layer2Error.message : String(item.layer2Error)}）`
              : `第 2 层桌面 UA 仍 HTTP ${res.status}`;
          await ctx.repo.updateSiteHealth(site.id, {
            httpStatus: res.status,
            ok: false,
            latencyMs: item.elapsedMs,
            redirectTo: res.redirects?.at(-1) ?? null,
            error: `${BOT_BLOCKED_ERROR_PREFIX} 第 1 层 HTTP ${item.layer1Status ?? res.status}，${layer2Note}；站点在线但拒绝巡检抓取，不等于已死，需浏览器层复核`,
            currentStatus: site.status,
            markBroken: false,
          });
          continue;
        }
        if (!healthy && outcome?.kind === "server-error" && item.retried) {
          // 第二层也 5xx：服务器对桌面 UA 也在报错，与“拒绝我们”有本质区别，
          // 仍按现有口径计入连续失败；但 error 写明两层都试过，避免复核时重走一遍。
          reason = `HTTP ${res.status}：服务端暂时不可用（第 1 层 ${item.layer1Status}，第 2 层桌面 UA 仍 ${res.status}），未能确认可用性（不等于站点已死）`;
        }
        const willBreak = healthy ? false : await shouldBreak(ctx, site.id);
        await ctx.repo.updateSiteHealth(site.id, {
          httpStatus: res.status,
          ok: healthy,
          latencyMs: item.elapsedMs,
          redirectTo: res.redirects?.at(-1) ?? null,
          error: reason,
          currentStatus: nextStatus,
          markBroken: healthy ? undefined : willBreak,
        });
        await syncHealingProposalLifecycle(ctx, site, healthy, willBreak);
      } else {
        const willBreak = await shouldBreak(ctx, site.id);
        await ctx.repo.updateSiteHealth(site.id, {
          httpStatus: null,
          ok: false,
          latencyMs: item.elapsedMs,
          redirectTo: null,
          error: item.error instanceof Error ? item.error.message : String(item.error),
          currentStatus: site.status,
          markBroken: willBreak,
        });
        await syncHealingProposalLifecycle(ctx, site, false, willBreak);
      }
    }
  }

  const deferred = targets.length - checked - dnsSkipped - tlsUnverified;
  if (deferred > 0) {
    console.warn("[navhub-job] health_check 预算到点，剩余站点顺延下一轮", {
      planned: targets.length,
      checked,
      dnsSkipped,
      tlsUnverified,
      deferred,
    });
  }

  // 覆盖面指标：补探队列排在 targets 最前面（见 JobRunner#patrolTargets），
  // 所以「实际尝试过的补探数」= min(已巡检数, 补探选中数)，不会把被 shouldStop
  // 截断的部分算成已覆盖 —— 报一个偏乐观的覆盖率比不报更糟。
  const attemptedBackfill = Math.min(checked, selection.picked.backfill);
  const uncheckedAfter = Math.max(0, selection.depth.unchecked - attemptedBackfill);
  const total = selection.depth.unchecked + selection.depth.checked;
  const coveragePct = total > 0 ? Number((((total - uncheckedAfter) / total) * 100).toFixed(2)) : null;
  await ctx.repo
    .recordEvent("health_check", {
      meta: {
        planned: targets.length,
        checked,
        ok,
        deferred,
        // U-13 分层探活计数：两层都被拦截的站数 / 第二层救回来的站数。
        botBlocked,
        desktopRescued,
        // B 方案：注入解析器本身失败/超时而跳过的站数；巡检是否走了外部 DNS。
        dnsSkipped,
        // TLS 握手重置（复探仍重置）而跳过的未证实站数。
        tlsUnverified,
        patrolDns: patrolResolver !== undefined,
        // 名额怎么分的：quota 是计划，picked 是实际选中（队列不足时两者不同）
        quota: selection.quota,
        picked: selection.picked,
        // 整库基数与投影：未知状态是在下降还是在原地打转，看这两个数
        depthBefore: selection.depth,
        uncheckedAfter,
        coveragePct,
        projectedDaysToFullCoverage:
          attemptedBackfill > 0 ? Math.ceil(uncheckedAfter / attemptedBackfill) : null,
      },
    })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
