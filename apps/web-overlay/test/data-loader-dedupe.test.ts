/**
 * 首页分类重复条目去重守卫（58q8 巡检 ①）。
 *
 * 现象：首页「AI 工具 / 智能体与自动化」里 Coze、FastGPT 各出现两次。
 * 根因：同一产品在库里有两行（官网 + 镜像/GitHub 等不同 URL），全站
 * url_key 去重守卫只拦同键 URL，拦不住同名不同址的两行；渲染层此前
 * 不做任何去重，两张同名卡片并排出现。
 *
 * 口径（与全站去重守卫的「一站一行」哲学一致，但作用域收窄）：
 *   - 只在**同一个条目列表内**去重（分类直属列表、每个子分类列表各自独立），
 *     跨子分类 / 跨一级分类的合理散布保留（同一产品在「AI 视频生成」与
 *     「模型与数据集」各挂一次是不同意图，不合并）；
 *   - 非视频条目按标题核心判重（NFKC + 小写 + 剥通用后缀），保留首条
 *     （源序即站内综合序，首条是排序靠前的那一行）；
 *   - 视频条目按视频身份判重（type + bvid/videoId），同名不同视频不误删；
 *   - 同 id 重复出现恒去重（分片拼装/写回异常的防御）。
 */
import { describe, expect, it } from "vitest";

import { processNavigationData } from "@/lib/data-loader";

function rawDoc() {
  return {
    navigationItems: [
      {
        id: "reg-ai-tools",
        title: "AI 工具",
        enabled: true,
        items: [
          { id: "top-1", title: "Coze", href: "https://www.coze.cn", enabled: true },
          { id: "top-2", title: "Coze 官网", href: "https://www.coze.com", enabled: true },
        ],
        subCategories: [
          {
            id: "reg-agents",
            title: "智能体与自动化",
            enabled: true,
            items: [
              { id: "a1", title: "Coze", href: "https://www.coze.cn", enabled: true },
              { id: "a2", title: "Coze", href: "https://www.coze.com", enabled: true },
              { id: "a3", title: "FastGPT", href: "https://fastgpt.io/", enabled: true },
              { id: "a4", title: "FastGPT 官方", href: "https://github.com/labring/FastGPT", enabled: true },
              { id: "a5", title: "Dify", href: "https://dify.ai", enabled: true },
              { id: "a5", title: "Dify 镜像", href: "https://dify.example.com", enabled: true },
            ],
          },
          {
            id: "reg-models",
            title: "模型与数据集",
            enabled: true,
            items: [
              { id: "m1", title: "Coze", href: "https://www.coze.cn/models", enabled: true },
            ],
          },
        ],
      },
      {
        id: "reg-videos",
        title: "视频",
        enabled: true,
        items: [
          { id: "v1", title: "同名教程", href: "https://www.bilibili.com/video/BV1", enabled: true, videoConfig: { type: "bilibili", bvid: "BV1" } },
          { id: "v2", title: "同名教程", href: "https://www.bilibili.com/video/BV2", enabled: true, videoConfig: { type: "bilibili", bvid: "BV2" } },
          { id: "v3", title: "同名教程（转载）", href: "https://www.bilibili.com/video/BV1", enabled: true, videoConfig: { type: "bilibili", bvid: "BV1" } },
        ],
      },
    ],
  } as never;
}

describe("processNavigationData：同列表重复条目去重", () => {
  it("同一子分类内同名不同址只保留首条（Coze/FastGPT 各两次 → 各一次）", () => {
    const out = processNavigationData(rawDoc());
    const agents = out.navigationItems[0]?.subCategories?.[0];
    expect(agents?.items?.map((i) => i.id)).toEqual(["a1", "a3", "a5"]);
  });

  it("分类直属列表同样去重（标题核心剥后缀后判重）", () => {
    const out = processNavigationData(rawDoc());
    expect(out.navigationItems[0]?.items?.map((i) => i.id)).toEqual(["top-1"]);
  });

  it("跨子分类散布保留（模型与数据集里的 Coze 不被智能体里的 Coze 合并）", () => {
    const out = processNavigationData(rawDoc());
    const models = out.navigationItems[0]?.subCategories?.[1];
    expect(models?.items?.map((i) => i.id)).toEqual(["m1"]);
  });

  it("视频条目按视频身份判重：同名不同视频保留，同 bvid 转载去掉", () => {
    const out = processNavigationData(rawDoc());
    expect(out.navigationItems[1]?.items?.map((i) => i.id)).toEqual(["v1", "v2"]);
  });

  it("无重复时原样通过（不误伤正常数据）", () => {
    const doc = {
      navigationItems: [
        {
          id: "c1",
          title: "分类",
          enabled: true,
          items: [
            { id: "s1", title: "甲站", href: "https://a.example.com", enabled: true },
            { id: "s2", title: "乙站", href: "https://b.example.com", enabled: true },
          ],
        },
      ],
    } as never;
    const out = processNavigationData(doc);
    expect(out.navigationItems[0]?.items?.map((i) => i.id)).toEqual(["s1", "s2"]);
  });
});
