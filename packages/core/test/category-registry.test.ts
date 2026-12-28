/**
 * 类目权威树的不变量（2026-10-22 类目树升级方案 §3、§4）。
 *
 * 这棵树是安装/富化/MCP 唯一能解析到的封闭集合，所以它自己必须先立住：
 * 1. **深度硬上限 2**——`sidebar.tsx` 只渲染两级，对标样本里没有任何可达目录用 3 层；
 * 2. **每根 ≤32 叶**——侧栏一屏扫完的软上限（对标中文专业站 13–19 根）；
 *    15 是 2026-11-11 为 AI 工具新叶「AI 短剧创作」抬的一格，16 是同日学习成长
 *    一次收进两个线上实叶（求职招聘、考试备考）后到达的实数；其余根仍 ≤15；
 *    18 是 2026-11-29 为 P1 清洗新增的 4 个真实二级抬的一格（消费生活 15→17，另两叶分属办公效率与娱乐）；
 *    32 是 2026-12-02 分类树结构调整抬的（William 点选「拆胖叶+新建叶+清空根」）——
 *    5 个库里 0 子叶 0 站的空根并入实况库早已合并的根，合并根承接两棵旧根的叶子
 *    （消费生活 31、后端与云 28、影音娱乐 28、学习成长 22，按规格 §1.3 搬运规则
 *    逐叶验算；规格 §3 旧文的 30/27/24 是算术笔误，2026-12-07 随注册表合并更正），
 *    32=现最大 31+小余量，
 *    仍作防失控生长的气味守卫；若某根再涨过 32，应先拆根/拆叶而不是再抬上限。
 *    根数同批 19→14（被删根名走合并根 altLabels/legacyTitles 继续解析）。
 * 3. **命名规则自洽**——registry 是「人工/AI 不许造名」的依据，自己违规就是双倍违规；
 * 4. **一个旧标题只能有一个归宿**——`legacyTitles`/`altLabels` 撞车会让标题解析
 *    重新退化成「凭存储顺序挑一个」（就是今天「语言」×3 的形态）。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CATEGORY_REGISTRY,
  CATEGORY_REGISTRY_ROOTS,
  REGISTRY_BY_SLUG,
  REGISTRY_BY_TITLE,
  UNCATEGORIZED_SLUG,
  isRegistryLeaf,
  isRegistryRoot,
  registryId,
  registryLeaves,
  registryRoots,
  resolveRegistryEntry,
  resolveRegistryLeaf,
} from "../src/category-registry.ts";
import { KNOWN_ID_FORKS, KNOWN_PARENT_FORKS } from "../src/category-parent-forks.ts";
import {
  CATEGORY_SLUG_MAX,
  assertCategoryName,
  categorySlug,
  categoryTitleUnits,
  CATEGORY_TITLE_MAX_UNITS,
} from "../src/taxonomy-rules.ts";

const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe("结构", () => {
  // 2026-12-02 分类树结构调整：5 空根（运维与安全/数据与分析/学术科研/游戏电竞/
  // 公共服务）并入合并根，根数 19→14、sort 重排 1–14。
  it("14 个一级根，sort 恰为 1–14", () => {
    expect(CATEGORY_REGISTRY_ROOTS).toHaveLength(14);
    expect(registryRoots()).toHaveLength(14);
    expect(CATEGORY_REGISTRY_ROOTS.map((r) => r.sort)).toEqual(
      Array.from({ length: 14 }, (_, i) => i + 1),
    );
  });

  it("每个根 ≤32 叶", () => {
    for (const root of CATEGORY_REGISTRY_ROOTS) {
      // 2026-11-29：上限 16→18（主聊方案 a）——本次 P1 清洗新增 4 个真实二级（消费生活 +2：store-building、food-and-dining；另 tasks-and-todo、video-platforms），消费生活 15→17 叶，均为合法错类修正；上限仍为防失控生长的气味守卫，继续生效。
      // 2026-12-02：上限 18→32——5 空根并入合并根后消费生活 31 叶为现最大，32 留小余量（理由见文件头）；再涨过 32 先拆根/拆叶，不再抬上限。
      expect(root.leaves.length, `${root.title} 叶子数 ${root.leaves.length}`).toBeLessThanOrEqual(32);
      expect(root.leaves.length, `${root.title} 没有叶子，站点无处可挂`).toBeGreaterThan(0);
      expect(registryLeaves(root.slug)).toHaveLength(root.leaves.length);
    }
  });

  it("深度硬上限 2：父级必须是无父的根", () => {
    for (const entry of CATEGORY_REGISTRY) {
      if (!entry.parentSlug) continue;
      const parent = REGISTRY_BY_SLUG.get(entry.parentSlug);
      expect(parent, `孤儿条目 ${entry.slug} 的父级 ${entry.parentSlug} 不存在`).toBeDefined();
      expect(parent!.parentSlug, `${entry.slug} 挂在非根节点上（3 层）`).toBeUndefined();
    }
  });

  it("slug 全局唯一、ASCII 形态、长度受限", () => {
    const seen = new Set<string>();
    for (const entry of CATEGORY_REGISTRY) {
      expect(entry.slug, `${entry.title} 的 slug 形态非法`).toMatch(SLUG_SHAPE);
      expect(entry.slug.length).toBeLessThanOrEqual(CATEGORY_SLUG_MAX);
      expect(seen.has(entry.slug), `slug 重复：${entry.slug}`).toBe(false);
      seen.add(entry.slug);
    }
    expect(seen.size).toBe(CATEGORY_REGISTRY.length);
  });

  it("英文名派生的 slug 不与别的条目撞车（人工/AI 新建走生成器，不能撞上手写 slug）", () => {
    // registry 的 slug 是手写的（对标 PH/G2 的英文 URL），生成器只服务手工/AI 新建。
    // 但两条路径共用同一个全局唯一索引，所以「生成结果落到别人头上」必须不可能。
    for (const entry of CATEGORY_REGISTRY) {
      const derived = categorySlug(entry.titleEn, entry.title);
      const owner = REGISTRY_BY_SLUG.get(derived);
      expect(owner === undefined || owner.slug === entry.slug, `${entry.title} 派生 slug ${derived} 指向 ${owner?.slug}`).toBe(true);
    }
  });

  it("每个名字都过命名规则", () => {
    for (const entry of CATEGORY_REGISTRY) {
      expect(() => assertCategoryName({ title: entry.title, titleEn: entry.titleEn }), `${entry.title} 命名不合规`).not.toThrow();
      expect(categoryTitleUnits(entry.title)).toBeLessThanOrEqual(CATEGORY_TITLE_MAX_UNITS);
    }
  });

  it("同父之下标题不重复", () => {
    for (const root of CATEGORY_REGISTRY_ROOTS) {
      const titles = [root.title, ...root.leaves.map((l) => l.title)];
      expect(new Set(titles).size, `${root.title} 子树内有重名`).toBe(titles.length);
    }
  });

  it("内部 id 稳定且与种子时代的 cat-* 区分", () => {
    expect(registryId("ai-tools")).toBe("reg-ai-tools");
    expect(CATEGORY_REGISTRY.every((c) => !c.slug.startsWith("cat-"))).toBe(true);
  });
});

describe("解析", () => {
  it("一个旧标题只能有一个归宿", () => {
    // REGISTRY_BY_TITLE 在构造期就会为撞车抛错；这里再断一次映射数量。
    const pairs: Array<[string, string]> = [];
    for (const entry of CATEGORY_REGISTRY) {
      for (const name of [entry.title, ...entry.altLabels, ...entry.legacyTitles]) pairs.push([name.trim().toLowerCase(), entry.slug]);
    }
    const byKey = new Map<string, string>();
    for (const [key, slug] of pairs) {
      const prev = byKey.get(key);
      // 自己声明两次（标题既是 title 又出现在 legacyTitles）无害；跨条目撞车才是 bug
      expect(prev === undefined || prev === slug, `「${key}」同时指向 ${prev} 与 ${slug}`).toBe(true);
      byKey.set(key, slug);
    }
    expect(byKey.size).toBe(REGISTRY_BY_TITLE.size);
  });

  it("站点归属只接受叶子，一级根一律拒绝", () => {
    expect(isRegistryRoot("ai-tools")).toBe(true);
    expect(isRegistryLeaf("ai-tools")).toBe(false);
    expect(isRegistryLeaf("chat-assistants")).toBe(true);
    expect(resolveRegistryLeaf("AI 工具")).toBeNull();

    expect(isRegistryLeaf("chat-assistants")).toBe(true);
    expect(resolveRegistryLeaf("大模型对话助手")!.slug).toBe("chat-assistants");
    expect(resolveRegistryLeaf("chat-assistants")!.parentSlug).toBe("ai-tools");
  });

  it("受众式旧根名解析到新根（供 P3 迁移按标题反查）", () => {
    for (const legacy of ["AI工具包", "投资者工具包", "自媒体工具包", "开发者工具包"]) {
      const hit = resolveRegistryEntry(legacy);
      expect(hit, `${legacy} 没有归宿`).toBeDefined();
      expect(hit!.parentSlug, `${legacy} 应落在一级根`).toBeUndefined();
    }
  });

  // 2026-12-02 分类树结构调整：5 空根名经合并根 legacyTitles 继续解析到合并根，
  // 4 新叶可按标题解析为叶（家庭影音与自建服务长名走 altLabels）。
  it("被并空根名解析到合并根，4 新叶解析为叶", () => {
    const merged: Array<[string, string]> = [
      ["运维与安全", "backend-and-cloud"],
      ["数据与分析", "backend-and-cloud"],
      ["学术科研", "learning-growth"],
      ["游戏电竞", "entertainment"],
      ["公共服务", "consumer-life"],
    ];
    for (const [name, slug] of merged) {
      const hit = resolveRegistryEntry(name);
      expect(hit?.slug, `${name} 应解析到 ${slug}`).toBe(slug);
      expect(hit!.parentSlug).toBeUndefined();
    }
    const leaves: Array<[string, string]> = [
      ["MCP 生态", "mcp-ecosystem"],
      ["AI PPT", "ai-ppt"],
      ["影音与自建服务", "home-media-and-self-hosted"],
      ["家庭影音与自建服务", "home-media-and-self-hosted"],
      ["CRM 与企业管理", "crm-and-enterprise-management"],
    ];
    for (const [name, slug] of leaves) {
      expect(resolveRegistryLeaf(name)?.slug, `${name} 应解析为叶 ${slug}`).toBe(slug);
    }
  });

  it("解析不出返回 null（调用方落未分类并产提案）", () => {
    expect(resolveRegistryEntry("")).toBeNull();
    expect(resolveRegistryEntry(null)).toBeNull();
    expect(resolveRegistryEntry("完全不存在的类目名")).toBeNull();
    expect(registryId(UNCATEGORIZED_SLUG)).toBe("reg-uncategorized");
  });

  it("条目总数 = 14 根 + 各根叶子数", () => {
    const leaves = CATEGORY_REGISTRY_ROOTS.reduce((n, r) => n + r.leaves.length, 0);
    expect(CATEGORY_REGISTRY.length).toBe(14 + leaves);
    expect(CATEGORY_REGISTRY.length).toBe(REGISTRY_BY_SLUG.size);
  });
});

describe("前端内置的导航基线必须是权威树的快照", () => {
  // apps/web-overlay/src/navsphere/content/navigation.json 是「中枢没起来 / 空库」时的
  // 内容兜底（github.ts 的 baselineFor）。它在 .gitignore 的 apps/web/src/* 里、
  // 又不像其它自研文件那样进过 overlay，所以 vendor-web 每次升级底座都会把上游
  // 那份演示版（旧默认文件 10 根 / 37 子）盖回来。这条断言把「基线 = 权威树形状」钉住：
  // 一旦被上游文件覆盖，第一个用例就会红。
  const repoRoot = resolve(__dirname, "..", "..", "..");
  const baselinePath = join(repoRoot, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");

  const readBaseline = () =>
    JSON.parse(readFileSync(baselinePath, "utf8")) as {
      navigationItems: Array<{
        id: string;
        title: string;
        subCategories?: Array<{ id: string; title: string }>;
      }>;
    };

  it("基线文件存在且不是上游演示版（根必须全部解析得到一级根）", () => {
    const data = readBaseline();
    expect(data.navigationItems.length).toBeGreaterThan(0);
    for (const node of data.navigationItems) {
      const root = resolveRegistryEntry(node.title);
      expect(root, `基线里的一级根「${node.title}」不在权威树里（八成是被 vendor 盖回上游版了）`).toBeTruthy();
      expect(root!.parentSlug ?? null, `「${node.title}」在权威树里是叶子，不能当一级根`).toBeNull();
      expect(node.id, `基线根 id 必须是 registryId 派生的稳定 id`).toBe(registryId(root!.slug));
    }
  });

  it("基线里的子类目都解析得到该根下的叶子", () => {
    for (const node of readBaseline().navigationItems) {
      const root = resolveRegistryEntry(node.title)!;
      for (const sub of node.subCategories ?? []) {
        const leaf = resolveRegistryLeaf(sub.title);
        expect(leaf, `基线子类目「${sub.title}」解析不到权威树叶子`).toBeTruthy();
        expect(leaf!.parentSlug, `基线子类目「${sub.title}」挂到了「${root.title}」下，权威树里父级不是它`).toBe(root.slug);
        expect(sub.id).toBe(registryId(leaf!.slug));
      }
    }
  });

  it("基线不含「未分类」：兜底页不该把兜底桶当目录展示", () => {
    const titles = readBaseline().navigationItems.map((n) => n.title);
    expect(titles).not.toContain("未分类");
  });

  it("导航覆盖注册表叶子的情况要出报告（反向覆盖，REG-28）", () => {
    // 导航是冷启动兜底子集，不断言全覆盖；但覆盖数必须钉住、缺失叶逐名可见，避免再静默缺叶。
    // 2026-12-08 实测：导航覆盖 113/242 叶（ai-safety-and-alignment 已补）。
    const coveredSlugs = new Set<string>();
    for (const node of readBaseline().navigationItems) {
      for (const sub of node.subCategories ?? []) {
        const leaf = resolveRegistryLeaf(sub.title);
        expect(leaf, `基线子类目「${sub.title}」解析不到权威树叶子`).toBeTruthy();
        coveredSlugs.add(leaf!.slug);
      }
    }
    const leaves = CATEGORY_REGISTRY.filter((e) => e.parentSlug);
    const missing = leaves.filter((e) => !coveredSlugs.has(e.slug)).map((e) => e.slug);
    expect(leaves.length).toBe(242);
    expect(coveredSlugs.size).toBe(113);
    expect(missing).toHaveLength(242 - 113);
  });
});

describe("生产父级分叉白名单（CI 层，防登记过期与仓库侧漂移）", () => {
  // 2026-12-29 全量比对：生产与注册表父级分叉恰 13 叶（12 新闻叶 +
  // inference-and-deployment），id 形态分叉 4 叶（UUID，父级一致）。
  // 本层无网络，只钉白名单与注册表自洽；生产实际集合由
  // scripts/check-category-parent-forks.mjs 巡检恰好相等。
  it("白名单恰 13 条父级分叉 + 4 条 id 分叉，slug 不重复、两表不重叠", () => {
    expect(KNOWN_PARENT_FORKS).toHaveLength(13);
    expect(KNOWN_ID_FORKS).toHaveLength(4);
    const parentSlugs = KNOWN_PARENT_FORKS.map((f) => f.slug);
    const idSlugs = KNOWN_ID_FORKS.map((f) => f.slug);
    expect(new Set(parentSlugs).size).toBe(13);
    expect(new Set(idSlugs).size).toBe(4);
    expect(parentSlugs.filter((s) => idSlugs.includes(s))).toEqual([]);
  });

  it("每条登记的 registryParent 等于注册表实际父级（注册表改了父级而登记未删就红）", () => {
    for (const fork of [...KNOWN_PARENT_FORKS, ...KNOWN_ID_FORKS]) {
      const entry = REGISTRY_BY_SLUG.get(fork.slug);
      expect(entry, `白名单 slug ${fork.slug} 已不在注册表里，登记过期须删`).toBeDefined();
      expect(entry!.parentSlug, `${fork.slug} 注册表父级已变，白名单登记过期须同步删改`).toBe(fork.registryParent);
      expect(isRegistryLeaf(fork.slug), `${fork.slug} 必须是注册表叶子`).toBe(true);
      expect(isRegistryRoot(fork.registryParent), `${fork.slug} 的 registryParent 必须是注册表根`).toBe(true);
      expect(fork.reason.length, `${fork.slug} 登记必须写明原因`).toBeGreaterThan(0);
    }
  });

  it("父级分叉的 prodParent 是注册表根且与 registryParent 不同", () => {
    for (const fork of KNOWN_PARENT_FORKS) {
      expect(isRegistryRoot(fork.prodParent), `${fork.slug} 的 prodParent ${fork.prodParent} 不是注册表根`).toBe(true);
      expect(fork.prodParent).not.toBe(fork.registryParent);
    }
  });

  it("id 分叉的 prodId 不是 reg-<slug> 形态（收敛成 reg- 后登记须删，生产脚本判红提示）", () => {
    for (const fork of KNOWN_ID_FORKS) {
      expect(fork.prodId).not.toBe(registryId(fork.slug));
      expect(fork.prodId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
  });
});
