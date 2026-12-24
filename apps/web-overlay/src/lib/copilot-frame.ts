// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/copilot-frame.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * Copilot 流式帧的唯一事实源（服务端写入与浏览器解析共用）。
 *
 * 为什么需要独立模块：帧协议只有四种类型（delta / reasoning / segment /
 * done，segment 为 P1-1 线A 1a 新增的已校验答案段），但过去两侧都靠
 * 字符串字面量硬抄。中枢新增帧类型而客户端不认时，表现不是报错，而是**内容静默丢失**
 * （草稿少一段、终稿永远等不到）。这里把类型白名单与运行时解析收敛到一处：
 * 服务端 `write()` 受 `CopilotFrame` 约束，客户端解析也必须经过 `parseCopilotFrame`。
 *
 * 为什么放在 core 而不是某个 app：解析逻辑要在 API 与浏览器两侧共用。
 * `apps/web` 是独立安装的 vendored 底座（不依赖 @navhub/*），因此
 * `apps/web-overlay/src/lib/copilot-frame.ts` 保留一份由
 * `scripts/sync-core-mirrors.mjs` 生成的逐字节镜像，由 core-mirror 闸门守住。
 *
 * 运行时校验刻意宽松：`done` 承载可变字段（引用、额度、建议、降级文案），
 * 只强制 `type` 与会直接影响渲染的两个字段（`reply` / `ok`），
 * 避免「多一个字段就整帧丢弃」；未知字段原样保留。
 */

export const COPILOT_FRAME_TYPES = ["delta", "reasoning", "segment", "done"] as const;

export type CopilotFrameType = (typeof COPILOT_FRAME_TYPES)[number];

/** 正文增量 */
export interface CopilotDeltaFrame {
  type: "delta";
  text: string;
}

/** 思维链增量（与正文分开，前端单独渲染） */
export interface CopilotReasoningFrame {
  type: "reasoning";
  text: string;
}

/**
 * 已校验的答案段增量（问问我的收藏的增量分段下发，P1-1 线A 1a）。
 *
 * 与 delta 的本质区别：delta 是未经校验的模型原文，segment 是服务端
 * 已过引用白名单校验的一句结论（候选外引用已删、外链已降级），
 * 前端可以放心渐进渲染；但它仍是草稿——权威终稿是 done，
 * 前端必须以 done 的 answer 校准（覆盖）已渲染的段。
 * citations 是本段引用的卡片（服务端引用表子集），供前端即时渲染引用。
 * 旧客户端不认识 segment 类型时 parseCopilotFrame 返回 null 并丢弃，
 * 退化为「只等 done」的旧行为，不丢终稿。
 */
export interface CopilotSegmentFrame {
  type: "segment";
  /** 段序号（从 0 起，按下发顺序） */
  index: number;
  segment: {
    text: string;
    citations: string[];
  };
  /** 本段引用卡片（形状随产品演进，这里只约束为数组） */
  citations?: unknown[];
}

/**
 * 权威终稿。字段随产品演进（reply / ok / error / code / model /
 * reasoningContent / citations / retrieval / suggestions / quota / degraded…），
 * 这里只约束类型，不逐字段建模。
 */
export interface CopilotDoneFrame {
  type: "done";
  [key: string]: unknown;
}

export type CopilotFrame =
  | CopilotDeltaFrame
  | CopilotReasoningFrame
  | CopilotSegmentFrame
  | CopilotDoneFrame;

// 是否为合法的 Copilot 帧类型（delta/reasoning/segment/done）
export function isCopilotFrameType(value: unknown): value is CopilotFrameType {
  return typeof value === "string" && (COPILOT_FRAME_TYPES as readonly string[]).includes(value);
}

/**
 * 解析一帧的 JSON 载荷（不含 SSE 的 `data:` 前缀）。
 *
 * 返回 null 表示「这不是可用帧」：坏 JSON、非对象、未知 `type`、
 * `delta`/`reasoning` 缺文本都会落到这里。调用方按「丢进度、不炸流」处理；
 * 安全性来自另一条不变量——没有合法 `done` 就按失败收口，草稿一律作废。
 */
export function parseCopilotFrame(raw: string): CopilotFrame | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!isCopilotFrameType(record.type)) return null;

  if (record.type === "delta" || record.type === "reasoning") {
    if (typeof record.text !== "string" || record.text.length === 0) return null;
    return { type: record.type, text: record.text };
  }

  if (record.type === "segment") {
    // 段帧直接进渲染：形状不合规就整帧丢弃（草稿少一段无妨，done 会校准），
    // 绝不把半截结构交给前端猜。
    const seg = record.segment as { text?: unknown; citations?: unknown } | null;
    if (!seg || typeof seg !== "object") return null;
    if (typeof seg.text !== "string" || seg.text.length === 0) return null;
    if (!Array.isArray(seg.citations) || seg.citations.some((c) => typeof c !== "string")) return null;
    if (typeof record.index !== "number" || !Number.isInteger(record.index) || record.index < 0) return null;
    if (record.citations !== undefined && !Array.isArray(record.citations)) return null;
    return {
      type: "segment",
      index: record.index,
      segment: { text: seg.text, citations: seg.citations as string[] },
      ...(Array.isArray(record.citations) ? { citations: record.citations } : {}),
    };
  }

  // done：只拦会让抽屉渲染崩溃的形状；未知扩展字段原样保留
  if (record.reply !== undefined && typeof record.reply !== "string") return null;
  if (record.ok !== undefined && typeof record.ok !== "boolean") return null;
  return record as CopilotDoneFrame;
}
