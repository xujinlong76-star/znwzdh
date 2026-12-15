/**
 * 短剧三路数据适配与清洗 CLI（离线入口）。
 *
 * 清洗核心（字典 GENRE_ALIAS_MAP / PLATFORM_ALIAS_MAP、季解析、
 * adaptAndCleanDramas）已移入 apps/api/src/drama/adapt.ts 作为唯一
 * 实现，供 drama_unified_refresh 每日任务与本 CLI 共用；本文件只
 * 保留 CLI 入口并再导出核心符号，兼容既有单测导入路径
 * （scripts/adaptDramas.test.ts 从 './adaptDramas.ts' 导入）。
 *
 * 输入：./data/raw/ 下三路 JSON（charts.json / calendar.json / hot.json），
 *   由 scripts/exportDramaSnapshots.ts 从 DB 快照视图导出。
 * 输出：./data/dist/dramas.unified.json + cleaning-report.json + inspection-brief.md。
 * 本 CLI 不直连生产 DB（离线脚本）；线上每日刷新走 API 任务
 * drama_unified_refresh，口径与本 CLI 完全一致（同一核心）。
 *
 * 运行：node scripts/adaptDramas.ts --in ./data/raw --out ./data/dist --date 2026-11-30
 * （Node 24 原生跑 .ts；不用 tsx。main-module 判定用 fileURLToPath，
 *  规格原文的 `file://${process.argv[1]}` 在 Windows 上永远不等、CLI 不会执行。）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateQualityGuard,
  sendWebhookNotification,
  type WebhookProvider,
} from './qualityGuard.ts';
import {
  adaptAndCleanDramas,
  type CleaningReport,
  type RawCalendarPayload,
  type RawChartItem,
  type RawHotItem,
} from '../apps/api/src/drama/adapt.ts';

export * from '../apps/api/src/drama/adapt.ts';
// ============================================================================
// 6. CLI 入口：读取三路 JSON 并输出 dramas.unified.json + cleaning-report.json
//    + inspection-brief.md（规格 4 接入形态：先读旧 cleaning-report.json 作
//    环比基线再覆写；--fail-on-critical 默认关闭，只门禁数据发布步骤）
// ============================================================================

function readJsonSafe<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
}

async function runCLI() {
  const args = process.argv.slice(2);
  const getArg = (flag: string, def = '') => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
  };
  const hasFlag = (flag: string) => args.includes(flag);

  const rawDir = getArg('--in', './data/raw');
  const outDir = getArg('--out', './data/dist');
  const todayISO = getArg('--date', new Date().toISOString().slice(0, 10));
  const reportPath = path.join(outDir, 'cleaning-report.json');
  const baselinePath = getArg('--baseline', reportPath);

  // 1. 覆盖前先读取上一次报告作为环比基线
  const baselineReport = readJsonSafe<CleaningReport | null>(baselinePath, null);

  const charts = readJsonSafe<RawChartItem[]>(path.join(rawDir, 'charts.json'), []);
  const calendar = readJsonSafe<RawCalendarPayload>(path.join(rawDir, 'calendar.json'), {});
  const hot = readJsonSafe<RawHotItem[]>(path.join(rawDir, 'hot.json'), []);

  const { dramas, report } = adaptAndCleanDramas({ charts, calendar, hot, todayISO });

  // 2. 执行阈值巡检与 Markdown 简报生成
  const inspection = evaluateQualityGuard(report, baselineReport);

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'dramas.unified.json'),
    JSON.stringify({ snapshotDate: todayISO, total: dramas.length, items: dramas }, null, 2),
    'utf-8'
  );
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
  fs.writeFileSync(path.join(outDir, 'inspection-brief.md'), inspection.markdown, 'utf-8');

  console.log(`\n${inspection.markdown}\n`);

  // 3. 触发 Webhook 通知（支持 CLI 参数或环境变量 DRAMA_WEBHOOK_URL）
  // opt-in：无 URL 静默，不得编造 URL 或密钥。
  const webhookUrl = getArg('--webhook', process.env.DRAMA_WEBHOOK_URL ?? '');
  if (webhookUrl) {
    const provider = (getArg('--provider', process.env.DRAMA_WEBHOOK_PROVIDER ?? '') ||
      undefined) as WebhookProvider | undefined;
    const secret = getArg('--secret', process.env.DRAMA_WEBHOOK_SECRET ?? '') || undefined;
    const notifyOn = hasFlag('--always-notify') ? 'always' : 'alert_only';

    try {
      const res = await sendWebhookNotification(inspection, report, {
        url: webhookUrl,
        provider,
        secret,
        notifyOn,
      });
      console.log(
        res.sent
          ? `[Webhook] 已推送简报（HTTP ${res.status}）`
          : `[Webhook] 已跳过：${res.skippedReason}`
      );
    } catch (err) {
      console.error('[Webhook] 推送异常（不影响数据产出）：', err);
    }
  }

  // 4. CI/定时任务集成：若开启 --fail-on-critical，严重告警时返回非零退出码
  // 默认关闭，只门禁数据发布步骤，不进 CI 构建流程。
  if (hasFlag('--fail-on-critical') && inspection.level === 'CRITICAL') {
    process.exitCode = 2;
  }
}

// 仅作为脚本直接执行时触发 CLI（被单测 import 时不自动执行）。
// Windows 上 process.argv[1] 是反斜杠盘符路径，与 import.meta.url 的 file:///C:/…
// 形式永远对不上，故用 fileURLToPath 归一化后再比对（规格原文的 file:// 拼接
// 在 Windows 下恒为 false、CLI 不会执行）。
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runCLI().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
