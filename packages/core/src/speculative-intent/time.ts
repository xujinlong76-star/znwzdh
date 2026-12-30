
/**
 * 自然日期时间转时间戳 (yyyy-MM-dd / yyyy/MM/dd / yyyy-MM-dd HH:mm:ss 等)
 */
export function tryParseDateToTimestamp(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicit = trimmed.startsWith('date:') || trimmed.startsWith('dt:');
  const body = explicit ? trimmed.replace(/^(date:|dt:)\s*/, '') : trimmed;

  const m = body.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  const second = m[6] !== undefined ? Number(m[6]) : 0;

  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const d = new Date(year, month - 1, day, hour, minute, second);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }

  const ms = d.getTime();
  const sec = Math.floor(ms / 1000);
  const iso = d.toISOString();
  const localStr = d.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });

  return {
    type: 'date_to_ts',
    title: '日期时间转时间戳',
    subtitle: `${localStr} ➔ ${sec}s / ${ms}ms`,
    previewValue: `${sec} (秒) / ${ms} (毫秒)`,
    actionLabel: '复制秒级时间戳',
    copyValue: sec.toString(),
    details: {
      '标准时间': localStr,
      '秒级戳 (10位)': sec.toString(),
      '毫秒级戳 (13位)': ms.toString(),
      'UTC ISO': iso,
    },
  };
}

/**
 * 时间族检测器：Unix 时间戳转换、Cron 表达式解释。
 */
import type { SpeculativeIntentResult } from './types.ts'

/**
 * 时间戳意图解析（支持秒级 10 位与毫秒级 13 位）
 */
export function tryParseTimestamp(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  // 快捷词：`now` / `ts` / `timestamp` / `当前时间` = 此刻（空面板示例 chip
  // 与即输即算示例条都用 `now`；此前只有纯数字能进时间戳，`now` 是死 chip）。
  if (/^(now|ts|timestamp|当前时间)$/i.test(trimmed)) {
    const ms = Date.now();
    const date = new Date(ms);
    const iso = date.toISOString();
    const local = date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
    return {
      type: 'timestamp',
      title: 'Unix 时间戳转换',
      subtitle: '当前时间',
      previewValue: `${local} (${iso})`,
      actionLabel: '复制 ISO 时间',
      copyValue: iso,
      details: {
        '本地时间': local,
        'UTC 时间': iso,
        '相对时间': '刚刚',
        'Unix 秒': Math.floor(ms / 1000).toString(),
        'Unix 毫秒': ms.toString(),
      },
    };
  }
  const explicit = trimmed.startsWith('ts:') || trimmed.startsWith('time:');
  const numStr = explicit ? trimmed.replace(/^(ts:|time:)\s*/, '') : trimmed;

  if (!/^\d{10}(\d{3})?$/.test(numStr)) return null;

  const num = Number.parseInt(numStr, 10);
  if (Number.isNaN(num)) return null;

  const ms = numStr.length === 10 ? num * 1000 : num;
  const date = new Date(ms);

  // 合理性区间：2000 年至 2050 年之间
  if (date.getFullYear() < 2000 || date.getFullYear() > 2050) return null;

  const iso = date.toISOString();
  const local = date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const diffSec = Math.round((Date.now() - ms) / 1000);
  let relative = '';
  if (Math.abs(diffSec) < 60) relative = '刚刚';
  else if (Math.abs(diffSec) < 3600) relative = `${Math.floor(Math.abs(diffSec) / 60)} 分钟${diffSec > 0 ? '前' : '后'}`;
  else if (Math.abs(diffSec) < 86400) relative = `${Math.floor(Math.abs(diffSec) / 3600)} 小时${diffSec > 0 ? '前' : '后'}`;
  else relative = `${Math.floor(Math.abs(diffSec) / 86400)} 天${diffSec > 0 ? '前' : '后'}`;

  return {
    type: 'timestamp',
    title: 'Unix 时间戳转换',
    subtitle: `${numStr.length === 10 ? '秒级' : '毫秒级'}时间戳 · ${relative}`,
    previewValue: `${local} (${iso})`,
    actionLabel: '复制 ISO 时间',
    copyValue: iso,
    details: {
      '本地时间': local,
      'UTC 时间': iso,
      '相对时间': relative,
      'Unix 秒': Math.floor(ms / 1000).toString(),
      'Unix 毫秒': ms.toString(),
    },
  };
}

