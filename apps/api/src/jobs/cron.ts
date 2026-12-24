/**
 * cron 纯函数（2026-12-16 自 jobs.ts 抽出，巨石冻结 2818 行止血）：
 * Runner 实际按 intervalMs 到期入队，这里只供管理端展示与测试判定
 * 「某 cron 表达式在某时刻是否到期」，无状态、无 env、无 I/O。
 */
import { DEFAULT_SCHEDULES, type JobKind } from "./schedules.ts";

/** 标准 5 段 cron 字面量（与 DEFAULT_SCHEDULES 别名一一对应，集中存放避免块注释提前闭合） */
const CRON_EXPRS = {
  X5MIN: "\u002a/5 \u002a \u002a \u002a \u002a",
  X30MIN: "\u002a/30 \u002a \u002a \u002a \u002a",
  HOURLY: "0 \u002a \u002a \u002a \u002a",
  X4H: "0 \u002a/4 \u002a \u002a \u002a",
  DAILY: "0 0 \u002a \u002a \u002a",
  DAILY3AM: "0 3 \u002a \u002a \u002a",
  DAILY4AM: "0 4 \u002a \u002a \u002a",
  DAILY5AM: "0 5 * * *",
  WEEKLY: "0 0 \u002a \u002a 0",
} as const;

/**
 * 取某任务的真实 cron 表达式。
 * 别名不在 CRON_EXPRS 里时原样返回——若原值不是 5 段，cronDue 会恒判 false
 * （任务看着已排期、实际永远不触发）。全量断言在 upgrade-batch1 的「cron 调度语义」。
 */
export function scheduleCronOf(kind: JobKind): string {
  const alias = DEFAULT_SCHEDULES[kind].cron as keyof typeof CRON_EXPRS;
  return CRON_EXPRS[alias] ?? alias;
}

/**
 * 最小 cron 匹配器（5 段：分 时 日 月 周；支持 *、步长、枚举与范围）。
 * 不引入 cron 依赖——调度精度到分钟级已满足全部任务类型。
 */
export function cronDue(cron: string, now: Date = new Date()): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const vals = [now.getMinutes(), now.getHours(), now.getDate(), now.getMonth() + 1, now.getDay()];
  const match = (expr: string | undefined, v: number, min: number, max: number): boolean => {
    if (expr === undefined || expr === "" || expr === "*") return true;
    for (const seg of expr.split(",")) {
      const step = seg.match(/^\*\/(\d+)$/);
      if (step) {
        const n = Number(step[1]);
        if (n > 0 && v % n === 0) return true;
        continue;
      }
      const range = seg.match(/^(\d+)-(\d+)(?:\/(\d+))?$/);
      if (range) {
        const lo = Math.max(min, Number(range[1]));
        const hi = Math.min(max, Number(range[2]));
        const st = Number(range[3] ?? 1);
        for (let x = lo; x <= hi; x += st) if (x === v) return true;
        continue;
      }
      if (/^\d+$/.test(seg) && Number(seg) === v) return true;
    }
    return false;
  };
  const bounds: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
  return parts.every((p, i) => match(p, vals[i] ?? 0, bounds[i]![0], bounds[i]![1]));
}
