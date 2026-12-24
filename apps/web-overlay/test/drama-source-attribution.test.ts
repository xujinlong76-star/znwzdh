/**
 * 短剧来源标注守卫（PR1）：可见层断言，剥注释与 title/aria-label 后
 * 才查文案——完整口径此前只在 DramaSourceBadge 的 title 里（hover-only），
 * 对源码裸 grep「搜短剧」在基线即假绿，故断言对象必须是剥 title 后的
 * 可见文本（线307 订正2）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

function readRepo(rel: string): string {
  const abs = join(repoRoot, rel);
  // 路径解析失败显式红，不静默跳过（守卫⑤口径）。
  expect(existsSync(abs), `守卫文件路径不存在: ${rel}`).toBe(true);
  return readFileSync(abs, "utf8");
}

/** 剥块注释/整行注释与 title、aria-label 属性，留下可见层近似文本。 */
function visibleLayer(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/\btitle="[^"]*"/g, "")
    .replace(/\btitle=\{[^}]*\}/g, "")
    .replace(/\baria-label="[^"]*"/g, "")
    .replace(/\baria-label=\{[^}]*\}/g, "");
}

const dramaContent = () =>
  visibleLayer(readRepo("apps/web-overlay/src/components/drama-content.tsx"));
const rankingsSection = () =>
  visibleLayer(
    readRepo("apps/web-overlay/src/components/drama-rankings-section.tsx"),
  );
const calendarSection = () =>
  visibleLayer(
    readRepo("apps/web-overlay/src/components/drama-calendar-section.tsx"),
  );
const homeCinema = () =>
  visibleLayer(readRepo("apps/web-overlay/src/components/home-drama-cinema.tsx"));

describe("短剧来源标注可见层（守卫①②③④）", () => {
  it("① 页头可见行含数据来源/不存储不播放/版权，榜单与日历脚注可见", () => {
    const header = dramaContent();
    expect(header).toContain("数据来源：榜单与开播档期来自");
    expect(header).toContain("公开榜单与预约榜的每日快照");
    expect(header).toContain("仅供参考、以原站为准");
    expect(header).toContain("本站不存储、不播放视频，点开剧名在原站查看");
    expect(header).toContain("剧名与榜单信息版权归原权利方所有");
    // badge title 全文保留（升级可见、非删口径）
    expect(readRepo("apps/web-overlay/src/components/drama-content.tsx")).toContain(
      "数据口径：榜单与排播来自搜短剧公开榜单与预约榜的每日快照",
    );
    expect(rankingsSection()).toContain(
      "榜单来源：搜短剧热播榜 / 热搜榜（收藏榜按快照内收藏数排序，非源站原榜）；热度为快照当日数值。",
    );
    expect(calendarSection()).toContain(
      "档期来源：搜短剧预约榜每日快照；预计日期以平台官方为准，改档/延期为快照记录。",
    );
  });

  it("② 页头源站链接走 safeHref + target/rel，榜单/日历脚注链接同口径", () => {
    const header = dramaContent();
    expect(header).toContain("href={safeHref(DRAMA_SOURCE_INDEX_URL)}");
    expect(header).toContain('target="_blank"');
    expect(header).toContain('rel="noopener noreferrer"');
    expect(rankingsSection()).toContain("href={safeHref(currentSource.url)}");
    expect(calendarSection()).toContain("href={safeHref(calendarSource.url)}");
    expect(calendarSection()).toContain('rel="noopener noreferrer"');
  });

  it("③ failed/empty 时页头标注仍渲染（回落常量），创作者专区仍渲染", () => {
    const header = dramaContent();
    // 标注行无条件渲染在页头；非 ready（loading/failed/empty）时
    // sources 传 undefined，由 resolveDramaSources 回落常量保标注不消失。
    expect(header).toContain("<DramaSourceAttribution");
    expect(header).toContain(
      'unified.kind === "ready" ? unified.data.sources : undefined',
    );
    // 创作者组剔除待点选、隔离不预设：专区与分流必须仍在。
    expect(header).toContain("片方与创作者入口");
    expect(header).toContain('s.group === "creators"');
  });

  it("④ 首页含本站不播放视频、保留编辑序口径、无假来源标注", () => {
    const home = homeCinema();
    expect(home).toContain(
      "平台入口为站内收录的外链，本站不播放视频，点开在原平台观看；海报为装饰图、非剧照。真榜单与档期见短剧专区，来源在专区页标注。",
    );
    expect(home).toContain("暂不冒充播放量榜单");
    // 首页榜是编辑序，禁标搜短剧榜单来源。
    expect(home).not.toMatch(/榜单来源|数据来源[:：]?\s*搜短剧/);
  });
});

describe("回落常量与 API 侧字面量一致（守卫⑤）", () => {
  it("四榜 name=sourceName、顺序 rebo→reso→shoucang→calendar，url 与 API 常量相等", () => {
    const rankingLists = readRepo("apps/api/src/drama/ranking-lists.ts");
    const calendar = readRepo("apps/api/src/drama/calendar.ts");
    const fallback = readRepo("apps/web-overlay/src/lib/drama-sources.ts");

    const apiRankings = [
      ...rankingLists.matchAll(
        /kind: "(rebo|reso|shoucang)"[\s\S]*?url: "([^"]+)"[\s\S]*?sourceName: "([^"]+)"/g,
      ),
    ].map((m) => ({ kind: m[1], url: m[2], sourceName: m[3] }));
    expect(apiRankings.map((r) => r.kind)).toEqual(["rebo", "reso", "shoucang"]);

    const yuyueUrl = calendar.match(/YUYUE_URL = "([^"]+)"/)?.[1];
    const yuyueName = calendar.match(/YUYUE_SOURCE_NAME = "([^"]+)"/)?.[1];
    const indexUrl = rankingLists.match(/RANKINGS_INDEX_URL = "([^"]+)"/)?.[1];
    expect(yuyueUrl).toBeTruthy();
    expect(yuyueName).toBeTruthy();
    expect(indexUrl).toBeTruthy();

    const entries = [
      ...fallback.matchAll(
        /\{\s*kind: "(rankings|calendar)",\s*name: "([^"]+)",\s*url: "([^"]+)"\s*\}/g,
      ),
    ].map((m) => ({ kind: m[1], name: m[2], url: m[3] }));
    expect(entries).toEqual([
      ...apiRankings.map((r) => ({
        kind: "rankings",
        name: r.sourceName,
        url: r.url,
      })),
      { kind: "calendar", name: yuyueName, url: yuyueUrl },
    ]);
    expect(fallback).toContain(`DRAMA_SOURCE_INDEX_URL = "${indexUrl}"`);
  });

  it("resolveDramaSources：接口非空用接口值，缺失/为空/全不合规用回落常量", async () => {
    const mod = await import("../src/lib/drama-sources");
    const fromApi = [
      {
        kind: "rankings" as const,
        name: "搜短剧热播榜",
        url: "https://www.soduanju.com/paihang/rebo.html",
      },
    ];
    expect(mod.resolveDramaSources(fromApi)).toEqual(fromApi);
    expect(mod.resolveDramaSources(undefined)).toEqual(mod.FALLBACK_DRAMA_SOURCES);
    expect(mod.resolveDramaSources([])).toEqual(mod.FALLBACK_DRAMA_SOURCES);
    expect(mod.FALLBACK_DRAMA_SOURCES).toHaveLength(4);
    expect(mod.FALLBACK_DRAMA_SOURCES.map((s) => s.kind)).toEqual([
      "rankings",
      "rankings",
      "rankings",
      "calendar",
    ]);
  });
});
