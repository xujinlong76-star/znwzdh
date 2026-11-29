/**
 * U-239 + U-240：/hot 筛选进 URL（?fq=）+ 深链首帧不闪切。
 *
 * 缺陷：榜单内筛选词只活在 useState，刷新/分享/返回即丢；页签初值恒为
 * trending，深链 ?tab=new / ?tab=plugins 首帧先渲染 trending 再闪切。
 *
 * 修复（只改 overlay 两份，apps/web 由 mirror 生成）：
 *  1. 筛选词变化写回 ?fq=（replaceState，不产生历史记录），fqReady 守门
 *     + 写前比较 + 空值 delete('fq')，不留 ?fq= 残留；
 *  2. 挂载读回并入 syncFromUrl + 同一个 popstate，后退时 tab 与 fq 一起同步；
 *  3. 切页签 changeTab 全量保留参数，fq 自动保留，零改动；
 *  4. 清空路径（输入框 × + 三处空态「清空筛选条件」）零改动，走
 *     setFilterQuery('') 即自动 delete fq；
 *  5. page.tsx 从 searchParams 读 tab + fq 作首帧初值传入 HotView
 *     （initialTab / initialFilterQuery），深链首帧即正确，不闪切；
 *  6. fq 归一化复用 lib/search-page.ts 的 normalizeSearchQuery
 *     （去控制字符、折叠空白、截断 256，与 /search 同口径）；
 *  7. canonical 仍固定 /hot，?fq=/?tab= 变体由 canonical 收敛。
 *
 * 验收（8 条）：
 *  1. 输入筛选词后刷新，仍在同一筛选态；
 *  2. 复制带 ?fq= 的链接到新标签/分享给他人打开，恢复同一筛选态；
 *  3. 输入筛选词 → 点开站点卡片 → 返回，筛选词仍在；
 *  4. 带筛选词时切页签，fq 保留在 URL 里，切回后筛选词仍在；
 *  5. 清空筛选后 URL 里无 fq 参数（3 个空态都要）；
 *  6. 后退/前进：地址栏 fq 变化时框内词同步变化；
 *  7. 中文、空格、特殊字符筛选词经 URLSearchParams 往返无损；
 *  8. 深链首帧即初值（initialTab / initialFilterQuery），不闪切。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { normalizeSearchQuery } from "../src/lib/search-page";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

describe("U-239：筛选词写回 URL（?fq=）", () => {
  const src = overlaySource("src/app/hot/hot-view.tsx");

  it("筛选变化写回 ?fq=，空值 delete('fq')，不留残留", () => {
    expect(src).toContain("params.set('fq', q)");
    expect(src).toContain("params.delete('fq')");
    expect(src).toContain("if (q) params.set('fq', q)");
    expect(src).toContain("else params.delete('fq')");
  });

  it("fqReady 守门：读回完成前不写回，免得冲掉进页参数", () => {
    expect(src).toContain("const [fqReady, setFqReady] = useState(false)");
    expect(src).toContain("if (!fqReady) return");
    expect(src).toContain("setFqReady(true)");
  });

  it("写前比较 + replaceState：地址相同不重写，不产生历史记录", () => {
    expect(src).toContain("if (next !== current) window.history.replaceState");
    expect(src).not.toContain("pushState");
  });

  it("fq 归一化复用 normalizeSearchQuery（与 /search 同口径）", () => {
    expect(src).toContain("import { normalizeSearchQuery } from '@/lib/search-page'");
    expect(src).toContain("normalizeSearchQuery(filterQuery)");
    expect(src).toContain("normalizeSearchQuery(params.get('fq') ?? undefined)");
  });
});

describe("U-239：挂载读回 + popstate 同步 fq", () => {
  const src = overlaySource("src/app/hot/hot-view.tsx");

  it("syncFromUrl 同时读回 tab 与 fq，后退时两者一起同步", () => {
    expect(src).toContain("params.get('tab')");
    expect(src).toContain("params.get('fq')");
    expect(src).toContain("window.addEventListener('popstate', syncFromUrl)");
    expect(src).toContain("window.removeEventListener('popstate', syncFromUrl)");
  });

  it("切页签 changeTab 全量保留参数、零改动，fq 自动保留", () => {
    // changeTab 从当前地址全量取参、只改 tab；全文件仅一处 delete('fq')，
    // 且在写回 effect 里——changeTab 内没有任何删 fq 的逻辑。
    expect(src).toContain("const params = new URLSearchParams(window.location.search)");
    expect(src).toMatch(/changeTab[\s\S]*?params\.delete\('tab'\)/);
    expect(src.match(/params\.delete\('fq'\)/g)).toHaveLength(1);
  });
});

describe("U-239：清空路径零改动，清空后无 fq 残留", () => {
  const src = overlaySource("src/app/hot/hot-view.tsx");

  it("三处空态「清空筛选条件」都只 setFilterQuery('')（输入框 × 已收进 FilterBar）", () => {
    expect(src.match(/清空筛选条件/g)).toHaveLength(3);
    // 2026-11-25 阶段 B：输入框的清空钮收进 FilterBar 原语（清空 → onChange('')），
    // hot-view 内只剩三处空态的 setFilterQuery('')。清空路径仍不直接操作 URL，
    // 全文件仅一处 delete('fq')，且在写回 effect 里。
    expect(src.match(/setFilterQuery\(''\)/g)).toHaveLength(3);
    const clearSites = [...src.matchAll(/setFilterQuery\(''\)/g)].map((m) => m.index ?? 0);
    for (const idx of clearSites) {
      expect(src.slice(Math.max(0, idx - 200), idx)).not.toContain("delete('fq')");
    }
  });
});

describe("U-240：深链首帧初值，不闪切", () => {
  const viewSrc = overlaySource("src/app/hot/hot-view.tsx");
  const pageSrc = overlaySource("src/app/hot/page.tsx");

  it("HotView 接受 initialTab / initialFilterQuery 可选初值并用作 state 初值", () => {
    expect(viewSrc).toContain("initialTab?: 'trending' | 'new' | 'plugins'");
    expect(viewSrc).toContain("initialFilterQuery?: string");
    expect(viewSrc).toContain("useState<'trending' | 'new' | 'plugins'>(initialTab)");
    expect(viewSrc).toContain("useState(initialFilterQuery)");
  });

  it("page.tsx 从 searchParams 读 tab + fq 并传初值给 HotView", () => {
    expect(pageSrc).toContain("searchParams: Promise<Record<string, string | string[] | undefined>>");
    expect(pageSrc).toContain("normalizeSearchQuery(sp.fq)");
    expect(pageSrc).toContain("initialTab={initialTab}");
    expect(pageSrc).toContain("initialFilterQuery={initialFilterQuery}");
  });

  it("非法 tab 走冷启动默认分支；canonical 仍固定 /hot", () => {
    // P17：无 ?tab= 时默认 tab 不再恒为 trending——冷启动（Top10 总热度未达门槛）
    // 默认看「最新入库榜」，热度达标才回落「访问量榜」；非法 tab 同样走该分支。
    expect(pageSrc).toContain(
      "tabParam === 'new' ? 'new' : tabParam === 'plugins' ? 'plugins' : resolveHeatMode(trending) === 'cold' ? 'new' : 'trending'",
    );
    expect(pageSrc).toContain("canonical: '/hot'");
  });
});

describe("P17：冷启动默认 tab（/hot 冷启动榜单去假存真 v1）", () => {
  const viewSrc = overlaySource("src/app/hot/hot-view.tsx");
  const pageSrc = overlaySource("src/app/hot/page.tsx");

  it("page.tsx 从 rank-mode 引 resolveHeatMode，与 parseDomain 同模块", () => {
    expect(pageSrc).toContain("import { parseDomain, resolveHeatMode } from '@/lib/rank-mode'");
  });

  it("显式 ?tab= 优先于冷启动默认：三元式里 tabParam 判定在前", () => {
    const idxNew = pageSrc.indexOf("tabParam === 'new'");
    const idxPlugins = pageSrc.indexOf("tabParam === 'plugins'");
    const idxCold = pageSrc.indexOf("resolveHeatMode(trending) === 'cold'");
    expect(idxNew).toBeGreaterThan(-1);
    expect(idxPlugins).toBeGreaterThan(idxNew);
    expect(idxCold).toBeGreaterThan(idxPlugins);
  });

  it("initialTab 在 loadHot 之后算：冷启动判定要 trending 实测数据", () => {
    const idxLoad = pageSrc.indexOf("await loadHot()");
    const idxTab = pageSrc.indexOf("const initialTab =");
    expect(idxLoad).toBeGreaterThan(-1);
    expect(idxTab).toBeGreaterThan(idxLoad);
  });

  it("冷启动时访问量榜不渲染静态排序，改显式空态（W4 句式）+ 口径说明 + 一个动作", () => {
    expect(viewSrc).toContain("heatMode === 'cold' && trending.length > 0");
    expect(viewSrc).toContain("热度统计采集中——近 7 天暂无点击数据");
    // 口径说明：统计窗（近 7 天出站点击）+ 门槛（Top 10 总热度 50）+ 达标自动切换
    expect(viewSrc).toContain("按近 7 天出站点击统计热度");
    expect(viewSrc).toContain("Top 10 站点总热度达到 50 后自动切换为实时热榜");
    expect(viewSrc).toContain("在此之前不生成排名");
    // 一个动作：去看最新入库榜（页内切 tab，不跳外站）
    expect(viewSrc).toContain("onClick={() => changeTab('new')}");
    expect(viewSrc).toContain("看最新入库榜");
    // 冷启动分支在前：取数失败 / 真空榜仍走原有的两条空态分支
    expect(viewSrc.indexOf("heatMode === 'cold' && trending.length > 0")).toBeLessThan(
      viewSrc.indexOf("trending.length === 0"),
    );
    expect(viewSrc).toContain("notice ? '本次未能取回榜单数据' : '暂无访问量数据'");
  });
});

describe("U-239/U-240：归一化与 URL 往返行为", () => {
  it("normalizeSearchQuery：折叠空白、去首尾空格、截断 256", () => {
    expect(normalizeSearchQuery("  中文  测试  ")).toBe("中文 测试");
    expect(normalizeSearchQuery("")).toBe("");
    expect(normalizeSearchQuery("   ")).toBe("");
    expect(normalizeSearchQuery("a".repeat(300))).toHaveLength(256);
  });

  it("中文、空格、特殊字符筛选词经 URLSearchParams 往返无损", () => {
    for (const q of ["中文筛选", "a b c", "a+b&c=d?e#f", "开发工具", "AI 视频 生成"]) {
      const params = new URLSearchParams();
      params.set("fq", normalizeSearchQuery(q));
      expect(new URLSearchParams(params.toString()).get("fq")).toBe(normalizeSearchQuery(q));
    }
  });

  it("分享链接恢复：?tab=plugins&fq=中文 解析出同一 tab 与筛选词", () => {
    const params = new URLSearchParams("tab=plugins&fq=%E4%B8%AD%E6%96%87");
    expect(params.get("tab")).toBe("plugins");
    expect(normalizeSearchQuery(params.get("fq") ?? undefined)).toBe("中文");
  });

  it("切页签保留 fq：?fq=中文&tab=new 切到 plugins 后 fq 仍在", () => {
    const params = new URLSearchParams("fq=中文&tab=new");
    params.set("tab", "plugins");
    expect(params.get("fq")).toBe("中文");
    expect(params.get("tab")).toBe("plugins");
  });

  it("清空后无 fq 残留：fq 被删、tab 保留，不留 ?fq= 空参", () => {
    const params = new URLSearchParams("fq=中文&tab=new");
    params.delete("fq");
    expect(params.toString()).toBe("tab=new");
    expect(params.has("fq")).toBe(false);
  });
});
