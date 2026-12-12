import { useCallback, useEffect, useState } from "react";import { onStorageChange, readRaw, writeRaw } from './browser-storage'

export const ALGORITHM_HUD_STORAGE_KEY = "navhub.algorithm-hud.v1";
export const ALGORITHM_HUD_CHANGE_EVENT = "navhub.algorithm-hud.v1:change";
export const ALGORITHM_HUD_CHANNEL_LABELS: Record<string, string> = {
  exact: "精确",
  fts: "全文",
  pinyin: "拼音",
  semantic: "语义",
  personal: "个性化",
  ctr: "点击偏好",
};

export type AlgorithmHudContributions = Record<
  string,
  { rank?: number; value?: number } | null | undefined
>;
type AlgorithmHudTopChannel = {
  channel: string;
  label: string;
  rank: number;
  value: number;
  text: string;
};

/**
 * 解析 localStorage 里存的算法 HUD 开关：只有 enabled 严格等于 true 才算开启，空值或解析失败返回 false。
 * @param raw 存储的原始字符串
 * @returns 是否开启算法 HUD
 */
export function parseAlgorithmHudStoredValue(
  raw: string | null | undefined,
): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { enabled?: unknown };
    return parsed?.enabled === true;
  } catch {
    return false;
  }
}

// 读算法 HUD 开关：服务端渲染或存储不可用时返回 false，不抛错
export function readAlgorithmHudEnabled(): boolean {
  try {
    if (typeof window === "undefined") return false;
    return parseAlgorithmHudStoredValue(
      readRaw(ALGORITHM_HUD_STORAGE_KEY),
    );
  } catch {
    return false;
  }
}

/**
 * 写算法 HUD 开关到 localStorage 并派发变更事件，同步所有监听方；存储不可用时静默失败。
 * @param enabled 是否开启算法 HUD
 */
export function writeAlgorithmHudEnabled(enabled: boolean): void {
  try {
    if (typeof window === "undefined") return;
    writeRaw(
      ALGORITHM_HUD_STORAGE_KEY,
      JSON.stringify({ enabled }),
    );
    window.dispatchEvent(new CustomEvent(ALGORITHM_HUD_CHANGE_EVENT));
  } catch {
    /* localStorage unavailable */
  }
}

// 格式化算法 HUD 数值：非有限数返回 null；≥0.1 保留 2 位小数，否则保留 3 位
export function formatAlgorithmHudValue(value: number): string | null {
  if (!Number.isFinite(value)) return null;
  return value >= 0.1 ? value.toFixed(2) : value.toFixed(3);
}

/**
 * 挑出贡献值最大的算法 HUD 渠道：按贡献值降序、rank 升序、渠道名字典序排，个性化关闭时排除 personal 渠道。
 * @param contributions 各渠道贡献值
 * @param options personalizationEnabled 为 false 时排除 personal 渠道
 * @returns 贡献最大的渠道及其展示文本，无有效渠道返回 null
 */
export function getTopAlgorithmHudChannel(
  contributions: AlgorithmHudContributions | null | undefined,
  options?: { personalizationEnabled?: boolean },
): AlgorithmHudTopChannel | null {
  if (!contributions) return null;
  const entries = Object.entries(contributions).filter(([channel, c]) => {
    if (!Object.hasOwn(ALGORITHM_HUD_CHANNEL_LABELS, channel)) return false;
    if (channel === "personal" && options?.personalizationEnabled === false)
      return false;
    return c != null && Number.isFinite(c.value);
  });
  if (entries.length === 0) return null;
  entries.sort(
    (a, b) =>
      (b[1]?.value ?? 0) - (a[1]?.value ?? 0) ||
      (a[1]?.rank ?? 999) - (b[1]?.rank ?? 999) ||
      a[0].localeCompare(b[0]),
  );
  const [channel, c] = entries[0];
  const value = c?.value ?? 0;
  const text = formatAlgorithmHudValue(value);
  if (text === null) return null;
  return {
    channel,
    label: ALGORITHM_HUD_CHANNEL_LABELS[channel],
    rank: c?.rank ?? 999,
    value,
    text: channel.toUpperCase() + " " + text,
  };
}

/**
 * 算法 HUD 开关 Hook：首屏读 localStorage，监听 storage 与变更事件同步，toggle 以 localStorage 为事实源单次取反。
 * @returns enabled 开关状态、mounted 是否已挂载、toggle 切换开关
 */
export function useAlgorithmHud(): {
  enabled: boolean;
  mounted: boolean;
  toggle: () => void;
} {
  const [enabled, setEnabled] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setEnabled(readAlgorithmHudEnabled());
    setMounted(true);
    // 从 localStorage 重读开关状态并同步到组件（跨标签页与外部写入时保持一致）
    const sync = () => setEnabled(readAlgorithmHudEnabled());
    const offStorageChange = onStorageChange(sync)
    window.addEventListener(ALGORITHM_HUD_CHANGE_EVENT, sync);
    return () => {
      offStorageChange()
      window.removeEventListener(ALGORITHM_HUD_CHANGE_EVENT, sync);
    };
  }, []);
  const toggle = useCallback(() => {
    // updater 内禁止副作用：React 可能对同一点击重复调用 updater，
    // 写存储放在 updater 内会使一次点击写入两次（先 true 后 false）。
    // 以 localStorage（事实源）为准单次取反写回。
    const next = !readAlgorithmHudEnabled();
    writeAlgorithmHudEnabled(next);
    setEnabled(next);
  }, []);
  return { enabled, mounted, toggle };
}
