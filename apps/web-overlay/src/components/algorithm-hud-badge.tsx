"use client";
import {
  getTopAlgorithmHudChannel,
  useAlgorithmHud,
} from "../lib/algorithm-hud";
import type { ReactNode } from "react";
import type { AlgorithmHudContributions } from "../lib/algorithm-hud";

/**
 * 算法贡献徽章：展示当前排序主导通道与贡献值，仅本地展示、不上报。
 * @param contributions 各通道贡献值
 * @param personalizationEnabled 是否开启个性化
 * @returns 徽章；未挂载、未开启或无主导通道时返回 null
 */
export function AlgorithmHudBadge({
  contributions,
  personalizationEnabled,
}: {
  contributions: AlgorithmHudContributions | null | undefined;
  personalizationEnabled?: boolean;
}): ReactNode {
  const { enabled, mounted } = useAlgorithmHud();
  if (!mounted || !enabled) return null;
  const top = getTopAlgorithmHudChannel(contributions, {
    personalizationEnabled,
  });
  if (!top) return null;
  return (
    <span
      data-testid="algorithm-hud-badge"
      data-channel={top.channel}
      title={
        "主导通道：" + top.label + "，贡献 " + top.text + "；仅本地展示，不上报"
      }
      className="inline-flex items-center rounded border border-zinc-300 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
    >
      {top.text}
    </span>
  );
}
