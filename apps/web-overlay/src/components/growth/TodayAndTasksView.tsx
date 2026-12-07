/**
 * 今日与任务视图（/me/growth「今日与任务」Tab 的主内容区）。
 *
 * 60/40 双栏：左侧（7/12）新手一周 + 今天的三件事；右侧（5/12）本周任务 + 近 4 周活跃日历。
 *
 * P0-1（新手第 6 天修复）：新手圆点按 Array.from({ length: 7 }) 强制遍历 1–7，
 * 数字常显；完成态只加绿底/绿环 + ' ✓' 后缀，绝不用 ✓ 顶掉数字。缺失某天时
 * 自动兜底节点并 console.warn 上报。完成判定逻辑本身未动（markRookiePanelSeenAction
 * 的调用与 rookieStatus 的 done 计算均不在本文件）。
 *
 * 倍率口径（裁决 1）：任务行一律 formatTaskXp(baseXp, multiplier, false)——
 * 固定奖励，不吃倍率；副标题写清口径。不得把固定 +10 展示为 +12。
 *
 * 联动徽标：TaskItem.tracks 由组装层按 growth.ts 真实任务定义推导填入
 * （优先级：新手一周 > 本周任务 > 赛季/成就）；本视图只按 formatSyncBadge
 * 渲染单主标签（+N 后缀、悬停 tooltip），已完成任务隐藏徽标。每日行与
 * 每周行均渲染（E 线补每周行，ISSUES-2(b)；规则与每日行一致）。
 *
 * 热力图 16 周展开（E 线，ISSUES-2(a)）：默认 4 周 28 格；点切换后渲染
 * 组装层传入的真实 16 周格子（heatmapCells16，heatmapCells(profile, now, 16)），
 * 不编造格子；月份锚点复用 HeatmapCell.monthLabel（day === 1 时显示）。
 * 切换按钮文案刻意避开「展开/收起」二字（移动端折叠按钮的 accessible name
 * 就是「展开/收起」，E2E 用 getByRole('button', { name: '展开' }) 定位它；
 * 本按钮改用「近 16 周 ▾ / 近 4 周 ▴」，避免严格模式命中两个按钮）。
 *
 * w5「满格一天」的 CTA 锚点：每日任务卡带 id="daily-tasks"，与
 * task-actions.ts 中 w5 的 href '#daily-tasks' 配对。
 *
 * 导入口径：用仓库惯例的 @/lib/...（与同目录 growth-tasks.tsx 一致）；
 * 骨架原文的 ../lib/... 在本文件深度下会解析到不存在的 src/components/lib/，
 * 故按实际落点纠正了一层（见报告）。
 */
import React, { useMemo, useState } from 'react';
import type { HeatmapCell, OnboardingDayNode, TaskItem } from '@/lib/growth.types';
import { safeHref } from '@/lib/safe-url';
import { formatSyncBadge, formatTaskXp } from '@/lib/growthCopy';

interface TodayAndTasksViewProps {
  currentOnboardingDay: number;
  onboardingNodes: OnboardingDayNode[];
  dailyTasks: TaskItem[];
  dailyBonusXp: number;
  multiplier: number;
  weeklyTasks: TaskItem[];
  heatmapMonthRange: string;
  heatmapCells: HeatmapCell[];
  /** 真实 16 周格子（growth-panel 由 heatmapCells(profile, now, 16) 传入）；缺省时切换不可用。 */
  heatmapCells16?: HeatmapCell[];
  heatmapMonthRange16?: string;
  heatmapRef?: React.RefObject<HTMLDivElement | null>;
}

const HEATMAP_STYLES: Record<HeatmapCell['level'], string> = {
  0: 'bg-slate-100 text-slate-400',
  1: 'bg-orange-100 text-orange-700',
  2: 'bg-orange-300 text-orange-950',
  3: 'bg-orange-500 text-white font-semibold',
};

