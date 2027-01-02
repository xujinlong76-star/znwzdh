import { describe, expect, it } from "vitest";
import {
  computeSimilarSitesForTarget,
  computeTopicSimilarSites,
  extractHtmlPageMetadata,
  extractRegistrableDomain,
  normalizeSiteHost,
  resolveSiteByLookupQuery,
} from "../src/similar-sites.ts";
import type { Category, Site } from "../src/types.ts";

const CATEGORIES: Category[] = [
  { id: "ent", anchor: "ent", parentId: null, title: "影音娱乐", enabled: true, sort: 1, createdAt: 1, updatedAt: 1 },
  { id: "ent-rating", anchor: "ent/rating", parentId: "ent", title: "影视评分", enabled: true, sort: 1, createdAt: 1, updatedAt: 1 },
  { id: "ent-stream", anchor: "ent/stream", parentId: "ent", title: "在线影院", enabled: true, sort: 2, createdAt: 1, updatedAt: 1 },
  { id: "dev", anchor: "dev", parentId: null, title: "开发者工具", enabled: true, sort: 2, createdAt: 1, updatedAt: 1 },
  { id: "dev-git", anchor: "dev/git", parentId: "dev", title: "代码托管", enabled: true, sort: 1, createdAt: 1, updatedAt: 1 },
];

function mkSite(partial: Partial<Site> & Pick<Site, "id" | "title" | "url" | "categoryId">): Site {
  return {
    tags: [],
    status: "active",
    enabled: true,
    sort: 10,
    weight: 10,
    visitCount: 10,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...partial,
  };
}

const SITES: Site[] = [
  mkSite({
    id: "douban",
    title: "豆瓣 · 影视评分",
    titleEn: "Douban Movie",
    url: "https://movie.douban.com/",
    categoryId: "ent-rating",
    description: "中文电影电视剧评分、影评社区与观影记录管理",
    tags: ["影视评分", "影评", "观影记录", "中文社区"],
    visitCount: 520,
    facets: { pricing: ["免费"], language: ["中文"] },
    health: { ok: true, latencyMs: 140, httpStatus: 200 },
  }),
  mkSite({
    id: "imdb",
    title: "IMDb",
    url: "https://www.imdb.com/",
    categoryId: "ent-rating",
    description: "全球权威电影电视剧资料库与观众评分榜单",
    tags: ["影视评分", "影评", "电影资料库"],
    visitCount: 410,
    facets: { pricing: ["免费"], language: ["英文"] },
    health: { ok: true, latencyMs: 280, httpStatus: 200 },
  }),
  mkSite({
    id: "letterboxd",
    title: "Letterboxd",
    url: "https://letterboxd.com/",
    categoryId: "ent-rating",
    description: "影迷社交网络，记录观影日记、影评打分与片单",
    tags: ["影视评分", "影评", "观影记录"],
    visitCount: 240,
    facets: { pricing: ["免费"], language: ["英文"] },
    health: { ok: true, latencyMs: 210, httpStatus: 200 },
  }),
  mkSite({
    id: "bangumi",
    title: "Bangumi 番组计划",
    url: "https://bgm.tv/",
    categoryId: "ent-stream",
    description: "专注动画、游戏、电影的中文评分与观影记录社区",
    tags: ["观影记录", "中文社区", "二次元"],
    visitCount: 310,
    liveMetrics: { openSource: true },
    facets: { pricing: ["免费"], language: ["中文"] },
    health: { ok: true, latencyMs: 95, httpStatus: 200 },
  }),
  mkSite({
    id: "github",
    title: "GitHub",
    url: "https://github.com/",
    categoryId: "dev-git",
    description: "全球最大的开源代码托管与协作开发平台",
    tags: ["开源", "代码托管", "Git"],
    visitCount: 990,
    liveMetrics: { openSource: true },
    health: { ok: true, latencyMs: 120, httpStatus: 200 },
  }),
];

