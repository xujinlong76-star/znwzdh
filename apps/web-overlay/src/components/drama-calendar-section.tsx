"use client";

import { useMemo, useState } from "react";
import { useWatchlist } from "@/hooks/useWatchlist";
import { DramaRetryButton } from "@/components/drama-retry-button";
import { isReservedEntry } from "@/lib/watchlist";
import type { DramaDataState } from "@/hooks/useDramaData";
import {
  deriveUnifiedCalendar,
  type DramaUnifiedResponse,
  type UnifiedDrama,
} from "@/lib/drama-unified";
import { safeHref } from "@/lib/safe-url";
import { resolveDramaSources } from "@/lib/drama-sources";

/**
 * 开播日历区块（/drama 内；2026-11-30 短剧重构 P2-4 切到统一 JSON，
 * 排播情报站重组为展示层）。
 *
 * 数据来自 GET /api/drama/unified 的每日快照（构建时清洗产物），不再拉
 * 三路 live（useDramaCalendar / /api/hub/drama/calendar 保留作回退/调试，
 * /drama 页不再使用）。展示层只做重组（lib/drama-unified 的
 * deriveUnifiedCalendar，只按 schedule 既有字段分组）：
 * - 改档雷达置顶：schedule.previousDate 有值的剧（原定 → 改至）高亮置顶；
 * - 近 14 天时间轴：快照日起 14 天内有 releaseDate 的待播剧，按日分组；
 * - 月份 Tab 折叠：只有 expectedMonth、无 releaseDate 的待播剧按月分 Tab，
 *   一次只展开一个月；
 * - 刚开播：schedule.status === 'suspected_live'（离开预约榜的推断）；
 * - 延期未播：schedule.status === 'delayed'，折叠收起。
 * 日历不给单剧外链：快照没给剧在哪个平台播，乱指一个平台入口是误导。
 * 一键预约只按剧名 + dr_ id 把剧放进追剧清单预约态（平台待确认），
 * 不预填平台、不链平台入口；已预约 / 已在追的剧按钮置灰，不重复加。
 *
 * 与 live 的差异（预期、非 bug）：本次快照的原始日历只有 upcoming /
 * delayed（82 条），没有 justLaunched 与改档前日期输入——刚开播区与
 * 改档雷达本次无数据可排，只留诚实空态，不编记录；差异清单见 C 线回报。
 */

/**
 * 日历剧的一键预约按钮（U-377 + P1-7）：只按剧名预约，不指向平台入口。
 * 新写入用 dr_ id 作键；已预约（预约态）/ 已在追（平台态）时置灰，不重复加。
 */
