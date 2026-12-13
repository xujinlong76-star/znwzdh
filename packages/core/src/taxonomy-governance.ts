/**
 * 分类与标签体系智能治理引擎 (Taxonomy Governance & Auditing Engine)
 *
 * 核心目标：
 * 1. 站点归类契合度检测（Categorization Mismatch / Candidate Ranking）
 * 2. 冗余与形近标签合并建议（Tag Consolidation & Synonym/Alias Proposal）
 * 3. 零结果搜索聚类与类目/标签缺口发现（Zero-Result Gap Discovery）
 * 4. 治理提案结构定义与状态机（Pending -> Applied / Dismissed）
 */

import { UNCATEGORIZED_SLUG } from "./category-registry.ts";

/**
 * 治理提案的全部类型（运行时真相源）。
 *
 * 队列 UI、API 校验与审计函数都从这份清单取值：新增 kind 时忘改 UI 会由
 * `admin-taxonomy-kinds.test.ts` 直接报错，而不是让提案静默落进「未知类型」。
 */
export const TAXONOMY_PROPOSAL_KINDS = [
  "categorization_mismatch",
  "tag_consolidation",
  "zero_result_gap",
  "facet_gap",
  "category_gap",
  /** 叶子站点量低于治理线：只出合并/降级提案，绝不自动动树 */
  "leaf_too_small",
  /** 同一父级下标题重复：挡住 (parent_id, title) 唯一索引的那批行 */
  "duplicate_title",
] as const;

export type TaxonomyProposalKind = (typeof TAXONOMY_PROPOSAL_KINDS)[number];

export type TaxonomyProposalStatus = "pending" | "applied" | "dismissed";

/**
 * 「未分类」兜底类目的固定 id。
 *
 * 它此前是懒创建的：`ensureCategory("未分类")` 按标题匹配，谁先触发谁建，
 * 于是没有图标/描述/排序，`sort` 挤在默认 0，也不在任何种子数据里 ——
 * 删掉类目、AI 归类失败、插件卸载的站点全都往它身上落。
 * 固定 id 之后它成为第一个「有主」的系统类目：显式种子、可从清扫中豁免、
 * 并按 slug 从导航与 sitemap 排除。
 */
export const UNCATEGORIZED_CATEGORY_ID = "cat-uncategorized";
export const UNCATEGORIZED_CATEGORY_TITLE = "未分类";

/**
 * 叶子的「健康站点量」线：低于它的叶子只出合并/降级提案，不自动动树。
 *
 * 与索引门槛（`MIN_SITES_FOR_CATEGORY_INDEX = 12`，见 web 侧 thresholds）刻意分开：
 * 12 是「够不够格被搜索引擎收录」，20 是「值不值得继续独立成一类」。
 * 前者是发布闸门，后者是治理信号；把两者合成一个数会让每次调 SEO 都改动树。
 */
export const LEAF_TOO_SMALL_MIN_SITES = 20;

/** 类目健康审计的输入节点：只描述事实，不关心它来自 DB 还是 registry */
export interface CategoryHealthNode {
  id: string;
  title: string;
  slug?: string | null;
  parentId?: string | null;
  /** 直接挂在该类目下的存活站点数（叶子只挂站点，所以不做后代聚合） */
  sites: number;
}

// 是否为“未分类”节点（按 id 或 slug 判定）
function isUncategorized(c: Pick<CategoryHealthNode, "id" | "slug">): boolean {
  return c.id === UNCATEGORIZED_CATEGORY_ID || c.slug === UNCATEGORIZED_SLUG;
}

export interface TaxonomyProposal {
  id: string;
  kind: TaxonomyProposalKind;
  targetId: string;
  targetTitle?: string | undefined;
  currentValue?: string | undefined;
  suggestedValue: string;
  confidence: number;
  reason: string;
  status: TaxonomyProposalStatus;
  meta?: Record<string, unknown> | undefined;
  createdAt: number;
  appliedAt?: number | null;
}

/**
 * 字符串 Levenshtein 编辑距离
 */
export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const aChar = a[i - 1]?.toLowerCase();
    for (let j = 1; j <= n; j++) {
      const bChar = b[j - 1]?.toLowerCase();
      const cost = aChar === bChar ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    const temp = prev;
    prev = curr;
    curr = temp;
  }

  return prev[n] ?? 0;
}

/**
 * 规范化标签形式：去除首尾空白、转小写、去除内部非字母数字标点
 */
export function normalizeTagKey(tag: string): string {
  return tag.trim().toLowerCase().replace(/[\-_.\s]+/g, "");
}

