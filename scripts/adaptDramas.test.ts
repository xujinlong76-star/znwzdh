/**
 * 短剧清洗管线 + 质量守卫断言（14 组，期望值冻结）。
 *
 * 数据源：./scripts/fixtures/ 下三路模拟 JSON（规格 3 合成夹具原文，数值与
 * live 不符是已知，以夹具内算术为准，不得拿 live 值改期望值）。
 * 注意：夹具必须放这里、不得读 ./data/raw/——data/raw 是真实导出与 CLI
 * 的输入目录，真实导出会覆盖它；2026-11-30 实测：真实导出覆盖 data/raw
 * 后 Test 1~7 全红（如 Test 7 期望 ['红果','抖音'] 实际 undefined），
 * 改读提交入库的 scripts/fixtures 后恢复 14/14。
 * 运行：node --test scripts/adaptDramas.test.ts（Node 24 原生，不用 tsx）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  adaptAndCleanDramas,
  parseSeriesIdentity,
  type CleaningReport,
  type RawCalendarPayload,
  type RawChartItem,
  type RawHotItem,
} from './adaptDramas.ts';
import {
  evaluateQualityGuard,
  sendWebhookNotification,
} from './qualityGuard.ts';

// 夹具目录与本文件同目录（不依赖 cwd，node --test 与 vitest 均可定位）。
const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
);
const TODAY = '2026-11-30';

const charts: RawChartItem[] = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, 'charts.json'), 'utf-8')
);
const calendar: RawCalendarPayload = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, 'calendar.json'), 'utf-8')
);
const hot: RawHotItem[] = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, 'hot.json'), 'utf-8')
);

const { dramas, report } = adaptAndCleanDramas({
  charts,
  calendar,
  hot,
  todayISO: TODAY,
});

const byBaseAndSeason = (base: string, season = 1) =>
  dramas.find((d) => d.normalizedBaseTitle === base && d.season === season);

test('1. 总体产出规模、去重计数与形态分布准确', () => {
  assert.deepEqual(report.summary.rawCounts, { charts: 3, calendar: 8, hot: 4 });
  assert.equal(report.summary.unifiedTotal, 12);
  assert.equal(report.summary.duplicatesMerged, 3);
  assert.equal(report.summary.liveActionCount, 9);
  assert.equal(report.summary.comicLongCount, 3);
  assert.equal(report.summary.sequelLinkedCount, 1);
});

test('2. 榜单口径拆分：热搜值剥离热播榜，且同口径按真实数值重排', () => {
  const heatBoard = dramas
    .filter((d) => d.chart?.metricType === 'heat')
    .sort((a, b) => a.chart!.rank - b.chart!.rank);
  const searchBoard = dramas
    .filter((d) => d.chart?.metricType === 'search_index')
    .sort((a, b) => a.chart!.rank - b.chart!.rank);

  // 热播榜：8485万 排 #1，4946万 排 #2
  assert.equal(heatBoard.length, 2);
  assert.equal(heatBoard[0].title, '好雨知时节');
  assert.equal(heatBoard[0].chart?.rank, 1);
  assert.equal(heatBoard[0].chart?.metricValue, 84850000);
  assert.equal(heatBoard[1].title, '王妈在顾家当保姆后全家只会搞笑了');
  assert.equal(heatBoard[1].chart?.rank, 2);

  // 热搜榜：《都市无敌霸主》已拆出并独立排名 #1
  assert.equal(searchBoard.length, 1);
  assert.equal(searchBoard[0].title, '都市无敌霸主');
  assert.equal(searchBoard[0].chart?.rank, 1);
  assert.equal(searchBoard[0].chart?.metricValue, 1820000);

  // 异常报告记录了 2 条榜单口径告警（最高热度 + 热搜值）
  assert.equal(report.anomalies.chartMetricSplits.length, 2);

  // 2026-11-30 E 线：统一 JSON 须携带峰值区分字段——原始 metric 文本含
  // “最高热度”的行（好雨 8485万最高热度）chart.isPeakMetric 为 true，
  // 普通热度行（王妈 4946万热度）与热搜行不写该字段；前端据此贴
  // 「历史峰值·待复核」徽章，非峰值行不贴。
  assert.equal(heatBoard[0].chart?.isPeakMetric, true);
  assert.equal(heatBoard[1].chart?.isPeakMetric, undefined);
  assert.equal(searchBoard[0].chart?.isPeakMetric, undefined);
  assert.equal(dramas.filter((d) => d.chart?.isPeakMetric === true).length, 1);
});

test('3. 同源异名重复条目合并去重（别叫姐姐2 / 别叫姐姐第二季）', () => {
  const sis2 = dramas.filter((d) => d.normalizedBaseTitle === '别叫姐姐');
  assert.equal(sis2.length, 1);
  assert.equal(sis2[0].season, 2);
  // 预计本月（11月）且退出预约榜，允许进入 suspected_live
  assert.equal(sis2[0].schedule?.status, 'suspected_live');

  const dupKeys = report.anomalies.duplicates.map((d) => d.key);
  assert.ok(dupKeys.includes('别叫姐姐#S2'));
  assert.ok(dupKeys.includes('风水之王#S2'));
  // 好雨知时节属于正常的跨源补全（标题一致、来源不同），不应误报为脏重复
  assert.ok(!dupKeys.includes('好雨知时节#S1'));
});

test('4. 远期退榜闸门拦截：预计明年 3 月/6 月上线不得误标为疑似开播', () => {
  const rose = byBaseAndSeason('疯犬玫瑰', 1);
  const track2 = byBaseAndSeason('暗夜错轨', 2);

  assert.equal(rose?.schedule?.status, 'upcoming');
  assert.equal(rose?.schedule?.expectedMonth, '2027-03');
  assert.equal(track2?.schedule?.status, 'upcoming');
  assert.equal(track2?.schedule?.expectedMonth, '2027-06');

  assert.equal(report.anomalies.farFutureIntercepted.length, 2);
});

test('5. 排播冲突仲裁 & 超期转延期 & 改档雷达保留', () => {
  // 风水之王2 同时在待播日历与退榜列表 -> 保留待播并记录退榜时间
  const fengshui2 = byBaseAndSeason('风水之王', 2);
  assert.equal(fengshui2?.schedule?.status, 'upcoming');
  assert.equal(fengshui2?.schedule?.releaseDate, '2026-12-12');
  assert.equal(fengshui2?.schedule?.leftReserveListAt, '2026-11-28');
  assert.equal(report.anomalies.scheduleConflicts.length, 1);

  // 王妈第二季原定 10 月未播 -> 自动转入 delayed，并与 S1 共享 normalizedBaseTitle
  const wangmaS1 = byBaseAndSeason('王妈在顾家当保姆后全家只会搞笑了', 1);
  const wangmaS2 = byBaseAndSeason('王妈在顾家当保姆后全家只会搞笑了', 2);
  assert.ok(wangmaS1 && wangmaS2);
  assert.equal(wangmaS2.schedule?.status, 'delayed');
  assert.equal(wangmaS2.schedule?.expectedMonth, '2026-10');
  assert.equal(report.anomalies.expiredMovedToDelayed.length, 1);

  // 首辅娇娘保留改档前的 previousDate，供前端改档雷达展示
  const shoufu = byBaseAndSeason('首辅娇娘', 1);
  assert.equal(shoufu?.schedule?.previousDate, '2026-12-01');
  assert.equal(shoufu?.schedule?.releaseDate, '2026-12-08');
});

test('6. 超长剧集与动态漫自动分流至 comic_long', () => {
  const heli = byBaseAndSeason('和离后我带女儿横扫魔域', 1);
  const moshen2 = byBaseAndSeason('魔神人生弃子问天', 2);
  const jianyu = byBaseAndSeason('剑域奇缘动态漫', 1);

  assert.equal(heli?.format, 'comic_long');
  assert.equal(moshen2?.format, 'comic_long');
  assert.equal(jianyu?.format, 'comic_long');
  assert.equal(report.anomalies.reclassifiedToComicLong.length, 3);
});

test('7. 跨源字段补全、平台/题材归一化与缺失率审计', () => {
  const haoyu = byBaseAndSeason('好雨知时节', 1);
  assert.deepEqual(haoyu?.platforms, ['红果', '抖音']);
  assert.equal(haoyu?.monetization, 'ad_free');
  assert.deepEqual(haoyu?.genres, ['爱情', '家庭伦理', '豪门家族']);

  // 缺失统计精确对齐
  assert.equal(report.dataQualityAudit.missingPlatformsCount, 4);
  assert.equal(report.dataQualityAudit.missingMonetizationCount, 7);
  assert.equal(report.dataQualityAudit.genreCounts['都市'], 2);
  assert.equal(report.dataQualityAudit.genreCounts['玄幻'], 2);
});

test('8. 确定性 ID 生成：不同季数写法与重跑不漂移', () => {
  const idA = parseSeriesIdentity('风水之王2').canonicalKey;
  const idB = parseSeriesIdentity('《风水之王》第二季').canonicalKey;
  assert.equal(idA, idB);

  const secondRun = adaptAndCleanDramas({ charts, calendar, hot, todayISO: TODAY });
  const firstIds = dramas.map((d) => d.id).sort();
  const secondIds = secondRun.dramas.map((d) => d.id).sort();
  assert.deepEqual(firstIds, secondIds);
});

// ============================================================================
// qualityGuard.ts 单元测试（阈值告警 / 基线突增 / Markdown 简报 / Webhook Mock）
// ============================================================================

/** 构造一份干净、指标全部健康的默认 CleaningReport，便于按需覆盖异常字段 */
function makeCleanReport(overrides?: {
  todayISO?: string;
  unifiedTotal?: number;
  missingPlatformsCount?: number;
  missingMonetizationCount?: number;
  missingGenresCount?: number;
  scheduleConflicts?: CleaningReport['anomalies']['scheduleConflicts'];
  farFutureIntercepted?: CleaningReport['anomalies']['farFutureIntercepted'];
  chartMetricSplits?: CleaningReport['anomalies']['chartMetricSplits'];
  duplicates?: CleaningReport['anomalies']['duplicates'];
}): CleaningReport {
  const total = overrides?.unifiedTotal ?? 100;
  return {
    generatedAt: '2026-11-30T02:00:00.000Z',
    todayISO: overrides?.todayISO ?? TODAY,
    summary: {
      rawCounts: { charts: 24, calendar: 80, hot: 20 },
      unifiedTotal: total,
      liveActionCount: Math.max(total - 2, 0),
      comicLongCount: total >= 2 ? 2 : 0,
      duplicatesMerged: 4,
      sequelLinkedCount: 2,
    },
    anomalies: {
      duplicates: overrides?.duplicates ?? [],
      chartMetricSplits: overrides?.chartMetricSplits ?? [],
      farFutureIntercepted: overrides?.farFutureIntercepted ?? [],
      scheduleConflicts: overrides?.scheduleConflicts ?? [],
      expiredMovedToDelayed: [],
      reclassifiedToComicLong: [],
    },
    dataQualityAudit: {
      missingPlatformsCount: overrides?.missingPlatformsCount ?? 5,
      missingMonetizationCount: overrides?.missingMonetizationCount ?? 5,
      missingGenresCount: overrides?.missingGenresCount ?? 5,
      genreCounts: { 爱情: 30, 都市: 20 },
    },
  };
}

