/**
 * 站点自治巡检与自愈路由 (Site Health Audit & Autonomous Healing Routes)
 *
 * 核心能力：
 * 1. GET  /api/admin/audit/report - 获取全站健康度评分、异常站点诊断与同生态替代建议列表
 * 2. POST /api/admin/audit/scan   - 触发一次站点自治巡检并生成诊断报告
 * 3. POST /api/admin/audit/apply  - 一键采纳自愈建议（Wayback 镜像修复或替代站点平替）
 * 4. POST /api/sites/:id/recommend-alternative - 用当前配置的大模型生成精选替代品（模型名以响应 model 字段为准）
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  diagnoseBrokenCause,
  httpUrl,
  SiteAuditApplyInput,
  resolveWaybackHealTarget,
  buildWaybackSaveUrl,
  normalizeTargetUrl,
  parseWaybackAvailabilityResponse,
  type BrokenDiagnosis,
  type WaybackSnapshotInfo,
  type SiteHealthAuditSummary,
  type SiteHealthAuditIssue,
} from "@navhub/core";
import { guardedFetch } from "@navhub/ai";
import { indexSite } from "../index-site.ts";
import { sweepHealingProposals, type HealingProposalEvidence } from "../healing-proposals.ts";
import { llmProviderReady, resolveLlm } from "../llm-config.ts";
import { callLlm } from "../llm-usage.ts";
import { reserveLlmQuota, settleLlmQuota } from "../llm-quota.ts";
import { probeCandidates, probeCandidateUrl, type StructuredReplacementCandidate } from "../candidate-probe.ts";
import { requestIdentityOf, identityTrusted } from "./shared.ts";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

// 注册健康审计路由：全站健康评分、扫描与应用自愈提案（admin / read）
export const healthAuditRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 报告组装（report 与 scan 共用同一口径）：
   *  - 总数/健康分走单聚合（siteHealthTotals），不再 listSites(limit) 截断后数数组
   *    ——旧实现 limit 500/100 把 6,677 站截成 500，broken 计数与健康分全是假的；
   *  - issues 读落库提案（真证据），不再现算 runAutonomousHealing（通配 URL 恒真、
   *    peers 未探活）；提案对应站已非 broken 的顺手置 expired 不再展示；
   *  - broken 但暂无提案的站以占位 issue 出现（autoResolvable=false），并触发
   *    sweep 补生成——运营看到的是「待生成」而不是「没有问题」。
   * 归档站不计入（运营已决定不要了，见旧注释口径，聚合 WHERE 已排除）。
   */
  const ISSUES_RETURN_LIMIT = 1000;
  const buildAuditSummary = async (): Promise<SiteHealthAuditSummary> => {
    const totals = await ctx.repo.siteHealthTotals();
    const { items: proposals, total: proposalTotal } = await ctx.repo.listHealingProposals({
      status: "pending",
      limit: ISSUES_RETURN_LIMIT,
    });
    const siteById = await ctx.repo.getSitesByIds(proposals.map((p) => p.siteId));

    const issues: SiteHealthAuditIssue[] = [];
    for (const proposal of proposals) {
      const site = siteById.get(proposal.siteId);
      if (!site || site.status !== "broken") {
        // 提案生成后站点已恢复/被删：提案随之失效，不再展示僵尸提案
        if (site) await ctx.repo.expireHealingProposalsForSite(site.id);
        continue;
      }
      const evidence = (proposal.evidence ?? {}) as Partial<HealingProposalEvidence>;
      const diagnosis: BrokenDiagnosis =
        evidence.diagnosis ?? diagnoseBrokenCause(site.health?.httpStatus, site.health?.error ?? undefined);
      issues.push({
        siteId: site.id,
        url: site.url,
        title: site.title,
        status: site.status as SiteHealthAuditIssue["status"],
        cause: diagnosis.cause,
        severity: diagnosis.severity,
        description: diagnosis.description,
        diagnosedAt: proposal.updatedAt,
        // 只有真快照提案才给 waybackRecoveryUrl；通配拼接 URL 永不出现
        waybackRecoveryUrl: proposal.kind === "wayback" ? (proposal.targetUrl ?? undefined) : undefined,
        // 探活档位结构化透传：压进 reason 文案会让前端把 dead 候选当「未实测」可采纳
        suggestedReplacements: (evidence.alternatives ?? []).map((alt) => ({
          id: alt.id,
          title: alt.title,
          url: alt.url,
          reason: alt.reason,
          matchScore: alt.matchScore,
          grade: alt.grade,
          probeReason: alt.probeReason,
        })),
        recommendedAction:
          proposal.kind === "wayback"
            ? "wayback_fallback"
            : proposal.kind === "replacement"
              ? "redirect_to_alternative"
              : "archive_and_notify",
        autoResolvable: proposal.kind !== "archive",
        proposalId: proposal.id,
        proposalKind: proposal.kind,
        proposalEvidence: {
          snapshotTimestamp: evidence.snapshotTimestamp,
          snapshotStatus: evidence.snapshotStatus,
          probeGrade: evidence.probeGrade,
          probeReason: evidence.probeReason,
          saveUrl: evidence.saveUrl,
          consecutiveFailures: evidence.consecutiveFailures,
        },
      });
    }

    // broken 无提案占位（上限与提案共用一个返回预算；总数另行如实上报）
    const missing = await ctx.repo.listBrokenSitesWithoutProposal(ISSUES_RETURN_LIMIT);
    if (missing.length > 0) {
      // 触发 sweep 补生成（去重入队）；report 本身只读，不等生成完成
      await ctx.repo.enqueueJobIfAbsent("site_self_healing", { sweep: true }).catch(() => {
        // 入队失败不阻断报告：每日 sweep 排期兜底
      });
    }
    const placeholderById = await ctx.repo.getSitesByIds(missing.map((m) => m.id));
    for (const candidate of missing) {
      if (issues.length >= ISSUES_RETURN_LIMIT) break;
      const site = placeholderById.get(candidate.id);
      if (!site) continue;
      const diagnosis = diagnoseBrokenCause(site.health?.httpStatus, site.health?.error ?? undefined);
      issues.push({
        siteId: site.id,
        url: site.url,
        title: site.title,
        status: site.status as SiteHealthAuditIssue["status"],
        cause: diagnosis.cause,
        severity: diagnosis.severity,
        description: diagnosis.description,
        diagnosedAt: site.health?.lastCheckedAt ?? Date.now(),
        suggestedReplacements: [],
        recommendedAction: "archive_and_notify",
        autoResolvable: false,
      });
    }

    const issuesTotal = proposalTotal + missing.length;
    // 空站健康度无意义记 null，不报满分 100
    const healthScore =
      totals.totalLive === 0 ? null : Math.round((totals.activeCount / totals.totalLive) * 100);
    return {
      scannedAt: Date.now(),
      totalSites: totals.totalLive,
      activeCount: totals.activeCount,
      brokenCount: totals.brokenCount,
      healthScore,
      issues,
      issuesTotal,
      issuesTruncated: issuesTotal > issues.length,
    };
  };

  /**
   * 1. 获取全站健康度评分与自愈提案
   */
  app.get("/api/admin/audit/report", { config: { scope: "read" } }, async () => {
    return { ok: true, summary: await buildAuditSummary() };
  });

  /**
   * 2. 触发一次站点自治巡检：当场为无提案 broken 站生成提案（inline sweep），
   * 再按同一口径返回报告。生成上限 50 站/次，避免单请求无限外呼。
   */
  app.post("/api/admin/audit/scan", { config: { scope: "write" } }, async (req) => {
    const sweep = await sweepHealingProposals(ctx, { mode: "inline", limit: 50 });
    const summary = await buildAuditSummary();

    await ctx.repo.audit({
      ip: req.ip,
      actor: req.auth.actor,
      actorKind: req.auth.kind,
      action: "audit.site_health_scan",
      diff: { totalSites: summary.totalSites, brokenFound: summary.brokenCount, proposalsGenerated: sweep.generated },
    });

    return {
      ok: true,
      scanned: summary.totalSites,
      generated: sweep.generated,
      summary,
    };
  });

  /**
   * 3. 一键采纳自愈建议
   */
  app.post("/api/admin/audit/apply", { config: { scope: "write" } }, async (req, reply) => {
    const body = SiteAuditApplyInput.safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    const { siteId, action, targetUrl, targetTitle, proposalId } = body.data;
    const site = await ctx.repo.getSite(siteId);
    if (!site) {
      return sendError(reply, 404, undefined, "站点不存在");
    }

    if (action === "dismiss") {
      // 驳回提案 ≠ 归档站点（P1-2 线C）：dismiss 只裁决提案，站点保持 broken
      // 可见；旧实现把 dismiss 做成 archive，「不想采纳这个建议」被误读成
      // 「这个站不要了」。被驳回的同一 URL 不再生（仓储层按 evidence.siteUrl
      // 屏障），站点 URL 变化或下一次 sweep 前的巡检恢复都会让裁决失效。
      let resolved = await ctx.repo.resolveHealingProposal({
        siteId: site.id,
        id: proposalId,
        status: "dismissed",
        actor: req.auth.actor,
      });
      if (!resolved) {
        // 尚无提案就 dismiss（运营在提案生成前先点了「别再烦我」）：落一条
        // dismissed 提案作为裁决记录，否则占位 issue 会立刻把该站带回来。
        const created = await ctx.repo.upsertHealingProposal({
          siteId: site.id,
          kind: "archive",
          targetUrl: null,
          targetTitle: null,
          evidence: { siteUrl: site.url, dismissedWithoutProposal: true },
        });
        resolved = await ctx.repo.resolveHealingProposal({
          siteId: site.id,
          id: created.id,
          status: "dismissed",
          actor: req.auth.actor,
        });
      }
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "audit.site_dismiss",
        target: site.id,
        diff: { proposalId: resolved?.id ?? proposalId ?? null },
      });
      return { ok: true, action: "dismiss", siteId: site.id, proposal: resolved };
    }

    if (action === "archive") {
      // 采纳 archive 提案（无真快照、无 verified 平替）：归档站点 + 提案 adopted。
      // 这是运营对「这个站确实不要了」的明确裁决，与 dismiss 严格区分。
      await ctx.repo.updateSite(site.id, { status: "archived" });
      const resolved = await ctx.repo.resolveHealingProposal({
        siteId: site.id,
        id: proposalId,
        status: "adopted",
        actor: req.auth.actor,
      });
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "audit.site_archive",
        target: site.id,
        diff: { proposalId: resolved?.id ?? proposalId ?? null },
      });
      return { ok: true, action: "archive", siteId: site.id, proposal: resolved };
    }

    /**
     * 写前验证（P0-4 同型）：apply 是「把新 URL 写进 sites 并置 active」
     * 的入口，目标 URL 必须先有证据，不能只凭请求体一句话：
     *  - wayback：服务端按站点现 URL 实查 Availability API，只有真有
     *    可用快照才写快照 URL（忽略客户端传的通配链接）；无快照不改库，
     *    返回 healed:false + saveUrl 让运营先去存档。
     *  - replacement：对 targetUrl 实测探活。确认死亡/可疑（dead/
     *    suspicious）直接拒绝写入——用死链替换死链还置 active 是假自愈；
     *    不可判定（blocked/unverified）允许运营裁量写入，但探活结论
     *    必须进审计与响应，事后能回答「当时凭什么放行」。
     */
    let effectiveTargetUrl = targetUrl;
    let verification: Record<string, unknown> | null = null;

    if (action === "wayback") {
      let alreadyWayback = false;
      try {
        alreadyWayback = new URL(site.url).hostname === "web.archive.org";
      } catch {
        alreadyWayback = false;
      }
      if (alreadyWayback) {
        // 幂等：URL 已经是快照地址，重复 apply 不得再套一层归档
        await ctx.repo.resolveHealingProposal({ siteId: site.id, id: proposalId, status: "adopted", actor: req.auth.actor });
        const updated = site.status === "active" ? site : await ctx.repo.updateSite(site.id, { status: "active" });
        if (updated && site.status !== "active") {
          await ctx.repo.audit({
            ip: req.ip,
            actor: req.auth.actor,
            actorKind: req.auth.kind,
            action: "audit.site_healed",
            target: site.id,
            diff: { before: { url: site.url, status: site.status }, after: { url: site.url, status: "active" }, action, alreadyHealed: true },
          });
        }
        return { ok: true, action, healed: true, alreadyHealed: true, site: updated ?? site };
      }
      const cleanUrl = normalizeTargetUrl(site.url);
      let snapshot: WaybackSnapshotInfo = { available: false };
      try {
        const res = await guardedFetch(
          `https://archive.org/wayback/available?url=${encodeURIComponent(cleanUrl)}`,
          { timeoutMs: 3000 },
        );
        if (res.status === 200) {
          snapshot = parseWaybackAvailabilityResponse(JSON.parse(res.body));
        }
      } catch {
        // 查不到快照按无快照处理：不写库，如实返回
      }
      const healTarget = resolveWaybackHealTarget(snapshot, cleanUrl);
      if (!healTarget.healed) {
        // 提案生成时有快照、采纳时查不到（快照被删/证据过期）：旧提案失效，
        // 入队按最新证据重新生成（可能降级为平替/archive 提案）
        await ctx.repo.expireHealingProposalsForSite(site.id);
        await ctx.repo.enqueueJob("site_self_healing", { siteId: site.id }).catch(() => {
          // 入队失败由每日 sweep 兜底，不阻断本次响应
        });
        return {
          ok: true,
          action,
          healed: false,
          reason: "no_snapshot",
          site,
          saveUrl: buildWaybackSaveUrl(site.url),
          snapshot,
        };
      }
      effectiveTargetUrl = healTarget.recoveryUrl;
      verification = { kind: "wayback_snapshot", timestamp: snapshot.timestamp ?? null, status: snapshot.status ?? null };
    } else if (action === "replacement") {
      if (!targetUrl) {
        reply.code(400);
        return { ok: false, error: "replacement 必须提供 targetUrl" };
      }
      const occupantPre = targetUrl !== site.url ? await ctx.repo.findSiteByUrl(targetUrl) : null;
      if (!occupantPre || occupantPre.id === site.id) {
        const probe = await probeCandidateUrl(targetUrl);
        verification = { kind: "replacement_probe", grade: probe.grade, status: probe.status ?? null, reason: probe.reason ?? null };
        if (probe.grade === "dead" || probe.grade === "suspicious") {
          reply.code(422);
          return {
            ok: false,
            action,
            healed: false,
            reason: probe.grade === "dead" ? "target_dead" : "target_suspicious",
            error:
              probe.grade === "dead"
                ? "平替目标实测不可达，已拒绝写入（避免用死链替换死链）"
                : "平替目标实测可疑（疑似停放/软 404），已拒绝写入",
            site,
            verification,
          };
        }
      }
    }

    const updates: { url?: string; title?: string; status?: "active" } = { status: "active" };
    if (effectiveTargetUrl) {
      updates.url = effectiveTargetUrl;
    }
    if (targetTitle) {
      updates.title = targetTitle;
    }

    /**
     * 目标 URL 已经在站内收录时不能走「改写 URL」：兜底候选本来就取自站内同分类站点，
     * 模型也常推荐已收录的站，直接写会撞 `sites.url` 唯一约束，运营只看到 500。
     * 正确语义是「关联」——失效站点归档，平替结果指向既有条目，不产生重复行。
     */
    if (effectiveTargetUrl && effectiveTargetUrl !== site.url) {
      const occupant = await ctx.repo.findSiteByUrl(effectiveTargetUrl);
      if (occupant && occupant.id !== site.id) {
        if (occupant.status !== "active") {
          // 占用者自己也是失效/归档状态：合并过去等于把用户导向另一个死条目
          reply.code(409);
          return {
            ok: false,
            action,
            healed: false,
            reason: "target_occupied_inactive",
            error: "平替目标已被站内非活跃条目占用，已拒绝合并",
            site,
            verification,
          };
        }
        await ctx.repo.updateSite(site.id, { status: "archived" });
        await ctx.repo.resolveHealingProposal({ siteId: site.id, id: proposalId, status: "adopted", actor: req.auth.actor });
        await ctx.repo.audit({
          ip: req.ip,
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          action: "audit.site_healed",
          target: site.id,
          diff: {
            before: { url: site.url, status: site.status },
            archivedFor: { siteId: occupant.id, url: occupant.url, title: occupant.title },
            action,
            proposalId: proposalId ?? null,
          },
        });
        return {
          ok: true,
          action,
          site: occupant,
          archivedSiteId: site.id,
          merged: { siteId: occupant.id, title: occupant.title, url: occupant.url },
        };
      }
    }

    const updated = await ctx.repo.updateSite(site.id, updates);
    if (updated) {
      // 采纳成功：提案置 adopted（提案证据与写前验证结论一并进审计）
      await ctx.repo.resolveHealingProposal({ siteId: site.id, id: proposalId, status: "adopted", actor: req.auth.actor });
      await indexSite(ctx, updated.id, updated.title, updated.description ?? null, updated.url);
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "audit.site_healed",
        target: site.id,
        diff: { before: { url: site.url, status: site.status }, after: updates, action, verification, proposalId: proposalId ?? null },
      });
    }

    return { ok: true, action, healed: true, site: updated, verification };
  });

  /**
   * 4. 用当前配置的模型针对失效站点生成精选替代品
   *
   * 这里不写死模型名：实际用了谁由 `llm.provider.model` 如实带回，
   * 没接上可用 provider 时统一报 `fallback-heuristics`，绝不冒充「模型跑过了」。
   *
   * 这是一条 `scope:"read"` 的**会花钱**的路由：改造前它没有 rateLimit、
   * 用 `resolveLlm(ctx)` 直接吃系统 key、用量记成 `identity:null`，而且整段
   * try/catch 把失败（包括额度、鉴权、超时）统统吞成一次「看起来成功的」
   * 启发式返回。现在三件事一起修：身份过第二轴、进额度闸门、降级必须写明原因。
   *
   * 降级不是失败：同分类的活跃站点本来就是可用答案，所以额度耗尽时仍回 200
   * 平替列表，只是 `aiDegraded` 与 `retryAfterSeconds` 要如实带上，
   * 前端才不会把「今天到顶了」渲染成「模型坏了」。
   *
   * [AI-4b] 补的是另一半诚实：**每条候选都实测**。改造前这条路由一个探活请求都不发，
   * 模型说什么就返回什么——停放页、拼错的域名、已下线的官网都能顶着「智能平替」的标签
   * 被一键写进 `sites` 并置为 active。现在三条出口（额度降级 / 模型成功 / 模型失败）
   * 都走同一套候选探活（档位、可信度、耗时与口径声明随响应返回），
   * 排序按实测档位，不可达的不删除而是标注 —— 分歧本身就是要给运营看的信息。
   */
  app.post(
    "/api/sites/:id/recommend-alternative",
    { config: { scope: "read", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    const site = await ctx.repo.getSite(id);
    if (!site) {
      return sendError(reply, 404, undefined, "站点不存在");
    }

    // 默认回退候选（站内同类目活跃站点：领域匹配按「同类目 85」计）
    const peers = await ctx.repo.listSites({ categoryId: site.categoryId, status: "active", limit: 10 });
    const fallbackCandidates: StructuredReplacementCandidate[] = peers.slice(0, 3).map((p) => ({
      title: p.title,
      url: p.url,
      reason: `同属于分类【${site.categoryId}】的高活跃度替代站点`,
      source: "catalog" as const,
      domainFit: 85,
    }));

    /**
     * 统一出口：先实测再返回。
     *
     * 三个分支各自 return 一份「recommendations」是这套代码此前的毛病 —— 探活只补进
     * 成功分支的话，额度降级那条路（恰恰是运营最常看到的列表）仍然全是未验的。
     */
    const respondWithProbe = async (
      candidates: StructuredReplacementCandidate[],
      extra: Record<string, unknown>,
    ) => {
      const probed = await probeCandidates(candidates);
      return {
        ok: true,
        siteId: site.id,
        recommendations: probed.candidates,
        probe: probed.summary,
        ...extra,
      };
    };

    const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
    // 这里在闸门之后才 resolveLlm，所以 source 未知 → 按最保守的 system 申报。
    // 少占的那点系统额度换来的是「不会放过脚本」：宁可让在途的用户自带 key
    // 临时占住预算（结算即释放，占用量受并发数约束），也不能反过来。
    const quota = await reserveLlmQuota(ctx, identity);
    if (!quota.ok) {
      return respondWithProbe(fallbackCandidates, {
        model: "fallback-heuristics",
        aiDegraded: "quota" as const,
        quota: {
          scope: quota.error.scope,
          metric: quota.error.metric,
          limit: quota.error.limit,
          used: quota.error.used,
          blockedBy: quota.error.blockedBy,
          retryAfterSeconds: Math.max(1, Math.ceil(quota.error.retryAfterMs / 1000)),
        },
      });
    }

    let degradedReason: string | null = null;
    try {
      const llm = await resolveLlm(ctx, identity);
      if (llmProviderReady(llm.provider)) {
        const safeTitle = (site.title || "").replace(/[\r\n]/g, " ").slice(0, 100);
        const safeUrl = (site.url || "").replace(/[\r\n]/g, "").slice(0, 200);
        const safeDesc = (site.description || "无").replace(/[\r\n]/g, " ").slice(0, 300);
        const prompt = `你是一个资深互联网工具导航专家。用户收藏的站点【${safeTitle}】（URL: ${safeUrl}，描述: ${safeDesc}）目前已失效或下线。
请推荐 3 个与该站点功能最相似、目前稳定可用且知名度高的替代工具或官网。
请以 JSON 格式输出，格式必须为严格的 JSON 数组：
[
  { "title": "替代站名称", "url": "https://...", "reason": "为什么推荐它作为平替" }
]
不要输出任何 markdown 格式标记，直接输出纯 JSON 字符串。`;

        const res = await callLlm(ctx, llm, {
          scenario: "health_audit",
          identity,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.3,
          maxTokens: 600,
          json: true,
        });

        if (res.content) {
          const cleaned = res.content.replace(/^```json/i, "").replace(/```$/i, "").trim();
          const items = JSON.parse(cleaned);
          const RecSchema = z.object({
            title: z.string().min(1).max(200),
            url: httpUrl(),
            reason: z.string().min(1).max(500),
          });
          const parsed = z.array(RecSchema).safeParse(items);
          if (parsed.success && parsed.data.length > 0) {
            // 模型自述的「知名度高、稳定可用」不充当证据：领域匹配给 75，可达性交给实测
            const llmCandidates: StructuredReplacementCandidate[] = parsed.data.slice(0, 3).map((r) => ({
              ...r,
              source: "ai" as const,
              domainFit: 75,
            }));
            return respondWithProbe(llmCandidates, { model: llm.provider.model });
          }
          // 模型回了但结构不可用：这也是一次降级，不能与「模型不可用」混为一谈
          degradedReason = "invalid-model-output";
        } else {
          degradedReason = "empty-model-output";
        }
      } else {
        degradedReason = "llm-not-configured";
      }
    } catch (err) {
      degradedReason = err instanceof Error ? err.name.toLowerCase() : "unknown";
    } finally {
      // JSON 解析失败、结构不合 schema、模型不可用这三条都从这里过：
      // 走到降级出口不等于没花钱，预留照样要交还。
      await settleLlmQuota(ctx, quota.hold);
    }

    return respondWithProbe(fallbackCandidates, {
      model: "fallback-heuristics",
      aiDegraded: "error" as const,
      ...(degradedReason ? { degradedReason } : {}),
    });
  });
};