/**
 * 类目名的匹配键：与标签同口径（忽略大小写、空格与连字符）。
 *
 * 「AI 工具」和「AI工具」是同一个概念；slug 化与去重都靠它。
 */
export function normalizeCategoryKey(title: string): string {
  return normalizeTagKey(title ?? "");
}

/** AI / MCP 建议的类目名在现树里的解析结果 */
export type CategoryTitleResolution =
  | { status: "unique"; categoryId: string }
  | { status: "none" }
  | { status: "ambiguous"; categoryIds: string[] };

/**
 * 把模型给的类目名解析到已有类目：先标题、再 SKOS altLabel，要求唯一命中。
 *
 * 为什么不返回「第一个匹配」：标题历史上不唯一（实测「语言」×3），
 * 静默挑一个会让「AI 归类」的结果取决于存储顺序。歧义时交人工裁决，
 * 调用方拿 ambiguous 去产提案（同名的两个类目本身也是合并候选）。
 */
export function resolveCategoryTitleSuggestion(
  title: string,
  categories: Array<{ id: string; title: string; altLabels?: string[] | undefined }>,
): CategoryTitleResolution {
  const key = normalizeCategoryKey(title);
  if (!key) return { status: "none" };
  const hits = new Set<string>();
  for (const c of categories) {
    if (normalizeCategoryKey(c.title) === key || (c.altLabels ?? []).some((a) => normalizeCategoryKey(a) === key)) {
      hits.add(c.id);
    }
  }
  if (hits.size === 0) return { status: "none" };
  if (hits.size > 1) return { status: "ambiguous", categoryIds: [...hits] };
  return { status: "unique", categoryId: [...hits][0]! };
}

/** category_gap 提案的稳定 id：同一个建议名在队列里只有一条，重复出现累加 seenCount */
export function categoryGapProposalId(title: string): string {
  return `category_gap_${encodeURIComponent(normalizeCategoryKey(title))}`;
}

/** 是否含中日韩字符：用来区分「技术缩写」与「中文短语」两类标签。 */
function hasCJK(s: string): boolean {
  return /[\u4e00-\u9fa5\u3040-\u30ff]/.test(s);
}

/**
 * 编辑距离 1 的差异是不是「安全」的那一种。
 *
 * 这是本函数被加上的原因：纯距离判断在真实语料上精确率只有约 12.5%，
 * 会把 APM→API、GIF→Git、K3s→K8s、Preact→React、GPU→CPU、SaaS→FaaS、
 * pnpm→npm、编译器→编辑器、数据集→数据库 这些**不同技术/概念**判成拼写变体。
 * 采纳一条错误提案 = 把两个概念的站点永久合并，不可逆；而漏掉一条只是
 * 「以后人工再合」，代价极低。所以这里的取向是**宁可不出**。
 *
 * 安全判据（三条全满足才出提案）：
 *  1. 差异必须是**纯插入或纯删除**（较长串去掉一个字符即等于较短串），
 *     而不是替换。替换是缩写误判的根源：API/APM、Git/GIF 都是替换；
 *     而 Vue/Viee、github/githubb 这类真拼写错误也都是替换……所以第 1 条
 *     单独不够，必须叠加第 2 条。
 *  2. 仅限含 CJK 的标签，且差异发生在**修饰词**上：去掉/多出的那个字符
 *     属于修饰性前后缀（零/无/多/高/小/微/化/型/期/库/箱/面/式 等）。
 *     中文里「零运行时 vs 运行时」是修饰词增删、概念不变，安全；
 *     而「编译器 vs 编辑器」「数据集 vs 数据库」是替换、概念不同，被挡住。
 *  3. 纯 ASCII 的技术缩写一律不出（API/APM/K3s/GIF 每一位都承载语义）。
 *
 * 结果：ASCII 侧只保留形态规则（大小写/标点/前后缀）判定的合并，
 * 编辑距离规则退化为「中文修饰词增删」这一条窄而准的路径。
 */
function isSafeEditDistanceOne(longer: string, shorter: string): boolean {
  if (!hasCJK(longer) || !hasCJK(shorter)) return false;
  // 必须是纯增删：较长串删掉某一个字符后与较短串完全相同
  let found = false;
  for (let i = 0; i < longer.length; i++) {
    if (longer.slice(0, i) + longer.slice(i + 1) === shorter) {
      found = true;
      break;
    }
  }
  if (!found) return false;
  // 差异字符必须是修饰词：出现在首尾（修饰语通常在边缘）
  const diffAtStart = longer[0] !== shorter[0];
  const diffAtEnd = longer[longer.length - 1] !== shorter[shorter.length - 1];
  if (!diffAtStart && !diffAtEnd) return false;
  const diffChar = diffAtStart ? longer[0]! : longer[longer.length - 1]!;
  return TAG_MODIFIER_CHARS.has(diffChar);
}

