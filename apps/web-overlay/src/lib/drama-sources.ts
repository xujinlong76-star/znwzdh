/**
 * 短剧来源标注回落常量（PR1）。
 *
 * 接口 sources 非空时用接口值；旧快照缺失、empty/failed 或全不合规
 * 时用本常量，保证页头/榜单/日历标注不消失。四条顺序固定
 * rebo→reso→shoucang→calendar，name 为 API 侧 sourceName，
 * 与 apps/api/src/drama/ranking-lists.ts、calendar.ts 字面量一致
 * （守卫 drama-source-attribution.test.ts 逐字比对，改一处须改两处）。
 */
import type { DramaSourceAttribution } from "./drama-unified";

/** 榜单总入口（页头来源链接，与 API 侧 RANKINGS_INDEX_URL 一致）。 */
export const DRAMA_SOURCE_INDEX_URL = "https://www.soduanju.com/paihang/index.html";

export const FALLBACK_DRAMA_SOURCES: DramaSourceAttribution[] = [
  { kind: "rankings", name: "搜短剧热播榜", url: "https://www.soduanju.com/paihang/rebo.html" },
  { kind: "rankings", name: "搜短剧热搜榜", url: "https://www.soduanju.com/paihang/reso.html" },
  { kind: "rankings", name: "搜短剧收藏榜", url: "https://www.soduanju.com/paihang/shoucang.html" },
  { kind: "calendar", name: "搜短剧预约榜", url: "https://www.soduanju.com/paihang/yuyue.html" },
];

/**
 * 解析要渲染的来源标注：接口值过滤掉形状不合规的条目后非空则用
 * 接口值，缺失/为空/全不合规用回落常量。渲染层仍须过 safeHref。
 */
export function resolveDramaSources(
  sources?: DramaSourceAttribution[] | null,
): DramaSourceAttribution[] {
  const valid = (sources ?? []).filter(
    (s) =>
      s &&
      (s.kind === "rankings" || s.kind === "calendar") &&
      typeof s.name === "string" &&
      s.name.trim() !== "" &&
      typeof s.url === "string" &&
      s.url.trim() !== "",
  );
  return valid.length > 0 ? valid : FALLBACK_DRAMA_SOURCES;
}
