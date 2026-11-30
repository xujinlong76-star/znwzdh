/**
 * 数据 lane 代码修复回归（2026-11-30，分支 fix/codefix-data-2026-11-30）。
 *
 * 覆盖 W7-01 + W7-02 + W7-04 的仓库侧事实（线上库本身不在本分支动，
 * 合入后靠重播种/重保存收敛，见 lane 笔记）：
 * - W7-01：4 个短剧创作者分发站在导航文件里、挂在 reg-short-drama-distribute
 *   叶上，且该叶在权威树里——导入不再会因分类缺失卡住；
 * - W7-02：10 个曾在库中缺失的导航叶子全部是权威树叶子；24 站按导航文件
 *   重映射的结果钉死在这里（含 4 站人工裁决）；种子文件里错类的两站已改；
 * - W7-04：4 站图标经 core 的 resolveSiteIcon 解析到本地 brand-icons 资产，
 *   文件在盘（md5 见 deterministic-favicon.ts 注释）。
 *
 * 4 站人工裁决（扩大授权自主定，依据写在注释里）：
 * - 哔哩哔哩 → 影音娱乐/视频平台：综合视频社区（长视频/短视频/直播/番剧），
 *   主产品是视频而非课程，库里的“在线课程”是错类；
 * - Todoist → 效率办公/任务管理与待办：产品本身就是待办清单/任务管理；
 * - 大众点评 → 消费生活/美食与餐饮：核心是餐厅点评与美食服务；
 * - Adobe Illustrator → 设计与创意/专业设计软件：专业级矢量设计软件。
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRegistryLeaf, resolveSiteIcon } from "@navhub/core";

interface NavItem {
  id: string;
  title: string;
  href: string;
  icon?: string;
}
interface NavSub {
  id: string;
  title: string;
  items?: NavItem[];
}
interface NavTop {
  id: string;
  title: string;
  items?: NavItem[];
  subCategories?: NavSub[];
}

const nav = JSON.parse(
  readFileSync(new URL("../../web-overlay/src/navsphere/content/navigation.json", import.meta.url), "utf8"),
) as { navigationItems: NavTop[] };

const seed = JSON.parse(readFileSync(new URL("../src/seed-data.json", import.meta.url), "utf8")) as {
  sites: Array<{ url: string; title: string; categorySlug: string; icon?: string }>;
};

/** href → { top, leaf, title } */
function navIndex(): Map<string, { top: string; leaf: string; title: string }> {
  const out = new Map<string, { top: string; leaf: string; title: string }>();
  for (const top of nav.navigationItems) {
    for (const item of top.items ?? []) out.set(item.href, { top: top.id, leaf: top.id, title: item.title });
    for (const sub of top.subCategories ?? []) {
      for (const item of sub.items ?? []) out.set(item.href, { top: top.id, leaf: sub.id, title: item.title });
    }
  }
  return out;
}

const NAV = navIndex();

describe("W7-01：4 个短剧创作者分发站待导入（392 vs 388 差额）", () => {
  const CREATORS: Array<[string, string]> = [
    ["https://creator.iqiyi.com/", "爱奇艺号"],
    ["https://om.youku.com/", "优酷内容合作平台"],
    ["https://creator.douyin.com/", "抖音创作者中心"],
    ["https://cp.kuaishou.com/", "快手创作者服务平台"],
  ];

  it("4 站都在导航文件里，同属 reg-short-drama-distribute 叶", () => {
    for (const [href, title] of CREATORS) {
      const hit = NAV.get(href);
      expect(hit, `${title} 不在导航文件里`).toBeTruthy();
      expect(hit!.top).toBe("reg-short-drama");
      expect(hit!.leaf).toBe("reg-short-drama-distribute");
    }
  });

  it("该叶在权威树里是叶子：跑导入不再因分类缺失卡住", () => {
    expect(isRegistryLeaf("short-drama-distribute")).toBe(true);
  });
});

describe("W7-02：导航叶子与权威树对齐（10 个曾在库中缺失的叶子）", () => {
  it.each([
    "ai-image-editing",
    "ai-video-editing",
    "food-and-dining",
    "online-design-tools",
    "professional-design-software",
    "short-drama-distribute",
    "store-building",
    "tasks-and-todo",
    "video-platforms",
    "web-novels-reading",
  ])("叶子 %s 在权威树里", (slug) => {
    expect(isRegistryLeaf(slug)).toBe(true);
  });

  it("导航文件 57 个叶子全部是权威树叶子（无一悬空）", () => {
    const leaves = new Set<string>();
    for (const top of nav.navigationItems) {
      for (const sub of top.subCategories ?? []) leaves.add(sub.id.replace(/^reg-/, ""));
    }
    expect(leaves.size).toBe(57);
    const missing = [...leaves].filter((slug) => !isRegistryLeaf(slug));
    expect(missing).toEqual([]);
  });
});

