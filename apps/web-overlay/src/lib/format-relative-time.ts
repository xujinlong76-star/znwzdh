/**
 * 相对时间（第 15 项：数据安全可见补完）。
 *
 * 主显相对时间（“3 天前”），副显绝对时间由调用方用
 * `formatAbsoluteTime` 渲染（固定 Asia/Shanghai，不跟服务器时区）。
 * 阈值：<1h 显示“刚刚/×分钟前”，<24h 显示“×小时前”，否则“×天前”；
 * 超 1 年以绝对时间为主；非法时间戳返回“—”。
 *
 * 绝对时间一律固定 Asia/Shanghai 渲染：本站面向中国用户，且同一时刻
 * 在 UTC 与 CST 部署上曾渲染出不同的 /hot title（:3000 渲染 UTC、
 * :3100 渲染 CST），跨端口比对须先换算；固定时区后与“×分钟前”
 * 标签的年龄换算（以同一时刻为基准）始终自洽。
 */
const ABSOLUTE_TIME_ZONE = "Asia/Shanghai";

const relativeFormat = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });

/**
 * 相对时间格式化：非法或 ≤0 的时间戳显示 —；未来时间戳按“刚刚”；1 分钟内刚刚、1 小时内按分钟、1 天内按小时、1 年内按天，超过 1 年显示绝对时间。
 * @param ts 毫秒时间戳，空值显示 —
 * @param now 当前时间，默认此刻
 * @returns 中文相对时间文案
 */
export function formatRelativeTime(ts: number | null | undefined, now = Date.now()): string {
  // 0 / 负数不是合法时间戳（Date.now() 恒 > 0）：脏数据不渲染成 1970 年日期。
  if (ts == null || typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
  const diffMs = now - ts;
  // 未来时间戳（时钟偏差）按“刚刚”处理，不显示负数
  if (diffMs < 0) return "刚刚";
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const year = 365 * day;
  if (diffMs < minute) return "刚刚";
  if (diffMs < hour) return relativeFormat.format(-Math.floor(diffMs / minute), "minute");
  if (diffMs < day) return relativeFormat.format(-Math.floor(diffMs / hour), "hour");
  if (diffMs < year) return relativeFormat.format(-Math.floor(diffMs / day), "day");
  return new Date(ts).toLocaleString("zh-CN", { hour12: false, timeZone: ABSOLUTE_TIME_ZONE });
}

/** 绝对时间副显（与通知页一致的格式；固定 Asia/Shanghai，不跟服务器时区）。
 * 带「北京时间」后缀（fullscan-1211 ⑧⑨）：裸时钟读数（如 23:15）会被
 * 误读成本地时间，时区必须写在明面上。 */
export function formatAbsoluteTime(ts: number | null | undefined): string {
  // 与 formatRelativeTime 同口径：0 / 负数是脏数据，不渲染成 1970 年日期；
  // 越界时间戳（如 1e20）的 Date 为 Invalid Date，toLocaleString 不抛错，
  // 必须显式判 NaN，否则英文 "Invalid Date（北京时间）" 会原样上屏。
  if (ts == null || typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "—";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return `${date.toLocaleString("zh-CN", { hour12: false, timeZone: ABSOLUTE_TIME_ZONE })}（北京时间）`;
  } catch {
    return "—";
  }
}