describe("similar-sites 多信号相似推荐引擎", () => {
  it("normalizeSiteHost & extractRegistrableDomain 规范化域名", () => {
    expect(normalizeSiteHost("https://www.movie.douban.com/top250")).toBe("movie.douban.com");
    expect(extractRegistrableDomain("https://movie.douban.com/")).toBe("douban.com");
    expect(extractRegistrableDomain("https://docs.example.com.cn/")).toBe("example.com.cn");
  });

  it("融合标签、内容、分类与图谱边排序，且产出可解释理由与真实排名", () => {
    const report = computeSimilarSitesForTarget(SITES[0]!, SITES, CATEGORIES, {
      targetRelations: [
        {
          targetSiteId: "letterboxd",
          targetTitle: "Letterboxd",
          targetUrl: "https://letterboxd.com/",
          relationType: "alternative",
          note: "国际影迷首选观影记录平替",
        },
      ],
    });

    expect(report.target?.siteRank).toBe(2); // github(990) #1, douban(520) #2
    expect(report.target?.categoryRank).toBe(1);
    expect(report.items.length).toBeGreaterThanOrEqual(3);

    // 认证平替 + 3 共享标签 + 同分类的 Letterboxd 应排第一
    expect(report.items[0]!.site.id).toBe("letterboxd");
    expect(report.items[0]!.similarityPercent).toBeGreaterThanOrEqual(75);
    expect(report.items[0]!.relationType).toBe("alternative");
    expect(report.items[0]!.sharedTags).toContain("影视评分");
    expect(report.items[0]!.reasons.some((r) => r.includes("认证平替"))).toBe(true);

    // 不相关的 GitHub 不应被推荐给豆瓣
    expect(report.items.some((i) => i.site.id === "github")).toBe(false);
  });

  it("支持跨分类、开源、延迟排序与标签过滤", () => {
    const crossOnly = computeSimilarSitesForTarget(SITES[0]!, SITES, CATEGORIES, {
      scope: "cross-category",
      openSourceOnly: true,
    });
    expect(crossOnly.items.map((i) => i.site.id)).toEqual(["bangumi"]);

    const byLatency = computeSimilarSitesForTarget(SITES[0]!, SITES, CATEGORIES, {
      sort: "latency",
    });
    expect(byLatency.items[0]!.site.id).toBe("bangumi"); // 95ms 最快
  });

  it("resolveSiteByLookupQuery 支持 URL / 主域 / 中英文名模糊定位", () => {
    expect(resolveSiteByLookupQuery("douban.com", SITES)?.site.id).toBe("douban");
    expect(resolveSiteByLookupQuery("https://www.imdb.com/chart/top", SITES)?.site.id).toBe("imdb");
    expect(resolveSiteByLookupQuery("豆瓣", SITES)?.site.id).toBe("douban");
    expect(resolveSiteByLookupQuery("unlisted-movie-site.org", SITES)).toBeNull();
  });

  it("自动识别同品牌子站（isSameBrand）、提取差异特色标签（uniqueTags）并支持排除同品牌", () => {
    const withCompanion: Site[] = [
      ...SITES,
      mkSite({
        id: "douban-music",
        title: "豆瓣音乐",
        url: "https://music.douban.com/",
        categoryId: "ent-rating",
        description: "豆瓣音乐评分与唱片社区",
        tags: ["影视评分", "影评", "音乐唱片"],
      }),
    ];
    const allReport = computeSimilarSitesForTarget(SITES[0]!, withCompanion, CATEGORIES);
    const companion = allReport.items.find((i) => i.site.id === "douban-music");
    expect(companion?.isSameBrand).toBe(true);
    expect(companion?.uniqueTags).toContain("音乐唱片");
    expect(allReport.summary.sameBrandCount).toBe(1);

    const pureCompetitors = computeSimilarSitesForTarget(SITES[0]!, withCompanion, CATEGORIES, {
      excludeSameBrand: true,
    });
    expect(pureCompetitors.items.some((i) => i.site.id === "douban-music")).toBe(false);
  });

  it("computeTopicSimilarSites 支持外部未收录站点或自由主题词探索", () => {
    const report = computeTopicSimilarSites("电影影评评分观影记录", SITES, CATEGORIES);
    expect(report.matchType).toBe("topic-discovery");
    expect(report.items.length).toBeGreaterThanOrEqual(2);
    expect(report.items.map((i) => i.site.id)).toContain("douban");
  });
});