describe("W7-02：24 站按导航文件重映射（导航文件为准，库侧合入后重播种收敛）", () => {
  // [href, 顶级, 叶子, 标题]——以导航文件实测为准钉死，防漂移回旧错类。
  const REMAPPED: Array<[string, string, string, string]> = [
    // 8 站网络小说：由影音娱乐/网络小说统一到学习成长/网络小说与阅读
    ["https://www.qidian.com", "reg-learning-growth", "reg-web-novels-reading", "起点中文网"],
    ["https://www.fanqienovel.com", "reg-learning-growth", "reg-web-novels-reading", "番茄小说"],
    ["https://www.jjwxc.net", "reg-learning-growth", "reg-web-novels-reading", "晋江文学城"],
    ["https://www.qimao.com", "reg-learning-growth", "reg-web-novels-reading", "七猫中文网"],
    ["https://www.zongheng.com", "reg-learning-growth", "reg-web-novels-reading", "纵横中文网"],
    ["https://www.faloo.com", "reg-learning-growth", "reg-web-novels-reading", "飞卢小说网"],
    ["https://www.17k.com", "reg-learning-growth", "reg-web-novels-reading", "17K小说网"],
    ["https://www.shuqi.com", "reg-learning-growth", "reg-web-novels-reading", "书旗小说"],
    // 人工裁决 4 站（依据见文件头注释）
    ["https://www.bilibili.com", "reg-entertainment", "reg-video-platforms", "哔哩哔哩"],
    ["https://todoist.com", "reg-office-productivity", "reg-tasks-and-todo", "Todoist"],
    ["https://www.dianping.com", "reg-consumer-life", "reg-food-and-dining", "大众点评"],
    ["https://www.adobe.com/products/illustrator.html", "reg-design-and-creative", "reg-professional-design-software", "Adobe Illustrator"],
    // 顶级错位 2 站：编程学习不是学习路线
    ["https://www.w3schools.com", "reg-learning-growth", "reg-programming-learning", "W3Schools"],
    ["https://exercism.org", "reg-learning-growth", "reg-programming-learning", "Exercism"],
    // 仅子级不同 10 站
    ["https://www.remove.bg", "reg-ai-tools", "reg-ai-image-editing", "Remove.bg"],
    ["https://www.descript.com", "reg-ai-tools", "reg-ai-video-editing", "Descript"],
    ["https://www.opus.pro", "reg-ai-tools", "reg-ai-video-editing", "OpusClip"],
    ["https://www.capcut.cn/", "reg-ai-tools", "reg-ai-video-editing", "剪映专业版"],
    ["https://www.topview.ai", "reg-ai-tools", "reg-ai-video-generation", "Topview"],
    ["https://tinypng.com", "reg-design-and-creative", "reg-online-design-tools", "TinyPNG"],
    ["https://www.canva.com", "reg-design-and-creative", "reg-online-design-tools", "Canva"],
    ["https://squoosh.app", "reg-design-and-creative", "reg-online-design-tools", "Squoosh"],
    ["https://www.photopea.com", "reg-design-and-creative", "reg-online-design-tools", "Photopea"],
    ["https://www.shopify.com", "reg-consumer-life", "reg-store-building", "Shopify"],
  ];

  it.each(REMAPPED)("%s 挂在 %s / %s", (href, top, leaf) => {
    const hit = NAV.get(href);
    expect(hit, `${href} 不在导航文件里`).toBeTruthy();
    expect(hit!.top).toBe(top);
    expect(hit!.leaf).toBe(leaf);
  });
});

describe("W7-02：种子文件里错类的站已改（兜底路径与导航文件一致）", () => {
  it("哔哩哔哩：online-courses（在线课程错类）→ video-platforms", () => {
    const site = seed.sites.find((s) => s.url === "https://www.bilibili.com");
    expect(site).toBeTruthy();
    expect(site!.categorySlug).toBe("video-platforms");
  });

  it("Photopea：ui-assets → online-design-tools", () => {
    const site = seed.sites.find((s) => s.url === "https://www.photopea.com");
    expect(site).toBeTruthy();
    expect(site!.categorySlug).toBe("online-design-tools");
  });

  it("种子里的 3 站小说已在 web-novels-reading（HEAD d8bf8eaf）", () => {
    for (const url of ["https://www.jjwxc.net", "https://fanqie.com", "https://www.zongheng.com"]) {
      const site = seed.sites.find((s) => s.url === url);
      expect(site, `${url} 不在种子里`).toBeTruthy();
      expect(site!.categorySlug).toBe("web-novels-reading");
    }
  });
});

describe("W7-04：4 站图标补齐（本地真实资产，禁用占位图）", () => {
  const ICONS: Array<[string, string, string, string]> = [
    ["https://www.opus.pro", "OpusClip", "", "/brand-icons/opusclip.png"],
    ["https://www.photopea.com", "Photopea", "", "/brand-icons/photopea.png"],
    ["https://www.khroma.co", "Khroma", "", "/brand-icons/khroma.png"],
    ["https://www.happyhues.co", "Happy Hues", "", "/brand-icons/happyhues.png"],
  ];

  it("导航文件里 4 站 icon 仍为空（R1 刻意清空远端热链，不双写）", () => {
    for (const [href] of ICONS) {
      expect(NAV.get(href), `${href} 不在导航文件里`).toBeTruthy();
    }
    for (const top of nav.navigationItems) {
      for (const sub of top.subCategories ?? []) {
        for (const item of sub.items ?? []) {
          if (ICONS.some(([href]) => href === item.href)) {
            expect(item.icon ?? "", item.title).toBe("");
          }
        }
      }
    }
  });

  it.each(ICONS)("resolveSiteIcon(%s) → %s（快照写回/种子导入的 icon_key 口径）", (url, title, customIcon, expected) => {
    expect(resolveSiteIcon(url, title, customIcon)).toBe(expected);
  });

  it.each(ICONS)("本地图标文件在盘：%s", (_url, _title, _icon, asset) => {
    const path = new URL(`../../web-overlay/public${asset}`, import.meta.url);
    expect(existsSync(path), asset).toBe(true);
  });

  it("种子里的 Photopea 图标也指向本地资产", () => {
    const site = seed.sites.find((s) => s.url === "https://www.photopea.com");
    expect(site!.icon).toBe("/brand-icons/photopea.png");
  });
});
