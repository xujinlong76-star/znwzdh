/** 存量 JSON 列脏行降级：损坏/非预期形态不让整个管理端列表 500（同简报 payload 口径）。
 * 降级必须可观测：打 warn 只记字段上下文，绝不打印脏数据内容本身。 */
export function parseStoredJsonArray(value: unknown, field = "unknown"): unknown[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]")) as unknown;
    if (Array.isArray(parsed)) return parsed;
    console.warn("[crawl-operations] stored JSON degraded to [] (non-array)", { field });
    return [];
  } catch {
    console.warn("[crawl-operations] stored JSON degraded to [] (unparseable)", { field });
    return [];
  }
}
export function parseStoredJsonObject<T extends Record<string, unknown>>(value: unknown, field = "unknown"): T | null {
  if (value == null || value === "") return null;
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as T;
    console.warn("[crawl-operations] stored JSON degraded to null (non-object)", { field });
    return null;
  } catch {
    console.warn("[crawl-operations] stored JSON degraded to null (unparseable)", { field });
    return null;
  }
}
