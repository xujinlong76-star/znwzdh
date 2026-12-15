/**
 * 列表页的降级可见性。
 *
 * 与详情页（degrade.test.ts）同一类问题、同一个信号：中枢不可用时这些页面
 * 的“空”和“真的没有内容”长得一模一样：
 *   - /hot         → 「暂无热度数据」（榜单页的全部内容就是数据，等于说本站没数据）
 *   - /tags        → 「共聚合 0 个标签」+「暂未找到与 “” 匹配的技术标签」（后者更离谱：
 *                   搜索框是空的，却说“没有匹配”）
 *   - /collections → 「暂无精选专题，站长正在策划中」（把故障甩锅给站长）
 *   - /tags/[slug] → 有降级横幅，但没有重试入口
 *
 * 这里用源码守卫锁住修复：必须接上 onDegraded、渲染统一提示条与重试，
 * 且空状态文案要区分「取不回来」与「本来就没有」。
 *
 * Batch B（RSC 化）后 /tags、/tags/[slug] 重写成「服务端壳 + 客户端岛」：
 * 行为（降级回调、提示条、重试、空状态文案）随岛迁到
 * components/tag-cloud.tsx 与 components/tag-results-board.tsx，本文件的
 * 行为守卫因此指向岛文件；另配「壳必须挂岛」断言——壳空挂等于岛不上
 * SSR，标签内链 0 条进 HTML 的老问题就回来了，比任何文案回归都严重。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { TagCloud } from "../src/components/tag-cloud";
import { LazySectionPlaceholder } from "../src/components/lazy-mount-section";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

// 2026-10-21 起 /hot 是「服务端 page + HotView 岛」：降级行为随岛迁移
const hot = overlayFile("src/app/hot/hot-view.tsx");
const hotPage = overlayFile("src/app/hot/page.tsx");
// Batch D 起 /collections 是「服务端壳 + CollectionBoard 岛」：降级行为在岛里，
// 壳的职责是挂上岛（壳空挂 = 岛不上 SSR，与 tags 家族同款断言）
const collections = overlayFile("src/app/collections/page.tsx");
const collectionBoard = overlayFile("src/components/collection-board.tsx");
const tags = overlayFile("src/components/tag-cloud.tsx");
const tagDetail = overlayFile("src/components/tag-results-board.tsx");
const tagsPage = overlayFile("src/app/tags/page.tsx");
const catalog = overlayFile("src/lib/navhub-api/catalog.ts");
const tagDetailPage = overlayFile("src/app/tags/[slug]/page.tsx");

describe("/hot：榜单取不回来时要说出来", () => {
  it("页面壳把 HotView 挂上 SSR（壳不能空挂）", () => {
    expect(hotPage).toContain("<HotView");
    expect(hotPage).toContain("initialTrending={trending}");
    expect(hotPage).toContain("initialFresh={fresh}");
  });

  it("把降级原因接回页面（两个榜单都要挂回调）", () => {
    expect(hot).toContain("describeDegrade(error, '榜单数据')");
    // 91 轮（082984e7）起客户端重试改走 fetchTrendingMeta：重取时要同步更新
    // 「上次热度重算时间」。U-197 起两路改走逐路失败标记回调 markFailed，
    // 其内部仍调用 onDegraded（降级意图不变），只是多记一笔失败标记，
    // 失败一路才不覆盖旧榜；断言跟随接线改回调名，意图保留。
    expect(hot).toContain("fetchTrendingMeta(30, markFailed('trending'))");
    expect(hot).toContain("fetchNewSites(30, markFailed('fresh'))");
    // markFailed 内部必须仍调 onDegraded：只改回调名不丢降级提示
    expect(hot).toContain("onDegraded(error)");
    expect(hot).not.toMatch(/fetchTrending\(30\)/);
  });

  it("渲染统一提示条并提供重试", () => {
    expect(hot).toContain("<HubDegradedNotice notice={notice} onRetry={reload}");
    expect(hot).toContain("reloadToken");
  });

  it("空状态区分「取不回来」与「暂无数据」", () => {
    expect(hot).toContain("notice ? '本次未能取回榜单数据' : '暂无访问量数据'");
    expect(hot).toContain("notice ? '本次未能取回新入库数据' : '暂无新入库数据'");
  });
});

describe("/tags：标签云的「0 个标签」不能说成事实", () => {
  it("页面壳把 TagCloud 挂上 SSR（RSC 化后壳不能空挂）", () => {
    expect(tagsPage).toContain("<TagCloud");
  });

  it("非数组/坏行标签不进渲染（部署错位时降级而不是整页崩）", () => {
    expect(tagsPage).toContain("Array.isArray(tags)");
    expect(catalog).toContain("标签响应格式异常");
    expect(tags).toContain("normalizeTags(initialTags)");
    expect(tags).toContain("normalizeTags(t)");
  });

  it("接上降级回调与重试", () => {
    expect(tags).toContain("describeDegrade(error, '标签数据')");
    expect(tags).toMatch(/fetchTags\(\(error\)/);
    expect(tags).toContain("<HubDegradedNotice notice={notice} onRetry={reload}");
  });

  it("标题里的数量在降级时换成「取不回来」的说法", () => {
    expect(tags).toContain("标签统计暂时取不回来");
    // 语义断言：正常态展示聚合总数（tags.length 或服务端精准全量统计 tagStats.totalTags），降级时切换为取不回来文案
    expect(tags).toMatch(/`共聚合 \$\{(?:tags\.length|tagStats\.totalTags)\} 个技术与生态领域标签/);
  });

  it("空状态不再用「没匹配」掩盖取数失败（搜索框为空时尤其荒唐）", () => {
    expect(tags).toContain("notice ? '本次未能取回标签数据' : '暂无标签数据'");
    // 分支顺序：先判「一个都没有」，再判「筛选后没有」
    expect(tags.indexOf("tags.length === 0 ?")).toBeLessThan(tags.indexOf("filteredTags.length === 0 ?"));
  });
});

describe("/collections：别把故障甩锅给站长", () => {
  it("页面壳把 CollectionBoard 挂上 SSR（RSC 化后壳不能空挂）", () => {
    expect(collections).toContain("<CollectionBoard");
    expect(collections).toContain("initialCollections={cols}");
  });

  it("接上降级回调与重试", () => {
    expect(collectionBoard).toContain("describeDegrade(error, '专题数据')");
    expect(collectionBoard).toMatch(/fetchCollections\(\(error\)/);
    expect(collectionBoard).toContain("<HubDegradedNotice notice={notice} onRetry={reload}");
  });

  it("空状态区分「取不回来」与「暂无专题」", () => {
    expect(collectionBoard).toContain("notice ? '本次未能取回专题列表' : '暂无精选专题，站长正在策划中'");
  });

  it("服务端没取到时岛自动重取（不逼用户点按钮）", () => {
    expect(collectionBoard).toMatch(/initialCollections\s*===\s*null/);
  });
});

describe("/tags/[slug]：降级横幅统一成可重试的提示条", () => {
  it("页面壳把 TagResultsBoard 挂上 SSR（RSC 化后壳不能空挂）", () => {
    expect(tagDetailPage).toContain("<TagResultsBoard");
  });

  it("复用 HubDegradedNotice 并带重试", () => {
    expect(tagDetail).toContain("<HubDegradedNotice");
    expect(tagDetail).toContain("onRetry={reload}");
    expect(tagDetail).toContain("reloadToken");
  });

  it("不再使用页面私有的 ⚠️ 横幅样式", () => {
    expect(tagDetail).not.toContain("⚠️ 检索服务暂时不可用");
    expect(tagDetailPage).not.toContain("⚠️ 检索服务暂时不可用");
  });

  it("请求回调带取消守卫，重试不会写入已卸载的组件", () => {
    expect(tagDetail).toContain("if (cancelled) return");
    expect(tagDetail).toContain("cancelled = true");
  });
});

describe("/tags 标签云 SSR 真渲染（#641 移动端防挤压类名在首帧 HTML 里）", () => {
  it("有服务端标签时 hero 统计徽章与 chip 直接进 SSR HTML，徽章不换行、chip 触高 ≥40px", () => {
    const html = renderToString(
      createElement(TagCloud, {
        initialTags: [
          { id: "react", name: "React", slug: "react", count: 12 },
          { id: "docker", name: "Docker", slug: "docker", count: 3 },
        ],
      }),
    );
    // #641：统计行允许换行（sm:flex-wrap）且徽章 shrink-0 whitespace-nowrap，
    // 窄屏不再把「共 N 个标签」挤成竖排；chip min-h-10 保证触高。
    expect(html).toContain("sm:flex-wrap");
    expect(html).toContain("shrink-0 whitespace-nowrap");
    expect(html).toContain("min-h-10");
    expect(html).toContain('href="/tags/react"');
    expect(html).toContain("共");
  });

  it("懒挂载分区未挂载时占位带 8 格骨架屏（#641 懒加载骨架），真实内容不进首帧", () => {
    const html = renderToString(
      createElement(LazySectionPlaceholder, {
        sectionId: "cat-test",
        title: "测试分类",
        count: 20,
      }),
    );
    expect(html).toContain("测试分类");
    expect(html).toContain("滚动加载该分类");
    expect(html.split("animate-pulse").length - 1).toBe(8);
  });

  it("懒挂载占位块传入 categoryHref 与 subLinks 时输出首屏可抓取内链并保持 8 格骨架", () => {
    const html = renderToString(
      createElement(LazySectionPlaceholder, {
        sectionId: "cat-design",
        title: "设计与创意",
        count: 74,
        categoryHref: "/category/design",
        subLinks: [
          { title: "UI 灵感", href: "/category/ui-inspiration" },
          { title: "配色方案", href: "/category/color-palettes" },
        ],
      }),
    );
    const plain = html.replace(/<!-- -->/g, "");
    expect(plain).toContain('href="/category/design"');
    expect(plain).toContain('href="/category/ui-inspiration"');
    expect(plain).toContain("查看全部 74 站");
    expect(plain.split("animate-pulse").length - 1).toBe(8);
  });
});
