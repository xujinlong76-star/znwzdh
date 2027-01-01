/**
 * 场景包索引页的纯函数守卫（2026-12-03 场景包增强）。
 *
 * 三件事都曾在评审里被点名，全部落在这里锁住：
 *  1. 分类兜底：旧版中枢不下发 group 时，24 个场景也必须各回各类，不能全落「生活娱乐」；
 *  2. 步骤胶囊文案：卡片上不重复「第一步：」，否则胶囊又回到被截断的长文本；
 *  3. 搜索命中：搜「PPT」「简历」这类词要真能筛到，空查询返回全部。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import {
  LEGACY_GROUP_BY_ID,
  SCENE_GROUP_TABS,
  costLabel,
  groupOfScene,
  groupTitle,
  levelLabel,
  matchesSceneQuery,
  pickSceneSiblings,
  stepShortLabel,
} from "../src/components/scenes/scene-groups";

const baseScene = {
  id: "write-novel",
  title: "写小说",
  description: "写网络小说的起步路径",
  intro: "我想写网络小说",
  stepLabels: ["第一步：找灵感看热门榜", "第二步：选平台投稿签约", "第三步：AI 辅助写作"],
  stepCount: 3,
  resolvedStepCount: 3,
  siteCount: 12,
  updatedAt: null,
};

describe("分类兜底与 Tab", () => {
  it("中枢下发 group 时以中枢为准", () => {
    expect(groupOfScene({ id: "write-novel", group: "media" })).toBe("media");
    expect(groupOfScene({ id: "make-ppt", group: "office" })).toBe("office");
  });

  it("旧中枢缺 group 时按 id 兜底，不会全落生活娱乐", () => {
    expect(groupOfScene({ id: "make-drama" })).toBe("ai");
    expect(groupOfScene({ id: "make-ppt" })).toBe("office");
    expect(groupOfScene({ id: "write-novel" })).toBe("media");
    expect(groupOfScene({ id: "write-code" })).toBe("study");
    expect(groupOfScene({ id: "travel-plan" })).toBe("life");
  });

  it("兜底表每个分类都非空，且 Tab 与分类口号一致", () => {
    for (const tab of SCENE_GROUP_TABS) {
      if (tab.id === "all") continue;
      expect(groupTitle(tab.id)).toBe(tab.title);
      const n = Object.values(LEGACY_GROUP_BY_ID).filter((g) => g === tab.id).length;
      expect(n).toBeGreaterThan(0);
    }
  });
});

describe("步骤胶囊与标签", () => {
  it("去掉「第X步：」前缀，保留步骤动作", () => {
    expect(stepShortLabel("第一步：找灵感看热门榜")).toBe("找灵感看热门榜");
    expect(stepShortLabel("第三步：AI 辅助写作")).toBe("AI 辅助写作");
    // 没有前缀时原样返回，不吞字
    expect(stepShortLabel("发布与变现")).toBe("发布与变现");
    // 阿拉伯数字的序号也认（新增场景容易写成「第 1 步：」）
    expect(stepShortLabel("第1步：找素材")).toBe("找素材");
    expect(stepShortLabel("第12步：发布")).toBe("发布");
  });

  it("成本/门槛标签只在有取值时出现，且不承诺具体价格", () => {
    expect(costLabel("mixed")).toBe("含免费方案");
    expect(costLabel("paid")).toBe("部分需付费");
    expect(costLabel(undefined)).toBeNull();
    expect(levelLabel("quick")).toBe("5 分钟上手");
    expect(levelLabel(undefined)).toBeNull();
  });
});

describe("页内搜索", () => {
  it("标题、步骤名、分类名都能命中", () => {
    expect(matchesSceneQuery(baseScene as never, "小说")).toBe(true);
    expect(matchesSceneQuery(baseScene as never, "投稿")).toBe(true);
    expect(matchesSceneQuery(baseScene as never, "内容媒体")).toBe(true);
  });

  it("空查询（含纯空格）返回全部", () => {
    expect(matchesSceneQuery(baseScene as never, "")).toBe(true);
    expect(matchesSceneQuery(baseScene as never, "   ")).toBe(true);
  });

  it("不相关查询不误命中", () => {
    expect(matchesSceneQuery(baseScene as never, "PPT")).toBe(false);
  });

  it("全半角与大小写不影响命中：ＰＰＴ / ｐｐｔ 都等于 PPT", () => {
    expect(matchesSceneQuery({ ...baseScene, title: "做 PPT" } as never, "ＰＰＴ")).toBe(true);
    expect(matchesSceneQuery({ ...baseScene, title: "做 PPT" } as never, "ｐｐｔ")).toBe(true);
  });

  it("搜「免费」按成本口径命中，不把需付费的场景也带出来", () => {
    expect(matchesSceneQuery({ ...baseScene, cost: "mixed" } as never, "免费")).toBe(true);
    expect(matchesSceneQuery({ ...baseScene, cost: "free" } as never, "免费")).toBe(true);
    expect(matchesSceneQuery({ ...baseScene, cost: "paid" } as never, "免费")).toBe(false);
  });

  it("搜「新手」命中的是低门槛场景，pro 场景不冒充", () => {
    expect(matchesSceneQuery({ ...baseScene, level: "starter" } as never, "新手")).toBe(true);
    expect(matchesSceneQuery({ ...baseScene, level: "quick" } as never, "新手")).toBe(true);
    expect(matchesSceneQuery({ ...baseScene, level: "pro" } as never, "新手")).toBe(false);
  });
});

describe('A3 分组脏值与原型键不得进渲染层（/scenes 渲染崩溃）', () => {
  it('中枢 group 为未知值时回落旧 id 映射或 life，不把未知 id 交给样式表', () => {
    expect(groupOfScene({ id: 'write-novel', group: 'bogus' as never })).toBe('media')
    expect(groupOfScene({ id: 'unknown-scene', group: 'bogus' as never })).toBe('life')
  })

  it('scene id 为原型键时不读原型链（constructor 不得冒充分组）', () => {
    expect(groupOfScene({ id: 'constructor' })).toBe('life')
    expect(groupOfScene({ id: '__proto__' })).toBe('life')
  })
})

describe("/scenes 索引空态/降级态枢纽出口（SEO 内链守卫）", () => {
  // 2026-12-18：降级态文案说「从分类里慢慢逛」却只有回首页一链，
  // 真空态纯文本零链接——爬虫与用户都走进死胡同。两处补齐
  // /category、/similar、/sites 枢纽出口，本守卫防回归。
  const read = (rel: string) =>
    readFileSync(new URL(rel, import.meta.url), "utf8");
  const hubs = ['href="/"', 'href="/category"', 'href="/similar"', 'href="/sites"'];

  it("降级态（中枢不可达）含四枢纽出口", () => {
    const src = read("../src/app/scenes/page.tsx");
    const block = src.slice(src.indexOf("场景包暂时加载不出来"), src.indexOf("场景包暂时加载不出来") + 1600);
    for (const h of hubs) expect(block).toContain(h);
  });

  it("真空态（清单为空）含四枢纽出口", () => {
    const src = read("../src/components/scenes/scenes-explorer.tsx");
    const block = src.slice(src.indexOf("场景包还没准备好"), src.indexOf("场景包还没准备好") + 1600);
    for (const h of hubs) expect(block).toContain(h);
  });
});

describe("收藏页取消收藏即时收起（visible 依赖守卫）", () => {
  // 2026-12-23 每小时维护：visible useMemo 依赖漏 favoriteIds，
  // 「我的收藏」里取消收藏后计数归零、收藏 Tab 消失，但卡片仍挂在
  // 列表里不收起；跨标签页 storage 同步同理。依赖补齐防回归。
  it("visible useMemo 依赖包含 favoriteIds", () => {
    const src = readFileSync(
      new URL("../src/components/scenes/scenes-explorer.tsx", import.meta.url),
      "utf8",
    );
    expect(src).toContain("[queryMatched, group, sort, favoriteIds]");
  });
});

describe("详情页同级内链挑选（pickSceneSiblings）", () => {
  // 2026-12-24 每小时维护：旧口径恒取清单前 8，24 个场景只有前 9 个
  // 能从详情页拿到同级内链；同组优先 + 轮转补位后全覆盖。
  const all = Object.keys(LEGACY_GROUP_BY_ID).map((id) => ({ id }));

  it("同组优先：做 PPT 的页先推同组办公场景，不推追剧", () => {
    const picked = pickSceneSiblings(all, "make-ppt", 8).map((s) => s.id);
    expect(picked).not.toContain("make-ppt");
    expect(picked.slice(0, 4)).toEqual(["data-sheets", "meeting-notes", "translate-doc", "make-resume"]);
    expect(picked).toHaveLength(8);
  });

  it("24 个场景每个都能从至少一张详情页拿到同级内链", () => {
    const linked = new Set<string>();
    for (const s of all) for (const p of pickSceneSiblings(all, s.id, 8)) linked.add(p.id);
    expect([...linked].sort()).toEqual(all.map((s) => s.id).sort());
  });

  it("当前场景不在清单时只轮转补位，不抛错不重复", () => {
    const picked = pickSceneSiblings(all, "generated-xyz", 8).map((s) => s.id);
    expect(picked).toHaveLength(8);
    expect(new Set(picked).size).toBe(8);
  });

  it("详情页接线走 pickSceneSiblings，不再恒取前 8", () => {
    const src = readFileSync(
      new URL("../src/app/scenes/[id]/page.tsx", import.meta.url),
      "utf8",
    );
    expect(src).toContain("pickSceneSiblings(summaries ?? [], safeId, 8)");
    expect(src).not.toContain(".filter((s) => s.id !== safeId).slice(0, 8)");
  });
});
