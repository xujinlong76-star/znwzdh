/**
 * 生产类目树与注册表（category-registry.ts）的已知分叉白名单
 * （2026-12-29 全量比对审计，verify-logs/self30-1229-0427/category-parent-fork.md）。
 *
 * 为什么单独登记：生产库是历史数据投影，播种（seedCategoryRegistry）只补缺、
 * 不搬人工父级（见 packages/store/src/repository/category-registry.ts 收敛口径），
 * 所以下面 13 叶在生产挂的根与注册表不同、4 叶 id 是 UUID 而非 reg-<slug>。
 * 这不是「允许漂移」——是把存量分叉钉成恰好相等集合：
 * - CI 层（packages/core/test/category-registry.test.ts）：白名单的 registryParent
 *   必须与当前注册表一致，注册表改父级/收敛后不删登记就红，防登记过期
 *   （docs §5 清单曾因收敛未删而过期，web-novels-reading / 短剧叶即前例）。
 * - 生产层（scripts/check-category-parent-forks.mjs）：拉 /api/hub/categories
 *   按 slug 比对，实际分叉集合与本白名单多一条、少一条（已收敛未删登记）都红。
 * 搬叶对齐（甲方案）完成后：同 PR 清空对应登记，脚本对生产复跑绿才算闭环。
 */

export interface KnownParentFork {
  slug: string;
  /** 注册表父级（根 slug）；CI 断言必须等于注册表实际父级 */
  registryParent: string;
  /** 生产库父级（根 slug） */
  prodParent: string;
  reason: string;
}

export interface KnownIdFork {
  slug: string;
  /** 注册表父级（根 slug）；生产父级与此一致，分叉只在 id 形态 */
  registryParent: string;
  /** 生产库实际 id（UUID，2026-12-02 建叶时 API 生成） */
  prodId: string;
  reason: string;
}

const NEWS_FORK_REASON =
  "12 新闻叶生产整组挂 content-creation（生产根标题「资讯与创作」），注册表归 news-and-media；搬叶裁定待甲方案，合计约 256 站（2026-12-02 口径）";

/** 13 叶父级分叉：12 新闻叶 + inference-and-deployment（2026-12-29 全量比对确认无第 14 叶） */
export const KNOWN_PARENT_FORKS: readonly KnownParentFork[] = [
  { slug: "tech-news", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "official-releases", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "general-news-portals", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "finance-news", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "longform-journalism", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "international-media", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "local-news", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "niche-industry-news", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "news-aggregators", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "independent-media", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "data-journalism", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  { slug: "media-toolkit", registryParent: "news-and-media", prodParent: "content-creation", reason: NEWS_FORK_REASON },
  {
    slug: "inference-and-deployment",
    registryParent: "backend-and-cloud",
    prodParent: "ai-tools",
    reason:
      "生产挂 ai-tools（标题「推理部署与端侧框架」），注册表/navigation/align 三处一致归 backend-and-cloud；约 25 站（2026-12-02 口径），搬回后端云或改注册表承认 AI 工具待裁定",
  },
];

const ID_FORK_REASON =
  "生产 id 为 UUID（source=api，2026-12-02 建叶时 API 生成）而非 reg-<slug>，父级与注册表一致；按 reg- id 查类目的代码对本叶查不到，slug 路由不受影响";

/** 4 叶 id 形态分叉（父级一致，不算父级分叉）；比对一律按 slug，不得按 id */
export const KNOWN_ID_FORKS: readonly KnownIdFork[] = [
  { slug: "mcp-ecosystem", registryParent: "ai-tools", prodId: "809bf90e-9013-4f98-92a5-9c7caf5152d3", reason: ID_FORK_REASON },
  { slug: "ai-ppt", registryParent: "ai-tools", prodId: "26f7baf2-179b-4ca9-956b-26ed6c2f2497", reason: ID_FORK_REASON },
  { slug: "crm-and-enterprise-management", registryParent: "office-productivity", prodId: "ad8b19bc-b009-403b-9076-867941db8163", reason: ID_FORK_REASON },
  { slug: "home-media-and-self-hosted", registryParent: "entertainment", prodId: "54d6db0b-76f1-41cc-a455-5b8fab63140a", reason: ID_FORK_REASON },
];
