/**
 * 短剧数据质量守卫：阈值检查、基线对比、Markdown 简报与多渠道 Webhook 通知。
 *
 * 零第三方依赖（Node 原生 fetch 与 node:crypto）。
 * 对 adaptDramas.ts 只做 type-only import（硬约束：不引入运行时循环依赖）。
 *
 * 出入记录（按规格 4 协调者注，如实记录、不擅自加逻辑）：
 * 阈值表里“口径拆出 8 条 / 重复 15 条”对应的 CRITICAL 在代码里未单列
 * （代码只对 split/dup 做 WARN）；按代码实现为准，Test 9~14 不覆盖该两项 CRITICAL。
 *
 * Webhook opt-in：无 URL 静默（调用方只在有 URL 时才调 sendWebhookNotification，
 * 不得编造 URL 或密钥）。--fail-on-critical 默认关闭、只门禁数据发布步骤，不进 CI。
 */
import crypto from 'node:crypto';
import type { CleaningReport } from './adaptDramas.ts';

export type AlertLevel = 'OK' | 'WARN' | 'CRITICAL';
export type WebhookProvider = 'wecom' | 'dingtalk' | 'feishu' | 'generic';

export interface QualityThresholds {
  // 缺失率绝对上限（0~1）
  missingRateWarn: number;
  missingRateCritical: number;
  // 缺失率环比突增幅度（0~1，如 0.10 代表较上次增加 10 个百分点）
  missingRateSpikeWarn: number;
  missingRateSpikeCritical: number;
  // 排播与异常条数上限
  scheduleConflictWarn: number;
  scheduleConflictCritical: number;
  farFutureInterceptWarn: number;
  farFutureInterceptCritical: number;
  chartSplitWarn: number;
  duplicateWarn: number;
  // 总体剧集数量骤降比例（0~1）
  volumeDropWarn: number;
  volumeDropCritical: number;
}

export const DEFAULT_THRESHOLDS: QualityThresholds = {
  missingRateWarn: 0.3,
  missingRateCritical: 0.5,
  missingRateSpikeWarn: 0.1,
  missingRateSpikeCritical: 0.2,
  scheduleConflictWarn: 2,
  scheduleConflictCritical: 5,
  farFutureInterceptWarn: 5,
  farFutureInterceptCritical: 10,
  chartSplitWarn: 3,
  duplicateWarn: 5,
  volumeDropWarn: 0.2,
  volumeDropCritical: 0.4,
};

export interface AlertItem {
  level: Exclude<AlertLevel, 'OK'>;
  category: 'missing_rate' | 'schedule' | 'chart' | 'volume';
  metric: string;
  current: string;
  baseline?: string;
  threshold: string;
  hint: string;
}

export interface InspectionResult {
  level: AlertLevel;
  todayISO: string;
  hasBaseline: boolean;
  alerts: AlertItem[];
  rates: {
    missingPlatforms: number;
    missingMonetization: number;
    missingGenres: number;
  };
  markdown: string;
}

