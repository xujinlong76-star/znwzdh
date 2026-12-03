/**
 * 场景包索引页的纯函数守卫（2026-12-03 场景包增强）。
 *
 * 三件事都曾在评审里被点名，全部落在这里锁住：
 *  1. 分类兜底：旧版中枢不下发 group 时，24 个场景也必须各回各类，不能全落「生活娱乐」；
 *  2. 步骤胶囊文案：卡片上不重复「第一步：」，否则胶囊又回到被截断的长文本；
 *  3. 搜索命中：搜「PPT」「简历」这类词要真能筛到，空查询返回全部。
 */
import { describe, expect, it } from "vitest";

import {
  LEGACY_GROUP_BY_ID,
  SCENE_GROUP_TABS,
  costLabel,
  groupOfScene,
  groupTitle,
  levelLabel,
  matchesSceneQuery,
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
});
