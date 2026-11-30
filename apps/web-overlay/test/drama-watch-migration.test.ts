/**
 * 追剧 ID 迁移纯函数测试（2026-11-30 短剧重构 P1-7 / C 线）。
 *
 * 只测映射本身（lib/drama-watch-migration 的 buildDramaMigration）：
 * 旧 key（平台键 / reserved:: 键）按整标题匹配到统一 JSON 的 dr_ id，
 * 不改其它字段、不读写存储。落盘换键（useWatchlist.migrateKeys）与
 * 挂载时触发（DramaContent 的 effect）由真机复核覆盖。
 *
 * 真实 dr_ id 取自仓库里提交的 data/dist/dramas.unified.json
 * （2026-11-30 快照）；快照重生成后 id 会变，对应用例要同步改。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildDramaMigration } from "../src/lib/drama-watch-migration";
import {
  dramaKeyFor,
  dramaReservedKeyFor,
  type WatchEntry,
} from "../src/lib/watchlist";
import type { UnifiedDrama } from "../src/lib/drama-unified";

const HERE = dirname(fileURLToPath(import.meta.url));

function loadRealItems(): UnifiedDrama[] {
  const candidates = [
    join(HERE, "..", "..", "data", "dist", "dramas.unified.json"),
    join(HERE, "..", "..", "..", "data", "dist", "dramas.unified.json"),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error("找不到 data/dist/dramas.unified.json");
  return (JSON.parse(readFileSync(hit, "utf8")) as { items: UnifiedDrama[] }).items;
}

const ITEMS = loadRealItems();

const NOW = Date.now();

function entry(over: Partial<WatchEntry> & { title: string }): WatchEntry {
  return {
    key: dramaKeyFor("nav-hongguo", over.title),
    platformSiteId: "nav-hongguo",
    platformTitle: "红果短剧",
    playUrl: "https://www.hongguo.com",
    episode: 0,
    priority: "normal",
    cadence: { kind: "unknown" },
    remind: true,
    lastProgressAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

describe("buildDramaMigration：真实快照对照", () => {
  it("平台键与预约键都按整标题迁到 dr_ id，季由标题携带", () => {
    const entries = [
      entry({ title: "王妈在顾家当保姆后全家只会搞笑了", episode: 12 }),
      {
        ...entry({ title: "王妈在顾家当保姆后全家只会搞笑了第二季" }),
        key: dramaReservedKeyFor("王妈在顾家当保姆后全家只会搞笑了第二季"),
        platformSiteId: "",
        platformTitle: "平台待确认",
        playUrl: "",
        premiereDate: "2026-10-15",
      },
      entry({ title: "家里家外2", episode: 5 }),
    ];
    const { mapping, migratedCount, unmigrated } = buildDramaMigration(entries, ITEMS);
    expect(migratedCount).toBe(3);
    expect(unmigrated).toEqual([]);
    expect(mapping.get(dramaKeyFor("nav-hongguo", "王妈在顾家当保姆后全家只会搞笑了"))).toBe(
      "dr_237899ed65",
    );
    expect(
      mapping.get(dramaReservedKeyFor("王妈在顾家当保姆后全家只会搞笑了第二季")),
    ).toBe("dr_37cccd67c2");
    // S1 与 S2 是不同的 dr_ id，不再各说各话。
    expect(
      mapping.get(dramaKeyFor("nav-hongguo", "王妈在顾家当保姆后全家只会搞笑了")),
    ).not.toBe(
      mapping.get(dramaReservedKeyFor("王妈在顾家当保姆后全家只会搞笑了第二季")),
    );
    expect(mapping.get(dramaKeyFor("nav-hongguo", "家里家外2"))).toBe("dr_011ded4198");
  });

  it("写法差异兜底：空格与《》不影响匹配", () => {
    const entries = [
      entry({ title: "少夫人来自东北3" }),
      entry({ title: "《家里家外2》" }),
    ];
    const { mapping, unmigrated } = buildDramaMigration(entries, ITEMS);
    expect(unmigrated).toEqual([]);
    expect(mapping.get(dramaKeyFor("nav-hongguo", "少夫人来自东北3"))).toBe("dr_d322f97503");
    expect(mapping.get(dramaKeyFor("nav-hongguo", "《家里家外2》"))).toBe("dr_011ded4198");
  });

  it("快照没有的剧不迁移、不猜 id；已是 dr_ 的条目幂等跳过", () => {
    const entries = [
      entry({ title: "快照里没有的剧" }),
      entry({ title: "王妈在顾家当保姆后全家只会搞笑了", key: "dr_237899ed65" }),
    ];
    const { mapping, migratedCount, unmigrated } = buildDramaMigration(entries, ITEMS);
    expect(migratedCount).toBe(0);
    expect(mapping.size).toBe(0);
    expect(unmigrated.map((u) => u.title)).toEqual(["快照里没有的剧"]);
    expect(unmigrated[0].reason).toContain("统一 JSON 里没有同名剧");
  });

  it("两个旧条目撞同一个 dr_ id：只迁先建的，另一条留旧 key、不丢数据", () => {
    const entries = [
      entry({ title: "王妈在顾家当保姆后全家只会搞笑了" }),
      {
        ...entry({ title: "王妈在顾家当保姆后全家只会搞笑了" }),
        key: dramaKeyFor("nav-douyin", "王妈在顾家当保姆后全家只会搞笑了"),
        platformSiteId: "nav-douyin",
        platformTitle: "抖音",
      },
    ];
    const { mapping, migratedCount, unmigrated } = buildDramaMigration(entries, ITEMS);
    expect(migratedCount).toBe(1);
    expect(mapping.size).toBe(1);
    expect(unmigrated.map((u) => u.key)).toEqual([
      dramaKeyFor("nav-douyin", "王妈在顾家当保姆后全家只会搞笑了"),
    ]);
    expect(unmigrated[0].reason).toContain("已被另一条旧记录认领");
  });

  // 2026-11-30 E 线：重跑导出后 9→10（新增 少夫人来自东北2、夫人她专治不服2 两条续季关联）。
  it("10 组续季关联逐组可迁：每组的 S1 与续季都落到各自的 dr_ id", () => {
    const withS1 = new Set(ITEMS.filter((d) => d.season === 1).map((d) => d.normalizedBaseTitle));
    const linked = ITEMS.filter((d) => d.season > 1 && withS1.has(d.normalizedBaseTitle));
    expect(linked.length).toBe(10);
    const entries = linked.map((d) => entry({ title: d.title }));
    const { mapping, unmigrated } = buildDramaMigration(entries, ITEMS);
    expect(unmigrated).toEqual([]);
    for (const d of linked) {
      expect(mapping.get(dramaKeyFor("nav-hongguo", d.title))).toBe(d.id);
    }
  });
});