describe("extractHtmlPageMetadata 实体解码与标签剥离（CodeQL #190-193）", () => {
  it("正常实体单次解码", () => {
    const meta = extractHtmlPageMetadata(
      '<html><head><title>Awesome AI &amp; Code &lt;3</title><meta name="description" content="a &quot;b&quot; &#39;c&#39;&nbsp;d"></head></html>',
    );
    expect(meta.title).toBe("Awesome AI & Code <3");
    expect(meta.description).toBe('a "b" \'c\' d');
  });

  it("&amp;lt; 只解成字面量 &lt;，不二次解成 <（double-escaping）", () => {
    const meta = extractHtmlPageMetadata(
      '<html><head><title>x &amp;lt;script&amp;gt; y</title><meta name="description" content="&amp;amp;"></head></html>',
    );
    expect(meta.title).toBe("x &lt;script&gt; y");
    expect(meta.description).toBe("&amp;");
  });

  it("标题内嵌标签被剥离且不拼回 <script", () => {
    const meta = extractHtmlPageMetadata(
      "<html><head><title>Hello <b>World</b><<script>script>alert(1)</title></head></html>",
    );
    expect(meta.title).not.toContain("<script");
    expect(meta.title).toContain("Hello World");
  });

  it("先解码再剥离实体编码的标签，描述也不保留可执行标签", () => {
    const meta = extractHtmlPageMetadata(
      '<title>Safe &lt;script&gt;alert(1)&lt;/script&gt; title</title><meta name="description" content="Safe &lt;img src=x onerror=alert(1)&gt; text">',
    );
    expect(meta.title).toBe("Safe alert(1) title");
    expect(meta.description).toBe("Safe text");
  });

  it("十进制、十六进制与嵌套数值实体保持为惰性文本", () => {
    const meta = extractHtmlPageMetadata(
      '<title>Decimal &#60;script&#62; Hex &#x3C;img&#x3E; Invalid &#xD800; &#x110000; &#0;</title><meta name="description" content="Nested &amp;#60;svg&amp;#62;">',
    );
    expect(meta.title).toBe("Decimal &#60;script&#62; Hex &#x3C;img&#x3E; Invalid &#xD800; &#x110000; &#0;");
    expect(meta.title).not.toContain("<script");
    expect(meta.description).toBe("Nested &#60;svg&#62;");
    expect(meta.description).not.toContain("<svg");
  });
  it("引号内 > 不提前结束标签，嵌套标签可安全剥离", () => {
    expect(extractHtmlPageMetadata('<title><a title="x>y">quoted</a></title>').title).toBe("quoted");
    expect(extractHtmlPageMetadata("<title><b><i>nested</i></b></title>").title).toBe("nested");
  });

  it("保留普通文本小于号，并丢弃未闭合标签的尾部", () => {
    expect(extractHtmlPageMetadata("<title>a < b and c</title>").title).toBe("a < b and c");
    expect(extractHtmlPageMetadata("<title>before <b</title>").title).toBe("before");
  });

  it("对 64KB 上限内的长标题保持有界输出", () => {
    const longTitle = "x".repeat(50_000);
    expect(extractHtmlPageMetadata(`<title>${longTitle}</title>`).title).toBe("x".repeat(120));
  });

  it("quote-aware meta 扫描支持单/双引号、无引号、属性内 > 与 first-wins 重复属性", () => {
    expect(extractHtmlPageMetadata('<meta name=description content=plain-value>').description).toBe("plain-value");
    expect(extractHtmlPageMetadata("<meta name='description' content='single > quoted'>").description).toBe("single > quoted");
    expect(extractHtmlPageMetadata('<meta name="description" content="first > value" content="second">').description).toBe("first > value");
    expect(extractHtmlPageMetadata('<meta name=keywords name=description content=ignored>').description).toBeNull();
  });

  it("损坏的未闭合引号属性不会让后续伪造 meta 标签进入结果", () => {
    const html = '<meta name="description content=fake>';
    expect(extractHtmlPageMetadata(html).description).toBeNull();
  });


  it("忽略 DOCTYPE、注释以及 script/style 原始文本中的伪造 meta", () => {
    const html = [
      "<!DOCTYPE html>",
      '<!-- <meta name="description" content="comment"> -->',
      '<script>const fake = \'<meta name="description" content="script">\';</script>',
      '<style>.x::after { content: \'<meta name="description" content="style">\'; }</style>',
      '<meta name="description" content="real">',
    ].join("");
    expect(extractHtmlPageMetadata(html).description).toBe("real");
  });

  it("title 内的注释不会把伪造 closing title 当作真实结束标签", () => {
    expect(extractHtmlPageMetadata(
      "<title>before <!-- </title><meta name=description content=fake> --> <b>after</b></title><meta name=description content=real>",
    )).toEqual({ title: "before after", description: "real", keywords: null });
  });

  it("缺失 script/style 结束标签时停止扫描，不接受其后的伪造 metadata", () => {
    expect(extractHtmlPageMetadata(
      '<script>const fake = "<meta name=description content=fake>";',
    ).description).toBeNull();
    expect(extractHtmlPageMetadata(
      '<style>.x:after{content:"<meta name=description content=fake>";}',
    ).description).toBeNull();
  });


  it("显式 HTML 文档只从 head 收集 metadata，忽略 body 与 head 结束后的伪标签", () => {
    const html = '<!doctype html><html><head><title>Real title</title><meta name="description" content="real"></head><meta name="description" content="after head"><body><title>fake body title</title><meta name="description" content="body fake"></body></html>';
    expect(extractHtmlPageMetadata(html)).toEqual({
      title: "Real title",
      description: "real",
      keywords: null,
    });
  });

  it("忽略 template 内外层与嵌套 template 的伪造 meta/title", () => {
    const html = '<html><head><template><meta name="description" content="outer fake"><template><meta name="description" content="inner fake"></template><title>fake template title</title></template><meta name="description" content="real"><title>real title</title></head></html>';
    expect(extractHtmlPageMetadata(html)).toEqual({
      title: "real title",
      description: "real",
      keywords: null,
    });
  });

  it("head 与 body 中的 noscript 内容均不作为 metadata 解析", () => {
    const html = '<html><head><noscript><meta name="description" content="head noscript fake"></noscript><meta name="description" content="real"></head><body><noscript><meta name="description" content="body noscript fake"></noscript></body></html>';
    expect(extractHtmlPageMetadata(html).description).toBe("real");
  });

  it("完整跳过含引号尖括号与内部子集的 DOCTYPE、处理指令和声明", () => {
    const html = '<!DOCTYPE html [ <!-- ] > <meta name=description content=doctype-comment> --> <!ENTITY fake "><meta name=description content=doctype>"> ]><?probe value="?><meta name=description content=pi>"?><!SOMETHING "<meta name=description content=declaration>"><html><head><meta name="description" content="real"></head></html>';
    expect(extractHtmlPageMetadata(html).description).toBe("real");
  });

  it("body 开始后不再接受 title、meta 或伪造的 head 元素", () => {
    const html = '<html><head><title>head title</title></head><body><meta name="description" content="body fake"><head><meta name="description" content="nested fake"></head><title>body title</title></body></html>';
    expect(extractHtmlPageMetadata(html)).toEqual({
      title: "head title",
      description: null,
      keywords: null,
    });
  });


  it("head 中出现普通 body 元素后立即关闭 metadata 上下文", () => {
    const html = '<html><head><title>real</title><div>unexpected body content</div><meta name="description" content="fake"></head></html>';
    expect(extractHtmlPageMetadata(html)).toEqual({
      title: "real",
      description: null,
      keywords: null,
    });
  });


  it("head 之前或 head 内出现非空白文本后，不再接受后续伪造 metadata", () => {
    expect(extractHtmlPageMetadata('plain text<meta name=description content=fragment fake>').description).toBeNull();
    expect(extractHtmlPageMetadata('<html><head>unexpected text<meta name=description content=head fake></head></html>').description).toBeNull();
  });

  it("template 内的 head/body 标签不能改变外层文档上下文", () => {
    const html = '<html><head><template>template text <body><meta name=description content=template fake></template><meta name=description content=real></head></html>';
    expect(extractHtmlPageMetadata(html).description).toBe("real");
  });


  it("template 内 textarea/title 原始文本不能提前结束 template 并释放伪造 meta", () => {
    const html = '<html><head><template><textarea></template><meta name=description content=textarea fake></textarea><title></template><meta name=description content=title fake></title></template><meta name=description content=real></head></html>';
    expect(extractHtmlPageMetadata(html).description).toBe("real");
  });

  it("template 内 plaintext 保守终止扫描，不采集其后的伪造 metadata", () => {
    const html = '<html><head><template><plaintext><meta name=description content=fake></template><meta name=description content=also-fake></head></html>';
    expect(extractHtmlPageMetadata(html).description).toBeNull();
  });


  it("关系边不按主机继承：同主机不同路径条目不冒领认证平替声明", () => {
    const journal = mkSite({
      id: "letterboxd-journal",
      title: "Letterboxd Journal",
      url: "https://letterboxd.com/journal/",
      categoryId: "ent-rating",
      description: "Letterboxd 官方杂志专栏",
      tags: ["影视评分", "影评", "观影记录"],
      visitCount: 60,
    });
    const toolA = mkSite({
      id: "tool-a",
      title: "Tool A",
      url: "https://tools.example.com/tool-a",
      categoryId: "ent-rating",
      description: "影视评分工具 A",
      tags: ["影视评分", "影评", "观影记录"],
      visitCount: 50,
    });
    const toolB = mkSite({
      id: "tool-b",
      title: "Tool B",
      url: "https://tools.example.com/tool-b",
      categoryId: "ent-rating",
      description: "影视评分工具 B",
      tags: ["影视评分", "影评", "观影记录"],
      visitCount: 40,
    });
    const report = computeSimilarSitesForTarget(SITES[0]!, [...SITES, journal, toolA, toolB], CATEGORIES, {
      targetRelations: [
        {
          targetSiteId: "letterboxd",
          targetTitle: "Letterboxd",
          targetUrl: "https://letterboxd.com/",
          relationType: "alternative",
          note: "国际影迷首选观影记录平替",
        },
        {
          targetTitle: "Tool A",
          targetUrl: "https://tools.example.com/tool-a",
          relationType: "alternative",
          note: "路径级关系只命中本体",
        },
      ],
      limit: 20,
    });
    const byId = new Map(report.items.map((i) => [i.site.id, i]));
    // 本体仍命中（targetSiteId 与根路径 URL 键）
    expect(byId.get("letterboxd")?.relationType).toBe("alternative");
    // 路径级关系命中本体
    expect(byId.get("tool-a")?.relationType).toBe("alternative");
    // 同主机异路径不继承：无关系类型、无认证平替理由/摘要
    for (const id of ["letterboxd-journal", "tool-b"]) {
      const item = byId.get(id);
      expect(item, id).toBeDefined();
      expect(item!.relationType).toBeNull();
      expect(item!.relationNote).toBeNull();
      expect(item!.reasons.some((r) => r.includes("认证平替"))).toBe(false);
      expect(item!.matchSummary).not.toContain("认证平替");
    }
  });

});