export interface WebhookConfig {
  url: string;
  provider?: WebhookProvider;
  secret?: string; // 钉钉/飞书加签密钥（选填）
  notifyOn?: 'alert_only' | 'always';
  timeoutMs?: number;
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

function calcMissingRates(report: CleaningReport) {
  const total = Math.max(report.summary.unifiedTotal, 1);
  return {
    missingPlatforms: report.dataQualityAudit.missingPlatformsCount / total,
    missingMonetization: report.dataQualityAudit.missingMonetizationCount / total,
    missingGenres: report.dataQualityAudit.missingGenresCount / total,
  };
}

/** 1. 执行阈值与环比突增检查 */
export function evaluateQualityGuard(
  current: CleaningReport,
  baseline?: CleaningReport | null,
  customThresholds?: Partial<QualityThresholds>
): InspectionResult {
  const th: QualityThresholds = { ...DEFAULT_THRESHOLDS, ...customThresholds };
  const alerts: AlertItem[] = [];
  const curRates = calcMissingRates(current);
  const baseRates = baseline ? calcMissingRates(baseline) : null;

  // A. 总量骤降 / 空抓检查
  if (current.summary.unifiedTotal === 0) {
    alerts.push({
      level: 'CRITICAL',
      category: 'volume',
      metric: '统一产出剧集总量',
      current: '0 部',
      baseline: baseline ? `${baseline.summary.unifiedTotal} 部` : undefined,
      threshold: '不得为 0',
      hint: '上游三路 JSON 可能全部抓取失败或路径错误，请立即检查爬虫日志。',
    });
  } else if (baseline && baseline.summary.unifiedTotal > 0) {
    const dropRatio =
      (baseline.summary.unifiedTotal - current.summary.unifiedTotal) /
      baseline.summary.unifiedTotal;
    if (dropRatio >= th.volumeDropCritical) {
      alerts.push({
        level: 'CRITICAL',
        category: 'volume',
        metric: '产出剧集总量骤降',
        current: `${current.summary.unifiedTotal} 部（-${pct(dropRatio)}）`,
        baseline: `${baseline.summary.unifiedTotal} 部`,
        threshold: `降幅 < ${pct(th.volumeDropCritical)}`,
        hint: '抓取规模大幅缩水，疑似目标站改版或触发风控限流。',
      });
    } else if (dropRatio >= th.volumeDropWarn) {
      alerts.push({
        level: 'WARN',
        category: 'volume',
        metric: '产出剧集总量下降',
        current: `${current.summary.unifiedTotal} 部（-${pct(dropRatio)}）`,
        baseline: `${baseline.summary.unifiedTotal} 部`,
        threshold: `降幅 < ${pct(th.volumeDropWarn)}`,
        hint: '建议核对今日各路爬虫分页抓取是否完整。',
      });
    }
  }

  // B. 关键字段缺失率（绝对上限 + 环比突增）
  const fieldChecks: Array<{
    key: keyof typeof curRates;
    label: string;
    hint: string;
  }> = [
    {
      key: 'missingPlatforms',
      label: '播出平台缺失率',
      hint: '检查热门剧/榜单详情页的平台标签选择器是否变更。',
    },
    {
      key: 'missingMonetization',
      label: '收费模式缺失率',
      hint: '检查免费/付费标识字段提取正则是否失效。',
    },
    {
      key: 'missingGenres',
      label: '题材标签缺失率',
      hint: '检查题材标签抓取节点或同义词映射表。',
    },
  ];

  for (const fc of fieldChecks) {
    const curVal = curRates[fc.key];
    const baseVal = baseRates ? baseRates[fc.key] : undefined;
    const delta = baseVal !== undefined ? curVal - baseVal : undefined;

    const isCritical =
      curVal >= th.missingRateCritical ||
      (delta !== undefined && delta >= th.missingRateSpikeCritical);
    const isWarn =
      curVal >= th.missingRateWarn ||
      (delta !== undefined && delta >= th.missingRateSpikeWarn);

    if (isCritical || isWarn) {
      const deltaText =
        delta !== undefined
          ? `（环比 ${delta >= 0 ? '+' : ''}${pct(delta)}）`
          : '';
      alerts.push({
        level: isCritical ? 'CRITICAL' : 'WARN',
        category: 'missing_rate',
        metric: fc.label,
        current: `${pct(curVal)}${deltaText}`,
        baseline: baseVal !== undefined ? pct(baseVal) : '无基线',
        threshold: isCritical
          ? `上限 ${pct(th.missingRateCritical)} / 突增 ${pct(th.missingRateSpikeCritical)}`
          : `上限 ${pct(th.missingRateWarn)} / 突增 ${pct(th.missingRateSpikeWarn)}`,
        hint: fc.hint,
      });
    }
  }

  // C. 排播冲突与远期误判拦截超标
  const conflictCount = current.anomalies.scheduleConflicts.length;
  if (conflictCount >= th.scheduleConflictWarn) {
    const isCrit = conflictCount >= th.scheduleConflictCritical;
    alerts.push({
      level: isCrit ? 'CRITICAL' : 'WARN',
      category: 'schedule',
      metric: '待播与退榜冲突数',
      current: `${conflictCount} 条`,
      baseline: baseline ? `${baseline.anomalies.scheduleConflicts.length} 条` : undefined,
      threshold: isCrit
        ? `< ${th.scheduleConflictCritical} 条`
        : `< ${th.scheduleConflictWarn} 条`,
      hint: '预约榜与退榜快照同步延迟或存在重复抓取，建议核对采集时间窗。',
    });
  }

  const farFutureCount = current.anomalies.farFutureIntercepted.length;
  if (farFutureCount >= th.farFutureInterceptWarn) {
    const isCrit = farFutureCount >= th.farFutureInterceptCritical;
    alerts.push({
      level: isCrit ? 'CRITICAL' : 'WARN',
      category: 'schedule',
      metric: '远期剧误入退榜拦截数',
      current: `${farFutureCount} 条`,
      baseline: baseline ? `${baseline.anomalies.farFutureIntercepted.length} 条` : undefined,
      threshold: isCrit
        ? `< ${th.farFutureInterceptCritical} 条`
        : `< ${th.farFutureInterceptWarn} 条`,
      hint: '上游“刚开播”板块疑似发生大批次预约撤档或口径变动。',
    });
  }

  // D. 榜单口径混排与同源重复异常
  const splitCount = current.anomalies.chartMetricSplits.length;
  if (splitCount >= th.chartSplitWarn) {
    alerts.push({
      level: 'WARN',
      category: 'chart',
      metric: '榜单指标口径混排数',
      current: `${splitCount} 条`,
      threshold: `< ${th.chartSplitWarn} 条`,
      hint: '热播榜混入热搜值或历史最高热度，请核对上游榜单接口参数。',
    });
  }

  const dupAnomalyCount = current.anomalies.duplicates.length;
  if (dupAnomalyCount >= th.duplicateWarn) {
    alerts.push({
      level: 'WARN',
      category: 'chart',
      metric: '异常异名/同源重复数',
      current: `${dupAnomalyCount} 组`,
      threshold: `< ${th.duplicateWarn} 组`,
      hint: '同源列表内出现大量重复条目或剧名格式漂移。',
    });
  }

  const level: AlertLevel = alerts.some((a) => a.level === 'CRITICAL')
    ? 'CRITICAL'
    : alerts.length > 0
    ? 'WARN'
    : 'OK';

  const result: InspectionResult = {
    level,
    todayISO: current.todayISO,
    hasBaseline: Boolean(baseline),
    alerts,
    rates: curRates,
    markdown: '',
  };

  result.markdown = renderMarkdownBrief(current, result);
  return result;
}

/** 2. 生成可直接落盘或推送的 Markdown 巡检简报 */
export function renderMarkdownBrief(
  report: CleaningReport,
  inspection: Omit<InspectionResult, 'markdown'>
): string {
  const statusTag: Record<AlertLevel, string> = {
    OK: '🟢 正常（全部指标达标）',
    WARN: '🟡 预警（存在指标波动）',
    CRITICAL: '🔴 严重告警（需立即排查）',
  };

  const lines: string[] = [
    `# 短剧数据巡检简报（${report.todayISO}）`,
    '',
    `- **巡检结论**：${statusTag[inspection.level]}`,
    `- **产出规模**：共 **${report.summary.unifiedTotal}** 部（真人短剧 ${report.summary.liveActionCount} · 漫剧/超长 ${report.summary.comicLongCount} · 去重合并 ${report.summary.duplicatesMerged} 条）`,
    `- **字段缺失率**：平台 **${pct(inspection.rates.missingPlatforms)}** ｜ 收费 **${pct(inspection.rates.missingMonetization)}** ｜ 题材 **${pct(inspection.rates.missingGenres)}**`,
    `- **对比基线**：${inspection.hasBaseline ? '已启用上次快照环比' : '首次运行（无历史基线）'}`,
    '',
  ];

  if (inspection.alerts.length > 0) {
    lines.push(`## 触发告警项（${inspection.alerts.length}）`, '');
    for (const a of inspection.alerts) {
      const icon = a.level === 'CRITICAL' ? '🔴' : '🟡';
      lines.push(
        `- ${icon} **${a.metric}**：当前 \`${a.current}\`${
          a.baseline ? `（基线 \`${a.baseline}\`）` : ''
        }，阈值 ${a.threshold}`,
        `  - 排查建议：${a.hint}`
      );
    }
    lines.push('');
  }

  // 附带最多 5 条典型排播/远期异常明细，便于值班人一眼定位
  const sampleAnomalies: string[] = [
    ...report.anomalies.scheduleConflicts
      .slice(0, 3)
      .map((x) => `- [排播冲突] 《${x.title}》：${x.resolution}`),
    ...report.anomalies.farFutureIntercepted
      .slice(0, 3)
      .map((x) => `- [远期拦截] 《${x.title}》：原定 ${x.targetMonth}，已回退待播`),
    ...report.anomalies.chartMetricSplits
      .slice(0, 3)
      .map((x) => `- [口径拆分] 《${x.title}》：\`${x.rawMetric}\` → ${x.assignedTo}`),
  ];

  if (sampleAnomalies.length > 0) {
    lines.push('## 典型异常抽样', '', ...sampleAnomalies, '');
  }

  lines.push(`> 生成时间：${report.generatedAt}`);
  return lines.join('\n');
}

/**
 * 有界读错误体：上限 maxBytes，超限截断——只为把状态码/简短原因写进报错，
 * 不无界读 body（SSRF-23）。超限的 chunk 直接丢弃，不拼半个 chunk。
 */
async function readLimitedText(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        break;
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return out;
}

/**
 * 3. 自动识别渠道并发送 Webhook 通知。
 *
 * 按解析后的 hostname 精确判定，不做子串正则：evil.com/qyapi.weixin.qq.com
 * 或 qyapi.weixin.qq.com.evil.com 都不该被误判成企业微信（CodeQL
 * incomplete-url-substring-sanitization），否则 payload 形态与签名逻辑
 * 会被套到攻击者控制的端点上。非法 URL 一律 generic。
 */
export function detectProvider(url: string): WebhookProvider {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return 'generic';
  }
  if (hostname === 'qyapi.weixin.qq.com') return 'wecom';
  if (hostname === 'oapi.dingtalk.com') return 'dingtalk';
  if (hostname === 'open.feishu.cn' || hostname === 'open.larksuite.com') return 'feishu';
  return 'generic';
}

