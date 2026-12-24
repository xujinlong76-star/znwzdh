/**
 * 缩水保护判据（视频/导航/类目， 从 storage.ts 拆出，文件行数棘轮真实拆分）。
 * 纯函数与错误类原样移动，storage.ts 转出保持既有导入口径。
 */

/**
 * 视频库条目计数：顶层 items + 子分类 items。
 *
 * 口径与关系表同步（video-catalog.ts 的 flatten）保持一致，否则缩水保护
 * 会比错两把尺子——文档里 300 条、表里 320 条时按比例判定毫无意义。
 */
export function countVideoDocItems(data: unknown): number {
  const items = (data as { navigationItems?: any[] })?.navigationItems || [];
  return items.reduce((acc: number, c: any) => {
    return acc + (c.items?.length || 0) + (c.subCategories || []).reduce((s: number, sub: any) => s + (sub.items?.length || 0), 0);
  }, 0);
}

/** 触发缩水保护所需的最小存量（少于它说明多半是首次导入，不是覆盖写） */
export const VIDEO_SHRINK_MIN_BASELINE = 100;
/** 允许的最低保留比例：写入量低于存量的 80% 即视为疑似数据损毁 */
export const VIDEO_SHRINK_KEEP_RATIO = 0.8;

/** 一次疑似缩水的覆盖写：三个数字是给操作者做判断用的，缺一不可 */
export interface ShrinkVerdict {
  existingCount: number;
  incomingCount: number;
  minimumAllowed: number;
  /** 调用方声明的条数；二阶段确认时必填 */
  declaredExpectedCount?: number;
  /** 类目维度守卫的命中说明（站点判据未触发时它就是主因）；进 409 响应体与审计 diff */
  categoryViolation?: string;
}

export type VideoShrinkVerdict = ShrinkVerdict;

/** 纯函数：方便把「判定」和「拦截后的处置」分开测 */
export function evaluateVideoShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < VIDEO_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * VIDEO_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * VIDEO_SHRINK_KEEP_RATIO),
  };
}

export type VideoShrinkBlockCode =
  | "video_shrink_requires_confirmation"
  | "video_shrink_expected_count_required"
  | "video_shrink_expected_count_mismatch";

/**
 * 缩水保护拦下了一次写入。
 *
 * 409 而不是 500：这是一次「按设计被拒」的请求，客户端要能据此弹出确认框，
 * 而不是把它当成中枢故障重试。`code` 是给机器的，`message` 是给操作者的。
 */
export class VideoShrinkError extends Error {
  readonly code: VideoShrinkBlockCode;
  readonly verdict: ShrinkVerdict;
  // 构造缩水保护错误：消息按拦截原因拼装，含存量 / 写入 / 下限三数
  constructor(code: VideoShrinkBlockCode, verdict: ShrinkVerdict) {
    const { existingCount, incomingCount, minimumAllowed, declaredExpectedCount } = verdict;
    const base = `待写入 ${incomingCount} 条，少于库内 ${existingCount} 条的 80%（下限 ${minimumAllowed} 条）`;
    super(
      code === "video_shrink_requires_confirmation"
        ? `写入被视频库缩水保护拦下：${base}。若这确实是一次合法的大规模删除，请带 confirmLargeDeletion=true 且 expectedCount=${incomingCount} 重试`
        : code === "video_shrink_expected_count_required"
          ? `已确认大规模删除，但仍缺 expectedCount：${base}，expectedCount 必须填本次真实写入的 ${incomingCount} 条`
          : `expectedCount 与真实写入条数不一致：声明 ${declaredExpectedCount} 条，实际 ${incomingCount} 条（${base}），拒绝放行`,
    );
    this.name = "VideoShrinkError";
    this.code = code;
    this.verdict = verdict;
  }
  // 缩水保护是按设计被拒：HTTP 409
  get statusCode(): number {
    return 409;
  }
}

/** 两阶段确认的参数：视频库与导航快照写回共用 */
export interface ShrinkGuardOptions {
  /** 乐观并发版本（navigation 整树写）：与当前版本指纹不符时回 409 */
  ifVersion?: number | undefined;
  /** 二阶段确认的第一段：调用方明确知道这是一次大规模删除 */
  confirmLargeDeletion?: boolean | undefined;
  /**
   * 二阶段确认的第二段：调用方声明「我这次就是要写这么多条」。
   *
   * 必须与真实条数逐字相等，确认才有效——否则一个陈旧的确认框（或者一个
   * 无脑带 confirm=true 的脚本）可以把任意内容盖掉，保护就退化成了摆设。
   */
  expectedCount?: number | undefined;
  /** 确认放行后回调：身份与 IP 只有调用方知道，审计由它落笔 */
  onLargeDeletionConfirmed?: ((verdict: ShrinkVerdict) => void | Promise<void>) | undefined;
}

