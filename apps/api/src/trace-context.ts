/**
 * W3C Trace Context（traceparent）轻量解析（后端升级 §6.3）。
 *
 * 只做一件事：把上游（Next.js BFF / 反代 / 客户端）传来的 traceparent 头
 * 解析成 traceId，挂到请求日志上，让 BFF ↔ API ↔ MCP 三跳日志能按同一个
 * traceId 对账。零依赖手写解析——为一个请求头引入完整 OTel SDK 不划算，
 * 且本仓库的可观测性基因就是手写轻量（见 metrics.ts）。
 *
 * 行为约定（测试锁定）：
 *  - 合法 traceparent（`version-traceid-parentid-flags`，version≠ff、
 *    traceid 32 位小写 hex 且非全零、parentid 16 位小写 hex 且非全零、
 *    flags 2 位 hex）→ 返回 { traceId, parentId, sampled }；
 *  - 缺失 / 畸形 / 全零 traceid → 返回 null，调用方不挂 traceId 字段、
 *    不生成随机 traceId（自造 traceId 会让「上游没传」与「上游传了」在
 *    日志里不可区分，且无法与上游对账，宁缺毋滥）；
 *  - version 段允许未来版本（>00 时按 W3C 规范仍解析前四段，忽略多余段）；
 *  - 大写 hex 按 W3C 规范视为非法（规范要求小写），直接判畸形。
 */

export interface ParsedTraceparent {
  /** 32 位小写 hex 的 trace id */
  traceId: string;
  /** 16 位小写 hex 的父 span id */
  parentId: string;
  /** flags 的 sampled 位（flags & 01） */
  sampled: boolean;
}

const HEX_2 = /^[0-9a-f]{2}$/;
const HEX_16 = /^[0-9a-f]{16}$/;
const HEX_32 = /^[0-9a-f]{32}$/;
const ALL_ZERO_32 = "0".repeat(32);
const ALL_ZERO_16 = "0".repeat(16);

/**
 * 解析 traceparent 请求头。
 * @param header 原始头值（数组形态取首值；undefined/空串返回 null）
 * @returns 解析结果；缺失或畸形返回 null
 */
export function parseTraceparent(header: string | string[] | undefined): ParsedTraceparent | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0) return null;

  const parts = value.split("-");
  // version=00 必须恰好四段；未来版本允许尾随多余段（W3C 前向兼容）
  if (parts.length < 4) return null;
  const [version, traceId, parentId, flags] = parts as [string, string, string, string];
  if (!HEX_2.test(version) || version === "ff") return null;
  if (version === "00" && parts.length !== 4) return null;
  if (!HEX_32.test(traceId) || traceId === ALL_ZERO_32) return null;
  if (!HEX_16.test(parentId) || parentId === ALL_ZERO_16) return null;
  if (!HEX_2.test(flags)) return null;

  return {
    traceId,
    parentId,
    sampled: (parseInt(flags, 16) & 0x01) === 0x01,
  };
}
