/**
 * 榜单页集数解析。
 *
 * 规则（保守）：取标题的全部出现位置，每处向后 1500 字符内找第一个
 * `(\d+)\s*集`；全部非空结果必须一致才采信，否则返回 null（不可解析，
 * 记 last_error，不通知）。榜单页的 head/meta/JSON-LD 区域常无集数，只有
 * 表格行有一无匹配也返回 null，不编数字。
 *
 * 集数合理性守卫（与 featured.ts 配置口径对齐，上限 100000）：资料站
 * 脏数据（改版串入年份、超长数字串）若首次检查就落为基线，此后真实
 * 集数永远不大于基线，追剧提醒静默永久失效——不合规一律返回 null，
 * 触发 last_error 待复核，不落脏基线。
 */
export function isPlausibleEpisode(n: number): boolean {
 return Number.isInteger(n) && n >= 1 && n <= 100000;
}

/** 外部日期字符串验真：须为真实存在的 YYYY-MM-DD 且年份在合理窗内，否则 null。 */
export function plausibleDateOrNull(s: string | null): string | null {
 if (s === null) return null;
 const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
 if (!m) return null;
 const year = Number(m[1]);
 const month = Number(m[2]);
 const day = Number(m[3]);
 if (year < 1990 || year > new Date().getUTCFullYear() + 1) return null;
 const dt = new Date(Date.UTC(year, month - 1, day));
 const real =
  dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
 return real ? s : null;
}
export function parseRankingEpisode(html: string, titleMatch: string): number | null {
 if (!html ||!titleMatch) return null;
 const values: number[] = [];
 let from = 0;
 for (;;) {
 const idx = html.indexOf(titleMatch, from);
 if (idx === -1) break;
 const match = html.slice(idx, idx + 1500).match(/(\d+)\s*集/);
 if (match) {
 const n = Number(match[1]);
 if (!isPlausibleEpisode(n)) return null;
 values.push(n);
 }
 from = idx + titleMatch.length;
}
 if (values.length === 0) return null;
 const first = values[0];
 if (first === undefined) return null;
 return values.every((value) => value === first)? first: null;
}