/* ------------------------- 导航快照写回的缩水保护 ------------------------- */

/**
 * 判据与视频库相同（100 基线 / 80% 保留率），但常量分开导出：
 * 两个域的「正常批量删除」频率不同，允许以后各自调参而不互相牵连。
 */
export const NAVIGATION_SHRINK_MIN_BASELINE = 100;
export const NAVIGATION_SHRINK_KEEP_RATIO = 0.8;

/**
 * 类目维度守卫（P0-1）的独立常量。
 *
 * 为什么需要：站点守卫盯的是站点数，纯类目树不受它保护——子类目整层被前端
 * 形状回归（丢 `subCategories` 字段）清掉时，站点若都挂在子类目下会跟着软删
 * （数量变化被站点守卫接住），但**挂在顶级类目下的类目树**（或站点都还在、
 * 只是挪了位置）完全绕过站点判据；而类目删除是物理删除，没有回收站。
 *
 *  - `NAV_CATEGORY_SHRINK_MIN_BASELINE`：类目基线判据的最小规模。类目总量远小
 *    于站点，照抄 100 基线等于永远不触发；20 是「值得为它保留整层结构」的量级。
 *  - `NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN`：子树清空探测的阈值。一个挂满
 *    ≥3 个托管子类目的可见类目被快照清零，真实运营极少这么干，形状回归却
 *    每次都长这样——与规模无关，任何库都受保护。
 */
export const NAV_CATEGORY_SHRINK_MIN_BASELINE = 20;
export const NAV_CATEGORY_SUBTREE_WIPE_MIN_CHILDREN = 3;

/**
 * 类目基线判据（纯函数）：与 evaluateNavigationShrink 同款 80% 保留率，
 * 但基线独立（20）——直接复用站点判据会把 100 基线带进来，类目总量
 * 通常不过十几二十个，那样等于永远不触发。
 */
export function evaluateCategoryShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < NAV_CATEGORY_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * NAVIGATION_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * NAVIGATION_SHRINK_KEEP_RATIO),
  };
}

/** 纯函数：基线是「当前可被这次快照删除的托管站点数」，不是全表站点数 */
export function evaluateNavigationShrink(existingCount: number, incomingCount: number): ShrinkVerdict | null {
  if (existingCount < NAVIGATION_SHRINK_MIN_BASELINE) return null;
  if (incomingCount >= existingCount * NAVIGATION_SHRINK_KEEP_RATIO) return null;
  return {
    existingCount,
    incomingCount,
    minimumAllowed: Math.ceil(existingCount * NAVIGATION_SHRINK_KEEP_RATIO),
  };
}

export type NavigationShrinkBlockCode =
  | "navigation_shrink_requires_confirmation"
  | "navigation_shrink_expected_count_required"
  | "navigation_shrink_expected_count_mismatch";

export class NavigationShrinkError extends Error {
  readonly code: NavigationShrinkBlockCode;
  readonly verdict: ShrinkVerdict;
  // 构造导航缩水保护错误：消息含存量 / 写入 / 下限，类目守卫命中时前置原因
  constructor(code: NavigationShrinkBlockCode, verdict: ShrinkVerdict) {
    const { existingCount, incomingCount, minimumAllowed, declaredExpectedCount } = verdict;
    const base = `待写入 ${incomingCount} 个站点，少于库内可托管站点 ${existingCount} 个的 80%（下限 ${minimumAllowed} 个）`;
    // 类目守卫命中时它才是主因（站点判据可能根本没触发），必须让人第一眼看到真实原因
    const catNote = verdict.categoryViolation ? `类目守卫命中：${verdict.categoryViolation}。` : "";
    super(
      code === "navigation_shrink_requires_confirmation"
        ? `${catNote}写入被导航快照缩水保护拦下：${base}。若这确实是一次合法的大规模删除，请带 confirmLargeDeletion=true 且 expectedCount=${incomingCount} 重试`
        : code === "navigation_shrink_expected_count_required"
          ? `${catNote}已确认大规模删除，但仍缺 expectedCount：${base}，expectedCount 必须填本次真实写入的 ${incomingCount} 个站点`
          : `${catNote}expectedCount 与真实写入条数不一致：声明 ${declaredExpectedCount} 个站点，实际 ${incomingCount} 个（${base}），拒绝放行`,
    );
    this.name = "NavigationShrinkError";
    this.code = code;
    this.verdict = verdict;
  }
  // 缩水保护是按设计被拒：HTTP 409
  get statusCode(): number {
    return 409;
  }
}