interface CapturedRequest {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

/** 轻量无侵入 mock fetch，自动在回调结束后还原 globalThis.fetch */
async function withMockFetch(
  responder: (req: CapturedRequest) => Response,
  run: (captured: CapturedRequest[]) => Promise<void>
) {
  const originalFetch = globalThis.fetch;
  const captured: CapturedRequest[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const bodyText = typeof init?.body === 'string' ? init.body : '{}';
    const req: CapturedRequest = {
      url,
      method: init?.method ?? 'GET',
      body: JSON.parse(bodyText) as Record<string, unknown>,
    };
    captured.push(req);
    return responder(req);
  }) as typeof fetch;

  try {
    await run(captured);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('9. qualityGuard：全部指标健康时判定 OK 并输出完整 Markdown 简报', () => {
  const healthy = makeCleanReport();
  const inspection = evaluateQualityGuard(healthy, null);

  assert.equal(inspection.level, 'OK');
  assert.equal(inspection.hasBaseline, false);
  assert.equal(inspection.alerts.length, 0);

  assert.match(inspection.markdown, /# 短剧数据巡检简报（2026-11-30）/);
  assert.match(inspection.markdown, /🟢 正常（全部指标达标）/);
  assert.match(inspection.markdown, /平台 \*\*5\.0%\*\* ｜ 收费 \*\*5\.0%\*\* ｜ 题材 \*\*5\.0%\*\*/);
  assert.match(inspection.markdown, /首次运行（无历史基线）/);
  assert.ok(!inspection.markdown.includes('## 触发告警项'));
});

test('10. qualityGuard：绝对阈值 WARN / CRITICAL 分级、空抓与排播异常抽样', () => {
  // 场景 A：平台缺失 35% + 排播冲突 2 条 -> WARN
  const warnReport = makeCleanReport({
    missingPlatformsCount: 35,
    scheduleConflicts: [
      { title: '风水之王2', resolution: '保留待播状态并记录退榜时间' },
      { title: '朱门春闺2', resolution: '保留待播状态并记录退榜时间' },
    ],
  });
  const warnRes = evaluateQualityGuard(warnReport);

  assert.equal(warnRes.level, 'WARN');
  assert.equal(warnRes.alerts.length, 2);
  assert.ok(warnRes.alerts.every((a) => a.level === 'WARN'));
  assert.match(warnRes.markdown, /🟡 预警（存在指标波动）/);
  assert.match(warnRes.markdown, /## 触发告警项（2）/);
  assert.match(warnRes.markdown, /## 典型异常抽样/);
  assert.match(warnRes.markdown, /\[排播冲突\] 《风水之王2》/);

  // 场景 B：产出总量为 0（空抓） -> CRITICAL
  const emptyReport = makeCleanReport({
    unifiedTotal: 0,
    missingPlatformsCount: 0,
    missingMonetizationCount: 0,
    missingGenresCount: 0,
  });
  const emptyRes = evaluateQualityGuard(emptyReport);
  assert.equal(emptyRes.level, 'CRITICAL');
  assert.equal(emptyRes.alerts[0].metric, '统一产出剧集总量');

  // 场景 C：远期拦截 10 条 + 排播冲突 5 条 -> 均触发 CRITICAL
  const schedCritReport = makeCleanReport({
    scheduleConflicts: Array.from({ length: 5 }, (_, i) => ({
      title: `冲突剧${i + 1}`,
      resolution: '保留待播',
    })),
    farFutureIntercepted: Array.from({ length: 10 }, (_, i) => ({
      title: `远期剧${i + 1}`,
      targetMonth: '2027-06',
      reason: '晚于当前月份',
    })),
  });
  const schedCritRes = evaluateQualityGuard(schedCritReport);
  assert.equal(schedCritRes.level, 'CRITICAL');
  assert.equal(
    schedCritRes.alerts.filter((a) => a.category === 'schedule' && a.level === 'CRITICAL').length,
    2
  );
});

test('11. qualityGuard：基线环比突增与总量骤降（绝对缺失率未超 30% 也能抓出突增）', () => {
  // 基线：100 部，三项缺失率均为 5%
  const baseline = makeCleanReport({
    todayISO: '2026-11-29',
    unifiedTotal: 100,
    missingPlatformsCount: 5,
    missingMonetizationCount: 5,
    missingGenresCount: 5,
  });

  // 当日：75 部（总量降 25% -> WARN）
  // 平台缺失 15/75 = 20%（未到 30% 上限，但环比 +15% -> WARN）
  // 收费缺失 21/75 = 28%（未到 30% 上限，但环比 +23% -> CRITICAL）
  // 题材缺失 5/75 = 6.7%（环比 +1.7% -> 不告警）
  const current = makeCleanReport({
    todayISO: '2026-11-30',
    unifiedTotal: 75,
    missingPlatformsCount: 15,
    missingMonetizationCount: 21,
    missingGenresCount: 5,
  });

  const res = evaluateQualityGuard(current, baseline);

  assert.equal(res.hasBaseline, true);
  assert.equal(res.level, 'CRITICAL');
  assert.equal(res.alerts.length, 3);

  const volAlert = res.alerts.find((a) => a.category === 'volume');
  const platAlert = res.alerts.find((a) => a.metric === '播出平台缺失率');
  const monAlert = res.alerts.find((a) => a.metric === '收费模式缺失率');

  assert.equal(volAlert?.level, 'WARN');
  assert.equal(platAlert?.level, 'WARN');
  assert.equal(monAlert?.level, 'CRITICAL');

  assert.match(res.markdown, /已启用上次快照环比/);
  assert.match(res.markdown, /环比 \+15\.0%/);
  assert.match(res.markdown, /环比 \+23\.0%/);
});

test('12. Webhook 策略拦截：OK 态默认静默不请求，always 模式正常发出', async () => {
  const report = makeCleanReport();
  const okInspection = evaluateQualityGuard(report);

  await withMockFetch(
    () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    async (captured) => {
      // 默认 alert_only：应跳过且完全不触发 fetch
      const skipped = await sendWebhookNotification(okInspection, report, {
        url: 'https://example.com/hook',
      });
      assert.equal(skipped.sent, false);
      assert.match(skipped.skippedReason ?? '', /静默/);
      assert.equal(captured.length, 0);

      // 显式 always：正常 POST 通用 JSON 负载
      const forced = await sendWebhookNotification(okInspection, report, {
        url: 'https://example.com/hook',
        notifyOn: 'always',
      });
      assert.equal(forced.sent, true);
      assert.equal(forced.status, 200);
      assert.equal(captured.length, 1);
      assert.equal(captured[0].method, 'POST');
      assert.equal(captured[0].body.level, 'OK');
      assert.equal(captured[0].body.todayISO, TODAY);
    }
  );
});

test('13. Webhook 多渠道协议识别与加签验证（企业微信 / 钉钉 / 飞书）', async () => {
  const critReport = makeCleanReport({ missingPlatformsCount: 60 });
  const critInspection = evaluateQualityGuard(critReport);

  await withMockFetch(
    () => new Response(JSON.stringify({ errcode: 0 }), { status: 200 }),
    async (captured) => {
      // A. 企业微信自动识别
      await sendWebhookNotification(critInspection, critReport, {
        url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo_key',
      });
      assert.equal(captured[0].body.msgtype, 'markdown');
      assert.match(
        (captured[0].body.markdown as { content: string }).content,
        /🔴 严重告警/
      );

      // B. 钉钉自动识别 + URL HMAC-SHA256 加签校验
      const dtSecret = 'SEC_dingtalk_demo';
      await sendWebhookNotification(critInspection, critReport, {
        url: 'https://oapi.dingtalk.com/robot/send?access_token=demo_token',
        secret: dtSecret,
      });
      const dtUrl = new URL(captured[1].url);
      const dtTs = dtUrl.searchParams.get('timestamp');
      const dtSign = dtUrl.searchParams.get('sign');
      assert.ok(dtTs && dtSign);
      const expectedDtSign = crypto
        .createHmac('sha256', dtSecret)
        .update(`${dtTs}\n${dtSecret}`)
        .digest('base64');
      assert.equal(dtSign, expectedDtSign);
      assert.equal(captured[1].body.msgtype, 'markdown');
      assert.match(
        (captured[1].body.markdown as { title: string }).title,
        /^\[CRITICAL\] 短剧数据巡检简报/
      );

      // C. 飞书自动识别 + 红色严重告警卡片 + Body 加签校验
      const fsSecret = 'FS_feishu_demo';
      await sendWebhookNotification(critInspection, critReport, {
        url: 'https://open.feishu.cn/open-apis/bot/v2/hook/demo_hook',
        secret: fsSecret,
      });
      assert.equal(captured[2].body.msg_type, 'interactive');
      const card = captured[2].body.card as {
        header: { template: string; title: { content: string } };
      };
      assert.equal(card.header.template, 'red');
      assert.match(card.header.title.content, /^\[CRITICAL\]/);

      const fsTs = String(captured[2].body.timestamp ?? '');
      const expectedFsSign = crypto
        .createHmac('sha256', `${fsTs}\n${fsSecret}`)
        .update('')
        .digest('base64');
      assert.equal(captured[2].body.sign, expectedFsSign);
    }
  );
});

test('14. Webhook 异常响应处理：远端返回非 2xx 时抛出带渠道信息的错误', async () => {
  const warnReport = makeCleanReport({ missingPlatformsCount: 35 });
  const warnInspection = evaluateQualityGuard(warnReport);

  await withMockFetch(
    () => new Response('invalid webhook key', { status: 500 }),
    async () => {
      await assert.rejects(
        () =>
          sendWebhookNotification(warnInspection, warnReport, {
            url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=bad',
          }),
        /Webhook 推送失败 \(wecom HTTP 500\): invalid webhook key/
      );
    }
  );
});

test('15. 脏日期防护：假月/假日不直入排播，非法日降到月、非法月降 unknown', () => {
  const dirty = adaptAndCleanDramas({
    charts: [],
    hot: [],
    todayISO: TODAY,
    calendar: {
      upcoming: [
        { title: '假月剧', releaseDate: '2026-13-40', previousDate: '2026-13-01' },
        { title: '假日剧', releaseDate: '2027-02-31' },
        { title: '中文假月剧', releaseDate: '13月40日' },
        { title: '中文假日剧', releaseDate: '2月31日' },
        { title: '预期假月剧', expectedText: '预计13月上线' },
        { title: '闰年真日剧', releaseDate: '2028-02-29', previousDate: '2028-2-9' },
      ],
      justLaunched: [
        { title: '退榜脏日剧', releaseDate: '2026-11-20', leftReserveListAt: '2026-02-31' },
      ],
    },
  });
  const find = (base: string) =>
    dirty.dramas.find((d) => d.normalizedBaseTitle === base);

  // 非法月：releaseDate/expectedMonth/previousDate 全部不编造
  assert.equal(find('假月剧')?.schedule?.releaseDate, undefined);
  assert.equal(find('假月剧')?.schedule?.expectedMonth, undefined);
  assert.equal(find('假月剧')?.schedule?.previousDate, undefined);
  assert.equal(find('中文假月剧')?.schedule?.releaseDate, undefined);
  assert.equal(find('中文假月剧')?.schedule?.expectedMonth, undefined);
  assert.equal(find('预期假月剧')?.schedule?.expectedMonth, undefined);
  // 合法月非法日：只保留到月
  assert.equal(find('假日剧')?.schedule?.releaseDate, undefined);
  assert.equal(find('假日剧')?.schedule?.expectedMonth, '2027-02');
  assert.equal(find('中文假日剧')?.schedule?.releaseDate, undefined);
  assert.equal(find('中文假日剧')?.schedule?.expectedMonth, '2027-02');
  // 闰年真日期与 previousDate 归一化不受影响
  assert.equal(find('闰年真日剧')?.schedule?.releaseDate, '2028-02-29');
  assert.equal(find('闰年真日剧')?.schedule?.previousDate, '2028-02-09');
  // 退榜脏日期降为今日，不透传假日期
  assert.equal(find('退榜脏日剧')?.schedule?.leftReserveListAt, TODAY);
});
