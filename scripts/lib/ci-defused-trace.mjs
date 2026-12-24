/**
 * 撤防账文本的字段读取（自 ci-defused.mjs 抽出，file-line-ratchet 止增殖；纯函数，行为不变）。
 */

export const DEFUSED_ANNOTATION = "title=CI 门禁撤防::";
/** runner 改写后的注解前缀：`title` 被吃掉，只剩级别标记 */
export const RENDERED_ANNOTATION = /^##\[(?:warning|notice)\]/;
/** GitHub 日志行首的时间戳（精确到 7 位小数，末尾固定 Z） */
export const LOG_TIMESTAMP = /^[\d-]{10}T[\d:.]+Z\s+/;

// 从撤防账文本里读门禁总数与未跑成数；读不到返回 null
export function readCounts(text) {
  const all = /(\d+)\s*道门禁全部跑过/.exec(text);
  if (all) return { gateTotal: Number(all[1]), defused: 0 };
  const part = /(\d+)\s*道门禁里\s*(\d+)\s*道没跑成/.exec(text);
  if (part) return { gateTotal: Number(part[1]), defused: Number(part[2]) };
  return { gateTotal: null, defused: null };
}

// 从撤防账文本里读根因门禁 id、标签与种类；读不到返回空值
export function readBlocker(text) {
  // label 用惰性匹配：登记名里带全角括号（test-sqlite 的「根 typecheck（packages/* + apps/api）」），
  // 贪婪的 `[^（]+` 会停在第一个括号上 ⇒ 根因整条读不出来。
  const hit = /根因：(.+?)（id:\s*([A-Za-z0-9_-]+)）(判红|被取消)/.exec(text);
  if (hit) return { blocker: hit[2], blockerLabel: hit[1].trim(), blockerKind: hit[3] };
  if (/根因读不出来/.test(text)) return { blocker: null, blockerLabel: "读不出来", blockerKind: "" };
  return { blocker: null, blockerLabel: null, blockerKind: "" };
}

// 从撤防账文本里读未跑成的步骤 id 列表；读不到返回空数组
export function readIds(text) {
  const hit = /没跑成的步骤 id：([^；\n]+)/.exec(text);
  if (!hit) return [];
  return hit[1]
    .split("、")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 写侧追加的 `（分片 N 不适用：id1、id2）`：本分片不跑的门禁，不是不跑成 */
export function readNotApplicable(text) {
  const hit = /分片\s*\d+\s*不适用：([A-Za-z0-9_-]+(?:、[A-Za-z0-9_-]+)*)/.exec(text);
  if (!hit) return [];
  return hit[1]
    .split("、")
    .map((s) => s.trim())
    .filter(Boolean);
}