function ReserveButton({
  drama,
  premiereDate,
}: {
  drama: UnifiedDrama;
  premiereDate: string | null;
}) {
  const watchlist = useWatchlist();
  const existing = watchlist.findByTitle(drama.title);
  if (existing && isReservedEntry(existing)) {
    return (
      <span className="mt-2 inline-flex rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
        已预约 · 平台待确认
      </span>
    );
  }
  if (existing) {
    return (
      <span className="mt-2 inline-flex rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
        已在追
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={Boolean(watchlist.storageBlocked)}
      onClick={() => watchlist.addReserved(drama.title, premiereDate, drama.id)}
      className="mt-2 inline-flex rounded-full bg-rose-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-50"
    >
      预约追剧
    </button>
  );
}

function CalendarCard({
  drama,
  dateLine,
  highlightRescheduled,
}: {
  drama: UnifiedDrama;
  dateLine: string;
  highlightRescheduled?: boolean;
}) {
  const rescheduled = Boolean(drama.schedule?.previousDate);
  return (
    <li
      className={
        rescheduled && highlightRescheduled
          ? "rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-3 shadow-sm"
          : "rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-3 shadow-sm"
      }
    >
      <span className="block text-sm font-medium">{drama.title}</span>
      <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">{dateLine}</span>
      {rescheduled && (
        <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          已改档
        </span>
      )}
      <ReserveButton
        drama={drama}
        premiereDate={drama.schedule?.releaseDate ?? null}
      />
    </li>
  );
}

export function DramaCalendarSection({
  unified,
}: {
  unified: DramaDataState<DramaUnifiedResponse>;
}) {
  return (
    <section aria-label="开播日历" className="mt-10">
      <h2 className="text-xl font-semibold">开播日历</h2>
      {unified.kind === "loading" ? (
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400" aria-busy="true">
          正在加载开播日历…
        </p>
      ) : unified.kind === "failed" ? (
        <div className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
          <p>开播日历这次没加载出来，点重试再拉一次；平台入口与热门剧不受影响。</p>
          <DramaRetryButton onRetry={unified.reload} />
        </div>
      ) : (
        <CalendarBody data={unified.data} onRetry={unified.reload} />
      )}
    </section>
  );
}

/** 日历脚注（PR1）：档期来源可见标注，预约榜名链接源页。 */
function CalendarSourceFootnote({ data }: { data: DramaUnifiedResponse }) {
  const sources = resolveDramaSources(data.sources);
  const calendarSource =
    sources.find((s) => s.kind === "calendar") ?? sources[sources.length - 1];
  return (
    <p className="mt-4 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
      档期来源：搜短剧预约榜每日快照；预计日期以平台官方为准，改档/延期为快照记录。{" "}
      {calendarSource ? (
        <a
          href={safeHref(calendarSource.url)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          {calendarSource.name}
        </a>
      ) : null}
    </p>
  );
}

function CalendarBody({ data, onRetry }: { data: DramaUnifiedResponse; onRetry: () => void }) {
  const calendar = useMemo(
    () => deriveUnifiedCalendar(data.items, data.snapshotDate),
    [data.items, data.snapshotDate],
  );
  const [month, setMonth] = useState<string | null>(null);
  const activeMonth = month ?? calendar.monthGroups[0]?.month ?? null;
  const activeGroup = calendar.monthGroups.find((g) => g.month === activeMonth) ?? null;

  if (data.status === "empty" || data.items.length === 0) {
    return (
      <div className="mt-4 rounded-xl border border-dashed border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900 p-4 text-sm text-zinc-600 dark:text-zinc-400">
        <p>开播日历暂无数据（本次快照为空），稍后再来。</p>
        <DramaRetryButton onRetry={onRetry} />
        <CalendarSourceFootnote data={data} />
      </div>
    );
  }

  return (
    <div>
      {/* 改档雷达置顶：有改档前日期的剧，高亮置顶。 */}
      <div className="mt-4">
        <h3 className="text-base font-semibold">改档雷达</h3>
        {calendar.rescheduled.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            本次快照无改档记录。
          </p>
        ) : (
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {calendar.rescheduled.map((drama) => (
              <CalendarCard
                key={drama.id}
                drama={drama}
                dateLine={`原定 ${drama.schedule?.previousDate ?? "未定"} → 改至 ${drama.schedule?.releaseDate ?? drama.schedule?.expectedMonth ?? "未定"}`}
                highlightRescheduled
              />
            ))}
          </ul>
        )}
      </div>

      {/* 近 14 天时间轴 */}
      {calendar.timeline.length === 0 ? (
        <p className="mt-6 text-sm text-zinc-600 dark:text-zinc-400">
          未来 14 天暂无精确到日的待上线剧；下面是只精确到月的档期。
        </p>
      ) : (
        <ul className="mt-6 space-y-4">
          {calendar.timeline.map((day) => (
            <li key={day.date}>
              <h3 className="text-base font-semibold">
                {day.label}
                <span className="ml-2 text-sm font-normal text-zinc-500 dark:text-zinc-400">
                  {day.date}
                </span>
              </h3>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {day.items.map((drama) => (
                  <CalendarCard
                    key={drama.id}
                    drama={drama}
                    dateLine={`预计 ${drama.schedule?.releaseDate} 上线`}
                    highlightRescheduled
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      {/* 月份 Tab 折叠 */}
      {calendar.monthGroups.length > 0 && (
        <div className="mt-6">
          <h3 className="text-base font-semibold">月份待定</h3>
          <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="待播月份">
            {calendar.monthGroups.map((group) => (
              <button
                key={group.month}
                type="button"
                role="tab"
                aria-selected={group.month === activeMonth}
                onClick={() => setMonth(group.month)}
                className={
                  group.month === activeMonth
                    ? "min-h-[44px] rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "min-h-[44px] rounded-full border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                }
              >
                {group.label}（{group.items.length}）
                {group.overdue ? " · 已过预计月份" : ""}
              </button>
            ))}
          </div>
          {activeGroup && (
            <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {activeGroup.items.map((drama) => (
                <CalendarCard
                  key={drama.id}
                  drama={drama}
                  dateLine={`${activeGroup.label}待上线`}
                  highlightRescheduled
                />
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 刚开播：离开预约榜的推断（快照未带该数据时只留诚实空态）。 */}
      <div className="mt-6">
        <h3 className="text-base font-semibold">刚开播</h3>
        {calendar.justLaunched.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            本次快照无刚开播记录。
          </p>
        ) : (
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {calendar.justLaunched.map((drama) => (
              <li
                key={drama.id}
                className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900 p-3 shadow-sm"
              >
                <span className="block text-sm font-medium">{drama.title}</span>
                <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
                  {drama.schedule?.leftReserveListAt
                    ? `离开预约榜：${drama.schedule.leftReserveListAt}`
                    : "离开预约榜"}
                </span>
                <ReserveButton drama={drama} premiereDate={drama.schedule?.leftReserveListAt ?? null} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 延期未播（折叠） */}
      {calendar.delayed.length > 0 && (
        <details className="mt-6">
          <summary className="cursor-pointer text-sm font-medium text-zinc-700 dark:text-zinc-300">
            延期未播（{calendar.delayed.length} 部）：预计月份已过，未确认开播
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
            {calendar.delayed.map((drama) => (
              <li key={drama.id}>
                《{drama.title}》原定 {drama.schedule?.expectedMonth} 上线
                <span className="ml-2 inline-flex align-middle">
                  <ReserveButton drama={drama} premiereDate={null} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <CalendarSourceFootnote data={data} />
    </div>
  );
}