export async function sendWebhookNotification(
  inspection: InspectionResult,
  report: CleaningReport,
  config: WebhookConfig
): Promise<{ sent: boolean; skippedReason?: string; status?: number }> {
  const notifyOn = config.notifyOn ?? 'alert_only';
  if (notifyOn === 'alert_only' && inspection.level === 'OK') {
    return { sent: false, skippedReason: '状态正常（OK），按策略静默' };
  }

  const provider = config.provider ?? detectProvider(config.url);
  const title = `[${inspection.level}] 短剧数据巡检简报 ${inspection.todayISO}`;
  let targetUrl = config.url;
  let payload: Record<string, unknown>;

  if (provider === 'wecom') {
    // 企业微信群机器人（Markdown 限制 4096 字节，做安全截断）
    payload = {
      msgtype: 'markdown',
      markdown: { content: inspection.markdown.slice(0, 3800) },
    };
  } else if (provider === 'dingtalk') {
    // 钉钉群机器人（支持可选加签）
    if (config.secret) {
      const timestamp = String(Date.now());
      const sign = crypto
        .createHmac('sha256', config.secret)
        .update(`${timestamp}\n${config.secret}`)
        .digest('base64');
      const sep = targetUrl.includes('?') ? '&' : '?';
      targetUrl = `${targetUrl}${sep}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
    }
    payload = {
      msgtype: 'markdown',
      markdown: { title, text: inspection.markdown.slice(0, 3800) },
    };
  } else if (provider === 'feishu') {
    // 飞书自定义机器人交互卡片（支持可选加签）
    const template =
      inspection.level === 'CRITICAL'
        ? 'red'
        : inspection.level === 'WARN'
        ? 'orange'
        : 'green';
    payload = {
      msg_type: 'interactive',
      card: {
        header: {
          title: { tag: 'plain_text', content: title },
          template,
        },
        elements: [{ tag: 'markdown', content: inspection.markdown.slice(0, 3800) }],
      },
    };
    if (config.secret) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const sign = crypto
        .createHmac('sha256', `${timestamp}\n${config.secret}`)
        .update('')
        .digest('base64');
      payload.timestamp = timestamp;
      payload.sign = sign;
    }
  } else {
    // 通用 Webhook（方便对接自建告警中心、n8n、Server酱等）
    payload = {
      level: inspection.level,
      title,
      todayISO: inspection.todayISO,
      alerts: inspection.alerts,
      markdown: inspection.markdown,
      summary: report.summary,
    };
  }

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(config.timeoutMs ?? 8000),
    // 不跟随重定向：3xx 直接按失败处理，不把告警内容送到重定向目标（SSRF-23）。
    redirect: 'manual',
  });

  if (!res.ok) {
    const errBody = await readLimitedText(res, 16 * 1024).catch(() => '');
    throw new Error(`Webhook 推送失败 (${provider} HTTP ${res.status}): ${errBody}`);
  }

  return { sent: true, status: res.status };
}
