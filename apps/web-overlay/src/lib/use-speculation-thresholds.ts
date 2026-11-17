/**
 * 推测预渲染阈值共享状态（Wave B ①）。
 *
 * SpeculationPanel（上方编译器）与 TrajectoryLab（下方沙箱）是同一
 * TabsContent 下的兄弟组件，此前各持一份本地 state（默认都是 0.82 /
 * 0.45），上方改阈值下方毫无反应，沙箱标题还谎称“统一 0.82”。
 * 两档阈值只活在这里，由 AlgorithmLab 壳调用一次、以 props 分发给两
 * 面板；常量本身不动（0.82 / 0.45 仍取自 lib/trajectory-hit）。
 */
import { useState } from 'react';
import {
  PREFETCH_CONFIDENCE_THRESHOLD,
  PRERENDER_CONFIDENCE_THRESHOLD,
} from './trajectory-hit';

export type SpeculationThresholds = {
  prerenderThreshold: number;
  setPrerenderThreshold: (value: number) => void;
  prefetchThreshold: number;
  setPrefetchThreshold: (value: number) => void;
};

export function useSpeculationThresholds(): SpeculationThresholds {
  const [prerenderThreshold, setPrerenderThreshold] = useState(PRERENDER_CONFIDENCE_THRESHOLD);
  const [prefetchThreshold, setPrefetchThreshold] = useState(PREFETCH_CONFIDENCE_THRESHOLD);
  return { prerenderThreshold, setPrerenderThreshold, prefetchThreshold, setPrefetchThreshold };
}
