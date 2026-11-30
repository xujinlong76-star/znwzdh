export interface LevelConfig {
  level: number;
  title: string;
  requiredXp: number;
  badgeTier: string;
  themeAccent: string;
  rewards: {
    titleUnlock: string;
    badge: string;
    catAction?: string;
  };
}

export interface GrowthMetrics {
  todayXp: number;
  dailyXpCap: number;
  focusMinutes: number;
  focusGoalMinutes: number;
  focusRewardXp: number;
  multiplier: number;
  nextMultiplierHint: string;
  freezeCards: number;
  freezeCardHint: string;
  recent7Days: { dateLabel: string; active: boolean }[];
}

export interface TaskItem {
  id: string;
  title: string;
  description?: string;
  current: number;
  target: number;
  baseXp: number;
  completed: boolean;
  href: string;
  ctaLabel: string;
  tracks?: string[];
}

export interface OnboardingDayNode {
  day: number;
  title: string;
  completed: boolean;
  href: string;
  ctaLabel: string;
}

export interface HeatmapCell {
  isoDate: string;
  dayOfMonth: number;
  monthLabel?: string;
  level: 0 | 1 | 2 | 3;
}
