/**
 * 短剧真实快照导出脚本：把 DB 快照（经本地 API 读出）+ 热门剧静态文件
 * 归一化为清洗脚本的三路输入 ./data/raw/{charts,calendar,hot}.json。
 *
 * 口径（侦察报告 REPORT.md 裁决 4/5）：
 * - 只读本地 API（GET /api/drama/rankings、GET /api/drama/calendar），
 *   不直连生产 DB；热门剧直接读仓库静态文件 drama-featured.json。
 * - charts：榜单条目 metric（万）+ metricLabel 合成 metricText
 *   （如 "4946万热度" / "8485万最高热度" / "102万热搜"），保留原 rank；
 *   genre（单值）→ genres 数组；totalEpisodes → episodes；favorites/likes
 *   按原值透传（可为 null，清洗侧不参与比较）；榜单无平台/收费字段，
 *   缺失记审计，不得从详情页猜平台、不得编收费。
 * - calendar：视图的 days[].items → upcoming（带 releaseDate）；
 *   monthPending[].items → upcoming（expectedText "预计 M 月上线"）；
 *   recentChanges → rescheduled（releaseDate=to，previousDate=from）；
 *   recentlyDropped → justLaunched（expectedText 从 lastLabel 里截取
 *   "预计…"一段；leftReserveListAt 由 at 毫秒转 YYYY-MM-DD）。
 * - hot：drama-featured.json 原样映射（title / platformTitle →
 *   platforms / genres / episodes=max(episodesKnown,totalEpisodes) / url）；
 *   该文件无收费字段，monetization 留空记审计。
 *
 * 运行（先起本机 API，再导出；API 地址默认本机开发栈端口）：
 *   node scripts/exportDramaSnapshots.ts --api-base http://127.0.0.1:8790 --out ./data/raw
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FEATURED_REL_PATH = 'apps/web-overlay/src/navsphere/content/drama-featured.json';

interface RankingsView {
  lists?: Array<{
    kind: string;
    entries?: Array<{
      rank?: number;
      title?: string;
      detailUrl?: string;
      metric?: number | null;
      metricLabel?: string | null;
      favorites?: number | null;
      likes?: number | null;
      totalEpisodes?: number | null;
      genre?: string | null;
    }>;
  }>;
}

interface CalendarView {
  days?: Array<{
    items?: Array<{ title?: string; premiereDate?: string; reservations?: number | null; rawLabel?: string }>;
  }>;
  monthPending?: Array<{
    month?: number;
    items?: Array<{ title?: string; reservations?: number | null; rawLabel?: string }>;
  }>;
  recentlyDropped?: Array<{ title?: string; lastLabel?: string | null; lastDate?: string | null; at?: number }>;
  recentChanges?: Array<{ title?: string; from?: string | null; to?: string | null; at?: number }>;
}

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

function dateKeyFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function expectedTextFromLastLabel(lastLabel: string | null | undefined): string | undefined {
  if (!lastLabel) return undefined;
  const m = lastLabel.match(/预计[^/]*/);
  return m ? m[0].trim() : undefined;
}

export function buildRawInputs(
  rankings: RankingsView,
  calendar: CalendarView,
  featured: unknown
): {
  charts: Record<string, unknown>[];
  calendarPayload: Record<string, unknown>;
  hot: Record<string, unknown>[];
} {
  const charts: Record<string, unknown>[] = [];
  for (const list of rankings.lists ?? []) {
    for (const e of list.entries ?? []) {
      if (!e.title?.trim()) continue;
      const row: Record<string, unknown> = { title: e.title.trim() };
      if (typeof e.rank === 'number') row.rank = e.rank;
      // metric+metricLabel 合成 metricText；metric 为 null 时不编数字。
      if (typeof e.metric === 'number' && e.metricLabel) {
        row.metricText = `${e.metric}万${e.metricLabel}`;
      }
      if (typeof e.favorites === 'number') row.favorites = e.favorites;
      if (typeof e.likes === 'number') row.likes = e.likes;
      if (typeof e.totalEpisodes === 'number') row.episodes = e.totalEpisodes;
      if (e.genre) row.genres = [e.genre];
      if (e.detailUrl) row.url = e.detailUrl;
      charts.push(row);
    }
  }

  const upcoming: Record<string, unknown>[] = [];
  for (const day of calendar.days ?? []) {
    for (const item of day.items ?? []) {
      if (!item.title?.trim() || !item.premiereDate) continue;
      upcoming.push({ title: item.title.trim(), releaseDate: item.premiereDate });
    }
  }
  for (const group of calendar.monthPending ?? []) {
    for (const item of group.items ?? []) {
      if (!item.title?.trim() || typeof group.month !== 'number') continue;
      upcoming.push({
        title: item.title.trim(),
        expectedText: `预计${group.month}月上线`,
      });
    }
  }
  const rescheduled: Record<string, unknown>[] = [];
  for (const c of calendar.recentChanges ?? []) {
    if (!c.title?.trim()) continue;
    const row: Record<string, unknown> = { title: c.title.trim() };
    if (c.to) row.releaseDate = c.to;
    if (c.from) row.previousDate = c.from;
    rescheduled.push(row);
  }
  const justLaunched: Record<string, unknown>[] = [];
  for (const d of calendar.recentlyDropped ?? []) {
    if (!d.title?.trim()) continue;
    const row: Record<string, unknown> = { title: d.title.trim() };
    const expected = expectedTextFromLastLabel(d.lastLabel);
    if (expected) row.expectedText = expected;
    else if (d.lastDate) row.releaseDate = d.lastDate;
    if (typeof d.at === 'number') row.leftReserveListAt = dateKeyFromMs(d.at);
    justLaunched.push(row);
  }

  const hot: Record<string, unknown>[] = [];
  const list = (featured as { dramas?: unknown } | null)?.dramas;
  if (Array.isArray(list)) {
    for (const item of list) {
      const row = item as Record<string, unknown>;
      if (typeof row.title !== 'string' || !row.title.trim()) continue;
      const out: Record<string, unknown> = { title: (row.title as string).trim() };
      if (typeof row.platformTitle === 'string' && row.platformTitle) {
        out.platforms = [row.platformTitle];
      }
      if (Array.isArray(row.genres)) out.genres = row.genres;
      const ep = Math.max(
        typeof row.totalEpisodes === 'number' ? row.totalEpisodes : 0,
        typeof row.episodesKnown === 'number' ? row.episodesKnown : 0
      );
      if (ep > 0) out.episodes = ep;
      if (typeof row.url === 'string' && row.url) out.url = row.url;
      hot.push(out);
    }
  }

  return { charts, calendarPayload: { rescheduled, upcoming, justLaunched }, hot };
}

async function runCLI() {
  const args = process.argv.slice(2);
  const apiBase = getArg(args, '--api-base', 'http://127.0.0.1:8790').replace(/\/$/, '');
  const outDir = getArg(args, '--out', './data/raw');
  const featuredPath = getArg(args, '--featured', FEATURED_REL_PATH);

  const rankings = await fetchJson<RankingsView>(`${apiBase}/api/drama/rankings`);
  const calendar = await fetchJson<CalendarView>(`${apiBase}/api/drama/calendar`);
  const featuredRaw = fs.readFileSync(path.resolve(featuredPath), 'utf-8');
  const featured = JSON.parse(featuredRaw) as unknown;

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
    (calendarPayload.upcoming as unknown[]).length +
    (calendarPayload.rescheduled as unknown[]).length +
    (calendarPayload.justLaunched as unknown[]).length;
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
