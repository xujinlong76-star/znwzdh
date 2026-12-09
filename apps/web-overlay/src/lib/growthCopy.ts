import type { LevelConfig } from './growth.types';

/** 格式化等级权益列表（单一数据源） */
export function formatLevelPerks(config: LevelConfig): string[] {
  const perks = [
    `解锁「${config.title}」头衔`,
    `解锁${config.rewards.badge}`,
  ];
  if (config.rewards.catAction) {
    perks.push(
      config.rewards.catAction.startsWith('解锁')
        ? config.rewards.catAction
        : `解锁${config.rewards.catAction}`,
    );
  }
  return perks;
}

/**
 * 格式化任务 XP（实得前置 + 基础可追溯）。
 *
 * 结算真相（与 main growth.ts 一致，裁决见侦察报告 §七-1）：
 * 任务 XP 经 grantInto（growth.ts:1721）固定入账，addXp 本身不乘倍率，
 * 每日 +10 / 每周 +40 / 赛季 +60 均为固定值；倍率只放大使用类经验
 * （recordGrowthEvent / awardIdleMinute / recordDailyVisit）与专注浏览。
 * 因此调用方对全清宝箱 / 新手任务 / 本周里程碑必须传 applyMultiplier=false；
 * 「实得前置」展示只适用于结算实际放大的项（专注浏览等），不得把任务行
 * 实得写成基础 × 倍率（例如不得把固定 +10 展示为 +12）。
 */
export function formatTaskXp(baseXp: number, multiplier: number, applyMultiplier = true) {
  if (!applyMultiplier || multiplier <= 1) {
    return { primary: `+${baseXp} XP`, breakdown: null };
  }
  const actualXp = Math.round(baseXp * multiplier);
  return {
    primary: `+${actualXp} XP`,
    breakdown: `基础 ${baseXp} ×${multiplier}`,
  };
}

/** 格式化多轨联动标签（最多展示 1 个主标签 + 折叠计数） */
export function formatSyncBadge(tracks: string[]): {
  label: string | null;
  tooltip: string | null;
} {
  if (tracks.length === 0) return { label: null, tooltip: null };
  const [primary, ...rest] = tracks;
  const suffix = rest.length > 0 ? ` +${rest.length}` : '';
  return {
    label: `同步 · ${primary}${suffix}`,
    tooltip: `完成此动作将同步推进：${tracks.join('、')}`,
  };
}

/** 临门升级动态按钮文案 */
export function formatQuickUpgradeCta(remainingXp: number, shortAction: string): string {
  return `差 ${remainingXp} XP 升级 · ${shortAction} →`;
}