/** 中文修饰性字符：增删它不改变概念（零运行时/运行时、工具库/工具箱）。 */
const TAG_MODIFIER_CHARS = new Set([
  "零", "无", "多", "高", "小", "微", "泛", "类", "非", "半", "全", "超",
  "化", "型", "期", "库", "箱", "面", "式", "性", "级", "态", "集", "链",
]);

/**
 * 标签冗余与同义合并治理审计
 */
export function auditTagConsolidation(
  tags: Array<{ tag: string; count: number }>,
  existingAliases: Record<string, string> = {},
): TaxonomyProposal[] {
  const proposals: TaxonomyProposal[] = [];
  const sorted = [...tags].sort((a, b) => b.count - a.count);

  for (let i = 0; i < sorted.length; i++) {
    const higher = sorted[i];
    if (!higher || existingAliases[higher.tag.toLowerCase()]) continue;

    for (let j = i + 1; j < sorted.length; j++) {
      const lower = sorted[j];
      if (!lower || higher.tag === lower.tag) continue;
      if (existingAliases[lower.tag.toLowerCase()]) continue;

      const normHigher = normalizeTagKey(higher.tag);
      const normLower = normalizeTagKey(lower.tag);

      // 1. 完全大小写/标点不同，或包含常见前后缀 (如 React.js vs react, dev-tools vs devtools)
      const stripSuffix = (s: string) => s.replace(/(js|ts|cli|工具|框架)$/, "");
      if (normHigher === normLower || stripSuffix(normLower) === normHigher || stripSuffix(normHigher) === normLower) {
        proposals.push({
          id: `tag_merge_${encodeURIComponent(lower.tag)}_to_${encodeURIComponent(higher.tag)}`,
          kind: "tag_consolidation",
          targetId: lower.tag,
          targetTitle: lower.tag,
          currentValue: lower.tag,
          suggestedValue: higher.tag,
          confidence: normHigher === normLower ? 0.95 : 0.88,
          reason: `标签 "${lower.tag}" (引用 ${lower.count} 次) 与主标签 "${higher.tag}" (引用 ${higher.count} 次) 形式重合，建议归一`,
          status: "pending",
          meta: { higherCount: higher.count, lowerCount: lower.count, action: "alias" },
          createdAt: Date.now(),
        });
        continue;
      }

      // 2. 编辑距离极小且低频 (如 Viee vs Vue, githubb vs github)
      //    但必须过 isSafeEditDistanceOne 这道闸：实测纯距离判据在本仓语料上
      //    会把 APM/GIF/K3s/Preact 等**不同技术**误判为拼写变体（精确率约 12.5%），
      //    采纳即不可逆地合并两个概念。闸后只剩「中文修饰词增删」这条窄路径。
      const dist = levenshteinDistance(higher.tag, lower.tag);
      const minLen = Math.min(higher.tag.length, lower.tag.length);
      const longer = higher.tag.length >= lower.tag.length ? higher.tag : lower.tag;
      const shorter = higher.tag.length >= lower.tag.length ? lower.tag : higher.tag;
      if (dist === 1 && minLen >= 3 && lower.count <= 2 && isSafeEditDistanceOne(longer, shorter)) {
        proposals.push({
          id: `tag_typo_${encodeURIComponent(lower.tag)}_to_${encodeURIComponent(higher.tag)}`,
          kind: "tag_consolidation",
          targetId: lower.tag,
          targetTitle: lower.tag,
          currentValue: lower.tag,
          suggestedValue: higher.tag,
          confidence: 0.85,
          reason: `标签 "${lower.tag}" 疑似拼写变体 (编辑距离 1)，建议并入高频标签 "${higher.tag}"`,
          status: "pending",
          meta: { higherCount: higher.count, lowerCount: lower.count, action: "merge" },
          createdAt: Date.now(),
        });
      }
    }
  }

  return proposals;
}

/**
 * 零结果检索词缺口发现审计
 */
