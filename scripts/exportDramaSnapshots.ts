/**
 * 短剧真实快照导出脚本：把 DB 快照（经本地 API 读出）+ 热门剧静态文件
 * 归一化为清洗脚本的三路输入 ./data/raw/{charts,calendar,hot}.json。
 *
 * 字段映射实现已移入 apps/api/src/drama/raw-inputs.ts 作为唯一实现，
 * 供 drama_unified_refresh 每日任务与本脚本共用；本文件只保留
 * 「读本地 API + 落盘 raw 三文件」的 CLI，并再导出 buildRawInputs。
 *
 * 口径：
 * - 只读本地 API（GET /api/drama/rankings、GET /api/drama/calendar），
 *   不直连生产 DB；热门剧直接读仓库静态文件 drama-featured.json。
 * - 映射细节（metricText 合成、calendar 分区映射、hot 映射与
 *   缺失记审计口径）见 raw-inputs.ts 文件头。
 *
 * 运行（先起本机 API，再导出；API 地址默认本机开发栈端口）：
 *   node scripts/exportDramaSnapshots.ts --api-base http://127.0.0.1:8790 --out ./data/raw
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRawInputs } from '../apps/api/src/drama/raw-inputs.ts';
import type { DramaCalendarView } from '../apps/api/src/drama/calendar.ts';
import type { DramaRankingsView } from '../apps/api/src/drama/ranking-lists.ts';

export { buildRawInputs };

const FEATURED_REL_PATH = 'apps/web-overlay/src/navsphere/content/drama-featured.json';

function getArg(args: string[], flag: string, def: string): string {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : def;
}

async function fetchJson<T>(url: string): Promise<T> {
  // 只读本地 API（见文件头口径）：30s 超时 + 不跟随重定向 + 16MB 上限（SSRF-27）。
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
    redirect: 'manual',
  });
  if (!res.ok) throw new Error(`GET ${url} 返回 HTTP ${res.status}`);
  const text = await readLimitedText(res, 16 * 1024 * 1024);
  return JSON.parse(text) as T;
}

/** 有界读响应文本：上限 maxBytes，超限抛错（不无界读入内存）。 */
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
        throw new Error(`响应体超过上限（${maxBytes} bytes）`);
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return out;
}

async function runCLI() {
  const args = process.argv.slice(2);
  const apiBase = getArg(args, '--api-base', 'http://127.0.0.1:8790').replace(/\/$/, '');
  const outDir = getArg(args, '--out', './data/raw');
  const featuredPath = getArg(args, '--featured', FEATURED_REL_PATH);

  const rankings = await fetchJson<DramaRankingsView>(`${apiBase}/api/drama/rankings`);
  const calendar = await fetchJson<DramaCalendarView>(`${apiBase}/api/drama/calendar`);
  const featuredRaw = fs.readFileSync(path.resolve(featuredPath), 'utf-8');
  const featured = JSON.parse(featuredRaw) as { dramas?: unknown };

  const { charts, calendarPayload, hot } = buildRawInputs(rankings, calendar, featured);

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'charts.json'), `${JSON.stringify(charts, null, 2)}\n`, 'utf-8');
  fs.writeFileSync(
    path.join(outDir, 'calendar.json'),
    `${JSON.stringify(calendarPayload, null, 2)}\n`,
    'utf-8'
  );
  fs.writeFileSync(path.join(outDir, 'hot.json'), `${JSON.stringify(hot, null, 2)}\n`, 'utf-8');

  const calCount =
    (calendarPayload.upcoming?.length ?? 0) +
    (calendarPayload.rescheduled?.length ?? 0) +
    (calendarPayload.justLaunched?.length ?? 0);
  console.log(
    `[exportDramaSnapshots] charts ${charts.length} / calendar ${calCount} / hot ${hot.length} -> ${outDir}`
  );
}

// 仅作为脚本直接执行时触发 CLI（Windows 路径归一化，见 adaptDramas.ts 注释）。
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runCLI().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