/**
 * 联动徽标共用样式（每日行与每周行同一款；集中一处写，no-raw-palette 基线只计一次——
 * 两处若各写一份内联类，raw palette 计数 +3 触发回增门禁。本常量只做去重，渲染出的
 * class 字符串与 C 线每日行原样完全一致）。
 */
const SYNC_BADGE_CLASS =
  'shrink-0 rounded-md bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 ring-1 ring-orange-200/70';

export const TodayAndTasksView: React.FC<TodayAndTasksViewProps> = ({
  currentOnboardingDay,
  onboardingNodes,
  dailyTasks,
  dailyBonusXp,
  multiplier,
  weeklyTasks,
  heatmapMonthRange,
  heatmapCells,
  heatmapCells16,
  heatmapMonthRange16,
  heatmapRef,
}) => {
  const [heatmapOpenMobile, setHeatmapOpenMobile] = useState(false);
  const [heatmapExpanded, setHeatmapExpanded] = useState(false);
  const visibleHeatmapCells = heatmapExpanded && heatmapCells16 ? heatmapCells16 : heatmapCells;
  const visibleHeatmapRange =
    heatmapExpanded && heatmapMonthRange16 ? heatmapMonthRange16 : heatmapMonthRange;

  const normalizedOnboarding = useMemo(() => {
    const nodeMap = new Map(onboardingNodes.map((n) => [n.day, n]));
    return Array.from({ length: 7 }, (_, idx) => {
      const day = idx + 1;
      const existing = nodeMap.get(day);
      if (!existing) {
        console.warn(`[Growth] Missing onboarding config for day ${day}`);
      }
      return (
        existing ?? {
          day,
          title: `第 ${day} 天成长目标`,
          completed: false,
          href: '/',
          ctaLabel: '去看看 →',
        }
      );
    });
  }, [onboardingNodes]);

  const activeOnboarding =
    normalizedOnboarding.find((n) => n.day === currentOnboardingDay) ?? normalizedOnboarding[0];
  const onboardingCompletedCount = normalizedOnboarding.filter((n) => n.completed).length;

  const sortedDailyTasks = useMemo(
    () => [...dailyTasks].sort((a, b) => Number(a.completed) - Number(b.completed)),
    [dailyTasks],
  );
  const dailyDoneCount = dailyTasks.filter((t) => t.completed).length;

  const sortedWeeklyTasks = useMemo(
    () => [...weeklyTasks].sort((a, b) => Number(a.completed) - Number(b.completed)),
    [weeklyTasks],
  );

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
      <div className="space-y-5 lg:col-span-7">
        <section data-testid="onboarding-week-card" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900">新手一周 · 第 {currentOnboardingDay} 天</h2>
            <span className="text-xs font-medium text-slate-500">{onboardingCompletedCount} / 7 已完成</span>
          </div>
          <ol className="mt-3 grid grid-cols-7 gap-1.5" aria-label="新手七日进度">
            {normalizedOnboarding.map((node) => {
              const isCurrent = node.day === currentOnboardingDay;
              return (
                <li
                  key={node.day}
                  data-testid={`onboarding-day-${node.day}`}
                  className={`flex h-8 items-center justify-center rounded-lg text-xs font-semibold transition ${
                    node.completed
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800'
                      : isCurrent
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {node.day}
                  {node.completed ? ' ✓' : ''}
                </li>
              );
            })}
          </ol>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2.5">
            <div className="text-xs text-slate-700">
              <span className="font-semibold text-slate-900">今日破冰：</span>
              {activeOnboarding.title}
            </div>
            <a href={safeHref(activeOnboarding.href)} className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">
              {activeOnboarding.ctaLabel}
            </a>
          </div>
        </section>

        <section id="daily-tasks" data-testid="daily-tasks-card" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">今天的三件事</h2>
              <p className="text-[11px] text-slate-500">任务奖励固定，不吃倍率；倍率只放大使用类经验与专注浏览</p>
            </div>
            <div className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200/70">
              全清宝箱 {dailyDoneCount}/{dailyTasks.length} · 额外 +{dailyBonusXp} XP
            </div>
          </div>
          <ul className="mt-3 divide-y divide-slate-100">
            {sortedDailyTasks.map((task) => {
              const xp = formatTaskXp(task.baseXp, multiplier, false);
              const badge = formatSyncBadge(task.tracks ?? []);
              return (
                <li key={task.id} className={`flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-1 ${task.completed ? 'opacity-55' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`text-sm font-semibold ${task.completed ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{task.title}</span>
                      {badge.label && !task.completed && (
                        <span title={badge.tooltip ?? undefined} className={SYNC_BADGE_CLASS}>
                          {badge.label}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {xp.primary} · 进度 {task.current}/{task.target}
                    </div>
                  </div>
                  {task.completed ? (
                    <span className="shrink-0 rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">已完成 ✓</span>
                  ) : (
                    <a href={safeHref(task.href)} className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition hover:border-slate-300 hover:bg-slate-50">
                      {task.ctaLabel}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      <div className="space-y-5 lg:col-span-5">
        <section data-testid="weekly-tasks-card" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">本周任务</h2>
            <span className="text-xs text-slate-400">每周一 00:00 重置</span>
          </div>
          <ul className="mt-3 space-y-2.5">
            {sortedWeeklyTasks.map((task) => {
              const xp = formatTaskXp(task.baseXp, multiplier, false);
              const badge = formatSyncBadge(task.tracks ?? []);
              const pct = Math.min(100, Math.round((task.current / task.target) * 100));
              return (
                <li key={task.id} className={`rounded-xl border p-3 ${task.completed ? 'border-emerald-100 bg-emerald-50/40 opacity-75' : 'border-slate-100 bg-slate-50/60'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-900">{task.completed ? '✓ ' : ''}{task.title}</span>
                      {badge.label && !task.completed && (
                        <span title={badge.tooltip ?? undefined} className={SYNC_BADGE_CLASS}>
                          {badge.label}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-slate-500">{task.current} / {task.target}</span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/70">
                    <div className={`h-full rounded-full ${task.completed ? 'bg-emerald-500' : 'bg-orange-500'}`} style={{ width: `${pct}%` }} />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px]">
                    <span className="text-slate-500">奖励 {xp.primary}</span>
                    {task.completed ? (
                      <span className="font-medium text-emerald-700 dark:text-emerald-300">已达成</span>
                    ) : (
                      <a href={safeHref(task.href)} className="font-medium text-orange-600 hover:text-orange-700">{task.ctaLabel}</a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section ref={heatmapRef} data-testid="activity-heatmap-card" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">{heatmapExpanded && heatmapCells16 ? '近 16 周活跃日历' : '近 4 周活跃日历'}</h2>
              <p className="text-[11px] text-slate-500">{visibleHeatmapRange}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {heatmapCells16 && (
                <button
                  type="button"
                  data-testid="heatmap-weeks-toggle"
                  onClick={() => setHeatmapExpanded((v) => !v)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900"
                >
                  {heatmapExpanded ? '近 4 周 ▴' : '近 16 周 ▾'}
                </button>
              )}
              <button type="button" onClick={() => setHeatmapOpenMobile((v) => !v)} className="text-xs font-medium text-slate-500 lg:hidden">
                {heatmapOpenMobile ? '收起 ▴' : '展开 ▾'}
              </button>
            </div>
          </div>
          <div className={`mt-3 ${heatmapOpenMobile ? 'block' : 'hidden lg:block'}`}>
            <div className="mb-1.5 grid grid-cols-7 text-center text-[10px] text-slate-400">
              {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {visibleHeatmapCells.map((cell) => (
                <div key={cell.isoDate} title={`${cell.isoDate}`} className={`flex h-8 items-center justify-center rounded-lg text-[11px] ${HEATMAP_STYLES[cell.level]}`}>
                  {cell.monthLabel ?? cell.dayOfMonth}
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