export function auditZeroResultGaps(
  zeroQueries: Array<{ query: string; count: number; lastAt?: number }>,
  existingTags: string[] = [],
  existingCategories: Array<{ id: string; title: string; altLabels?: string[] | undefined }> = [],
  minCount = 2,
  existingSiteTerms: string[] = [],
): TaxonomyProposal[] {
  const proposals: TaxonomyProposal[] = [];
  const knownTerms = new Set<string>();

  for (const t of existingTags) knownTerms.add(t.trim().toLowerCase());
  for (const c of existingCategories) {
    knownTerms.add(c.title.trim().toLowerCase());
    for (const alt of c.altLabels ?? []) knownTerms.add(alt.trim().toLowerCase());
  }

  // A17 分类治理假阳性：Gemini/ChatGPT/Cursor 库内有站却被列零结果缺口——
  // 此前只比对标签与类目词，不查站点本身。零结果事件可能是搜索故障期
  // （如 /sites 令牌事故）留下的历史记录，审计时必须按当前收录复核：
  // 查询词被任一在库站点标题/域名覆盖（相等、包含或标题分词命中）即不算缺口。
  const normalizeTerm = (s: string): string => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  const siteTermSet = new Set<string>();
  const siteTitleNorms: string[] = [];
  for (const term of existingSiteTerms) {
    const norm = normalizeTerm(term);
    if (!norm) continue;
    siteTermSet.add(norm);
    siteTitleNorms.push(norm);
    for (const token of term.toLowerCase().split(/[\s\p{P}\p{S}]+/u)) {
      if (token) siteTermSet.add(token);
    }
  }
  const coveredBySite = (q: string): boolean => {
    const norm = normalizeTerm(q);
    if (!norm) return false;
    if (siteTermSet.has(norm) || siteTermSet.has(q.toLowerCase())) return true;
    return siteTitleNorms.some((title) => title.includes(norm));
  };

  for (const item of zeroQueries) {
    const q = item.query.trim();
    if (!q || q.length < 2 || item.count < minCount) continue;
    if (knownTerms.has(q.toLowerCase())) continue;
    if (coveredBySite(q)) continue;

    // 排除纯数字或无效长串
    if (/^\d+$/.test(q) || q.length > 30) continue;

    proposals.push({
      id: `zero_gap_${encodeURIComponent(q.toLowerCase())}`,
      kind: "zero_result_gap",
      targetId: q,
      targetTitle: q,
      currentValue: "",
      suggestedValue: q,
      confidence: Math.min(0.99, 0.65 + item.count * 0.05),
      reason: `关键词 "${q}" 遭遇了 ${item.count} 次零结果检索，尚未被现有类目或标签覆盖`,
      status: "pending",
      meta: { count: item.count, lastAt: item.lastAt ?? Date.now() },
      createdAt: Date.now(),
    });
  }

  return proposals;
}

/**
 * 叶子过小审计：站点量低于治理线的叶子只产提案，**不自动合并/删除**。
 *
 * 自动合并的诱惑很大（一次扫完就「清理」了），但树是编辑决策：
 * 空叶子可能是刚建的、十九站的叶子可能是刻意收窄的垂直类。
 * 这里只负责把「谁该被看一眼」排到人工队列里。
 */
export function auditLeafTooSmall(
  categories: CategoryHealthNode[],
  options: { minSites?: number } = {},
): TaxonomyProposal[] {
  const minSites = options.minSites ?? LEAF_TOO_SMALL_MIN_SITES;
  const proposals: TaxonomyProposal[] = [];
  const leaves = categories
    .filter((c) => Boolean(c.parentId) && !isUncategorized(c))
    .sort((a, b) => a.sites - b.sites || a.id.localeCompare(b.id));

  for (const leaf of leaves) {
    if (leaf.sites >= minSites) continue;
    const empty = leaf.sites === 0;
    proposals.push({
      id: `leaf_too_small_${leaf.id}`,
      kind: "leaf_too_small",
      targetId: leaf.id,
      targetTitle: leaf.title,
      currentValue: `${leaf.sites} 个站点`,
      suggestedValue: empty ? "降级为标签或删除" : "并入同根兄弟叶",
      // 空叶子几乎必然是历史残留；有站点但偏少的可能是刻意收窄，置信度低一档
      confidence: empty ? 0.9 : 0.7,
      reason:
        `叶子「${leaf.title}」只有 ${leaf.sites} 个站（低于健康线 ${minSites}）。` +
        `低于索引门槛时它不会进 sitemap，继续维持独立分类只会稀释导航。` +
        `建议复核：${empty ? "确认无站点后可降级为标签或删除" : "与同根兄弟叶合并，或把站点转为标签"}。` +
        `本条只记录提案，不会自动改动类目树。`,
      status: "pending",
      meta: {
        sites: leaf.sites,
        minSites,
        slug: leaf.slug ?? null,
        parentId: leaf.parentId ?? null,
        actionHint: empty ? "demote_to_tags" : "merge_into_sibling",
      },
      createdAt: Date.now(),
    });
  }

  return proposals;
}