/** 单段 cron 字段结构校验：逗号列表，每项为 * / n / a-b，可带 /step（step>=1 且不超过段宽，a<=b，数值在段范围内） */
function isValidCronField(field: string, lo: number, hi: number): boolean {
  return field.split(',').every((item) => {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
    if (!m) return false;
    if (m[2] !== undefined) {
      const step = Number(m[2]);
      if (step < 1 || step > hi - lo + 1) return false;
    }
    if (m[1] === '*') return true;
    const nums = m[1]!.split('-').map(Number);
    const a = nums[0]!;
    const b = nums[1];
    if (a < lo || a > hi) return false;
    if (b !== undefined && (b < lo || b > hi || b < a)) return false;
    return true;
  });
}

const CRON_RANGES: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

/**
 * Cron 表达式解析与自然语言解释（仅标准 5 段；6 段含秒/年位语义不一，返回 null 回落普通搜索，不静默丢弃）
 */
export function tryParseCron(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  // 显式前缀或严格 5 段才判 cron，避免普通短串误触发
  const explicit = trimmed.startsWith('cron:');
  const body = explicit ? trimmed.slice(5).trim() : trimmed;
  const parts = body.split(/\s+/);
  if (parts.length !== 5) return null;

  // 基础 Cron 字符集校验（不支持 @daily/MON 等字母形态，含字母一律返回 null）
  if (/[A-Za-z@]/.test(body) && !explicit) return null;
  const validChars = /^[0-9\*\/\,\-]+$/;
  if (!parts.every(p => validChars.test(p))) return null;
  // 段结构校验：分0-59 时0-23 日1-31 月1-12 周0-7（步长0/倒置区间/空列表项均非法）
  for (let i = 0; i < 5; i++) {
    const [lo, hi] = CRON_RANGES[i]!;
    if (!isValidCronField(parts[i] ?? '', lo, hi)) return null;
  }

  const [min, hour, dom, mon, dow] = parts;
  let explanation = '定时执行任务: ';
  if (min === '*' && hour === '*') {
    explanation = '每分钟执行一次';
  } else if (min?.startsWith('*/')) {
    const step = min.slice(2);
    explanation = `每隔 ${step} 分钟执行一次`;
  } else if (hour?.startsWith('*/')) {
    const step = hour.slice(2);
    explanation = min === '0' ? `每隔 ${step} 小时执行一次` : `每隔 ${step} 小时的第 ${min} 分执行一次`;
  } else if (/^\d+$/.test(min ?? '') && /^\d+$/.test(hour ?? '') && dom === '*' && mon === '*' && dow === '*') {
    // 分钟位不一定为 0（如 "30 9 * * *"），此前固定写成 "9:00" 会把时间说错
    const h = String(Number(hour)).padStart(2, '0');
    const m = String(Number(min)).padStart(2, '0');
    explanation = h === '00' && m === '00' ? '每天午夜 00:00 执行一次' : `每天 ${h}:${m} 执行一次`;
  } else if (dow !== '*' && dom === '*') {
    explanation = `每周特定工作日/周末执行 (星期: ${dow})`;
  } else {
    explanation = `计划表达式: [分:${min} 时:${hour} 日:${dom} 月:${mon} 周:${dow}]`;
  }

  return {
    type: 'cron',
    title: 'Cron 定时任务表达式',
    subtitle: explanation,
    previewValue: body,
    actionLabel: '复制 Cron 语法',
    copyValue: body,
    details: {
      '标准格式': body,
      '语义释义': explanation,
      '分/时/日/月/周': parts.slice(0, 5).join(' | '),
    },
  };
}