/**
 * 同父同名审计：找出挡在 `(parent_id, title)` 唯一索引前面的那批行。
 *
 * 只查同一父级下的重名 —— 不同根下出现同名叶子是允许的（面包屑负责消歧），
 * 跨父级重名只做提示、不产提案。保留哪一条按「站点更多」定，平票时按 id
 * 排序取第一个，保证每次审计给出的 survivor 稳定。
 */
export function auditDuplicateTitles(categories: CategoryHealthNode[]): TaxonomyProposal[] {
  const groups = new Map<string, CategoryHealthNode[]>();
  for (const c of categories) {
    if (isUncategorized(c)) continue;
    const titleKey = normalizeCategoryKey(c.title);
    if (!titleKey) continue;
    const key = `${c.parentId ?? "__root__"}\u0000${titleKey}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(c);
    else groups.set(key, [c]);
  }

  const proposals: TaxonomyProposal[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ranked = [...group].sort((a, b) => b.sites - a.sites || a.id.localeCompare(b.id));
    const survivor = ranked[0]!;
    for (const loser of ranked.slice(1)) {
      proposals.push({
        id: `duplicate_title_${loser.id}`,
        kind: "duplicate_title",
        targetId: loser.id,
        targetTitle: loser.title,
        currentValue: loser.title,
        suggestedValue: survivor.title,
        confidence: 0.85,
        reason:
          `同一父级下存在 ${group.length} 个同名类目「${loser.title}」` +
          `（保留项 ${survivor.sites} 站 / 本条 ${loser.sites} 站）。` +
          `同名会让标题解析退化成「按存储顺序挑一个」，也挡住 (parent_id,title) 唯一索引。` +
          `建议把本条站点并入保留项后删除；本条不会自动合并。`,
        status: "pending",
        meta: {
          keepId: survivor.id,
          keepTitle: survivor.title,
          keepSites: survivor.sites,
          sites: loser.sites,
          slug: loser.slug ?? null,
          parentId: loser.parentId ?? null,
          groupSize: group.length,
        },
        createdAt: Date.now(),
      });
    }
  }

  return proposals;
}

/**
 * 站点分类契合度审计（基于词素重叠与特征统计）
 */
export function auditSiteCategorization(
  sites: Array<{ id: string; title: string; description?: string; categoryId: string; tags?: string[] }>,
  categories: Array<{ id: string; title: string; altLabels?: string[] | undefined }>,
): TaxonomyProposal[] {
  const proposals: TaxonomyProposal[] = [];
  const catMap = new Map<string, { id: string; title: string; keywords: string[] }>();

  for (const cat of categories) {
    const kw = [cat.title.toLowerCase(), ...(cat.altLabels ?? []).map((a) => a.toLowerCase())];
    catMap.set(cat.id, { id: cat.id, title: cat.title, keywords: kw });
  }

  for (const site of sites) {
    const text = `${site.title} ${site.description ?? ""} ${(site.tags ?? []).join(" ")}`.toLowerCase();
    const currentCat = catMap.get(site.categoryId);

    let bestCat = currentCat;
    let maxMatches = currentCat ? scoreCategoryMatch(text, currentCat.keywords) : 0;

    for (const [id, cat] of catMap.entries()) {
      if (id === site.categoryId) continue;
      const score = scoreCategoryMatch(text, cat.keywords);
      if (score > maxMatches + 1) { // 显著更匹配其它分类
        maxMatches = score;
        bestCat = cat;
      }
    }

    if (bestCat && bestCat.id !== site.categoryId && maxMatches >= 2) {
      proposals.push({
        id: `site_cat_${site.id}_to_${bestCat.id}`,
        kind: "categorization_mismatch",
        targetId: site.id,
        targetTitle: site.title,
        currentValue: currentCat ? currentCat.title : site.categoryId,
        suggestedValue: bestCat.title,
        confidence: Math.min(0.92, 0.6 + maxMatches * 0.1),
        reason: `站点 "${site.title}" 特征词与分类 "${bestCat.title}" 匹配度较高 (${maxMatches} 个关键词)，建议复核并归类至该分类`,
        status: "pending",
        meta: { siteId: site.id, fromCategoryId: site.categoryId, toCategoryId: bestCat.id, score: maxMatches },
        createdAt: Date.now(),
      });
    }
  }

  return proposals;
}

// 分类匹配打分：文本命中关键词数（<2 字的关键词不计）
function scoreCategoryMatch(text: string, keywords: string[]): number {
  let score = 0;
  for (const kw of keywords) {
    if (!kw || kw.length < 2) continue;
    if (text.includes(kw)) {
      score += 1;
    }
  }
  return score;
}
