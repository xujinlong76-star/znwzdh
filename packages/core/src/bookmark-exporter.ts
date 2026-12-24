/**
 * 数据主权与全量灾备引擎 (Data Sovereignty & Cold Disaster Recovery Engine)
 * 纯算法跨环境实现，零依赖，跨 Node.js 与 Web 端通用。
 *
 * 核心功能：
 * 1. Netscape Bookmark HTML 规范导出 (Chrome, Safari, Firefox, Edge 标准互通)
 * 2. NavHub 全量冷备规格 (.nhbak.json) 打包与校验
 */

import type { Category, Site } from "./types.ts";

export interface NavHubColdBackup {
  /**
   * 1.0：旧包（仅 categories+sites 残缺字段），继续可恢复；
   * 1.1：P1-5 线B 覆盖扩展（层级/知名度字段 + 关系/标签/合集/插件/白名单配置域），
   * 校验端对 1.1 包做 stats 计数一致性校验（截断包拒绝）。
   */
  version: "1.0" | "1.1";
  generator: "58q8 2026 Sovereign Backup Engine";
  exportedAt: number;
  categories: Array<{
    id: string;
    title: string;
    slug?: string;
    // exactOptionalPropertyTypes 下显式带 undefined：导出侧直接透传
    // Category.description（string | null | undefined），不做缺省省略。
    description?: string | null | undefined;
    sort?: number;
    /** 分类树层级（1.0 包缺失，恢复为根类目） */
    parentId?: string | null;
    anchor?: string;
    titleEn?: string | null;
    icon?: string | null;
    enabled?: boolean;
    altLabels?: string[];
    relatedCategories?: string[];
    source?: string | null;
  }>;
  sites: Array<{
    id: string;
    /** 详情 URL 标识（2026-12-24）：恢复时保 URL，旧包缺失则派生 */
    slug?: string | null;
    title: string;
    url: string;
    description?: string | null | undefined;
    categoryId?: string | null;
    tags?: string[];
    icon?: string | null;
    enabled?: boolean;
    createdAt?: number;
    subCategoryId?: string | null;
    status?: string;
    sort?: number;
    titleEn?: string | null;
    descriptionEn?: string | null;
    screenshotKey?: string | null;
    featured?: boolean;
    source?: string | null;
    /** 知名度资产（外部证据分）：丢了排名整片归零，必须随包 */
    popularityScore?: number;
    popularitySource?: string | null;
    popularityPin?: boolean;
    actions?: unknown[];
    facets?: Record<string, string[]>;
    workspaces?: string[];
    updatedAt?: number;
  }>;
  /** 站点关系（平替/相关）；sourceSiteId/targetSiteId 为包内站点 id */
  relations?: Array<{
    id?: string;
    sourceSiteId: string;
    targetSiteId?: string | null;
    targetTitle: string;
    targetUrl: string;
    relationType: string;
    isFreeOrOpenSource?: boolean;
    note?: string | null;
    confidence?: number;
  }>;
  /** 标签元数据（站点 tags 只带名字，slug/分组/颜色在此） */
  tags?: Array<{
    name: string;
    slug: string;
    groupName?: string;
    color?: string | null;
    description?: string | null;
  }>;
  tagAliases?: Array<{ alias: string; tagSlug: string }>;
  collections?: Array<{
    id: string;
    slug: string;
    title: string;
    description?: string | null;
    kind?: string;
    icon?: string | null;
    sort?: number;
    enabled?: boolean;
    items: Array<{ siteId: string; sort?: number; note?: string | null }>;
  }>;
  /** 插件定义；owner 身份不导出（恢复降级展示串），published 恢复降 pending */
  plugins?: Array<{
    slug: string;
    kind: string;
    name: string;
    description: string;
    icon?: string | null;
    tags?: string[];
    author?: string | null;
    authorKind?: string | null;
    license?: string | null;
    homepage?: string | null;
    version: string;
    manifest: unknown;
    status: string;
    source?: string;
    authorVerified?: boolean;
    forkedFromSlug?: string | null;
    featured?: boolean;
    featuredRank?: number;
    versions?: Array<{
      version: string;
      manifest: unknown;
      changelog?: string | null;
      checksum: string;
      publishedAt: number;
    }>;
  }>;
  /** 白名单系统配置键（导出/恢复双侧按 backup-inventory 白名单过滤） */
  systemStates?: Array<{ key: string; value: unknown }>;
  /** 插件订阅源（P14-C2 行级表）；同步租约不导出，恢复时租约清零 */
  pluginTaps?: Array<{
    id: string;
    name: string;
    url: string;
    urlNormalized: string;
    description?: string | null;
    enabled?: boolean;
    pluginCount?: number;
    lastSyncedAt?: number | null;
    createdAt?: number;
    updatedAt?: number;
  }>;
  stats: {
    categoryCount: number;
    siteCount: number;
    relationCount?: number;
    tagCount?: number;
    collectionCount?: number;
    pluginCount?: number;
    systemStateCount?: number;
    pluginTapCount?: number;
  };
}

/** 冷备扩展域（由仓储层采集，core 只负责打包/校验形状） */
export interface NavHubBackupDomains {
  relations?: NavHubColdBackup["relations"];
  tags?: NavHubColdBackup["tags"];
  tagAliases?: NavHubColdBackup["tagAliases"];
  collections?: NavHubColdBackup["collections"];
  plugins?: NavHubColdBackup["plugins"];
  systemStates?: NavHubColdBackup["systemStates"];
  pluginTaps?: NavHubColdBackup["pluginTaps"];
}

// HTML 转义（& < > " '），导出书签文件用
function escapeHtml(str: string): string {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * 将 NavHub 分类与站点导出为标准的 Netscape Bookmarks HTML 格式
 */
export function exportNetscapeBookmarks(categories: Category[], sites: Site[]): string {
  const catMap = new Map<string, { category: Category; sites: Site[] }>();
  const uncategorized: Site[] = [];

  for (const cat of categories) {
    catMap.set(cat.id, { category: cat, sites: [] });
  }

  for (const site of sites) {
    if (site.categoryId && catMap.has(site.categoryId)) {
      catMap.get(site.categoryId)!.sites.push(site);
    } else {
      uncategorized.push(site);
    }
  }

  const lines: string[] = [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file. It will be read and overwritten. DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
  ];

  for (const { category, sites: catSites } of catMap.values()) {
    if (catSites.length === 0) continue;
    const addDate = Math.floor((category.createdAt || Date.now()) / 1000);
    const lastModified = Math.floor((category.updatedAt || Date.now()) / 1000);
    lines.push(`    <DT><H3 ADD_DATE="${addDate}" LAST_MODIFIED="${lastModified}">${escapeHtml(category.title)}</H3>`);
    lines.push("    <DL><p>");

    for (const site of catSites) {
      if (!site.url || !/^https?:\/\//i.test(site.url)) continue;
      const siteAddDate = Math.floor((site.createdAt || Date.now()) / 1000);
      const siteIcon = site.icon || site.iconKey || "";
      const iconAttr = siteIcon ? ` ICON="${escapeHtml(siteIcon)}"` : "";
      const tagsAttr = site.tags && site.tags.length > 0 ? ` TAGS="${escapeHtml(site.tags.join(","))}"` : "";
      lines.push(`        <DT><A HREF="${escapeHtml(site.url)}" ADD_DATE="${siteAddDate}"${iconAttr}${tagsAttr}>${escapeHtml(site.title)}</A>`);
      if (site.description) {
        lines.push(`        <DD>${escapeHtml(site.description)}`);
      }
    }

    lines.push("    </DL><p>");
  }

  if (uncategorized.length > 0) {
    lines.push(`    <DT><H3 ADD_DATE="${Math.floor(Date.now() / 1000)}">未分类书签</H3>`);
    lines.push("    <DL><p>");
    for (const site of uncategorized) {
      if (!site.url || !/^https?:\/\//i.test(site.url)) continue;
      const siteAddDate = Math.floor((site.createdAt || Date.now()) / 1000);
      const siteIcon = site.icon || site.iconKey || "";
      const iconAttr = siteIcon ? ` ICON="${escapeHtml(siteIcon)}"` : "";
      const tagsAttr = site.tags && site.tags.length > 0 ? ` TAGS="${escapeHtml(site.tags.join(","))}"` : "";
      lines.push(`        <DT><A HREF="${escapeHtml(site.url)}" ADD_DATE="${siteAddDate}"${iconAttr}${tagsAttr}>${escapeHtml(site.title)}</A>`);
      if (site.description) {
        lines.push(`        <DD>${escapeHtml(site.description)}`);
      }
    }
    lines.push("    </DL><p>");
  }

  lines.push("</DL><p>");
  return lines.join("\n");
}

/**
 * 冷备载荷（信封 v2 的 payload / 1.1 明文包的本体）：分类、站点与
 * 扩展域（关系/标签/合集/插件/白名单配置）同一份字段映射。
 *
 * 抽出来是为了让明文打包与 v2 信封共用同一份映射：两处各写一份
 * map，字段口径迟早分叉（一边带了某字段、另一边没带，恢复结果就不同）。
 */
export function buildColdBackupPayload(
  categories: Category[],
  sites: Site[],
  domains: NavHubBackupDomains = {},
): {
  categories: NavHubColdBackup["categories"];
  sites: NavHubColdBackup["sites"];
  relations: NonNullable<NavHubColdBackup["relations"]>;
  tags: NonNullable<NavHubColdBackup["tags"]>;
  tagAliases: NonNullable<NavHubColdBackup["tagAliases"]>;
  collections: NonNullable<NavHubColdBackup["collections"]>;
  plugins: NonNullable<NavHubColdBackup["plugins"]>;
  systemStates: NonNullable<NavHubColdBackup["systemStates"]>;
  pluginTaps: NonNullable<NavHubColdBackup["pluginTaps"]>;
} {
  return {
    categories: categories.map((c) => ({
      id: c.id,
      title: c.title,
      slug: c.slug || c.id,
      description: c.description,
      sort: c.sort,
      // 层级与资产字段（P1-5 线B）：丢 parentId 恢复后分类树变平铺
      parentId: c.parentId ?? null,
      anchor: c.anchor,
      titleEn: c.titleEn ?? null,
      icon: c.icon ?? null,
      enabled: c.enabled,
      altLabels: c.altLabels ?? [],
      relatedCategories: c.relatedCategories ?? [],
      source: c.source ?? null,
    })),
    sites: sites.map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url,
      description: s.description,
      categoryId: s.categoryId,
      tags: s.tags,
      icon: s.icon || s.iconKey || null,
      enabled: s.enabled,
      createdAt: s.createdAt,
      subCategoryId: s.subCategoryId ?? null,
      status: s.status,
      sort: s.sort,
      slug: s.slug ?? null,
      titleEn: s.titleEn ?? null,
      descriptionEn: s.descriptionEn ?? null,
      screenshotKey: s.screenshotKey ?? null,
      featured: s.featured ?? false,
      source: s.source ?? null,
      popularityScore: s.popularityScore ?? 0,
      popularitySource: s.popularitySource ?? null,
      popularityPin: s.popularityPin ?? false,
      actions: (s.actions ?? []) as unknown[],
      facets: s.facets ?? {},
      workspaces: s.workspaces ?? [],
      updatedAt: s.updatedAt,
      // 派生字段（health/liveMetrics/visitCount/trendScore/weight）显式不导出：
      // 声明见 store backup-inventory 的 BACKUP_SITE_DERIVED_FIELDS，恢复后任务重算。
    })),
    relations: domains.relations ?? [],
    tags: domains.tags ?? [],
    tagAliases: domains.tagAliases ?? [],
    collections: domains.collections ?? [],
    plugins: domains.plugins ?? [],
    systemStates: domains.systemStates ?? [],
    pluginTaps: domains.pluginTaps ?? [],
  };
}

/**
 * 打包 NavHub 全量冷备 JSON 字符串（1.1 明文格式）。
 *
 * 新导出走 backup-envelope.ts 的 v2 信封（带完整性哈希与可选加密）；
 * 本函数保留给 replace 留底与旧工具链/测试夹具，恢复端对 1.0/1.1
 * 旧包与 v2 信封三路兼容（1.1 包 stats 计数不一致即拒，见校验端）。
 */
export function exportNavHubBackup(categories: Category[], sites: Site[], domains: NavHubBackupDomains = {}): string {
  const payload = buildColdBackupPayload(categories, sites, domains);
  const backup: NavHubColdBackup = {
    version: "1.1",
    generator: "58q8 2026 Sovereign Backup Engine",
    exportedAt: Date.now(),
    categories: payload.categories,
    sites: payload.sites,
    relations: payload.relations,
    tags: payload.tags,
    tagAliases: payload.tagAliases,
    collections: payload.collections,
    plugins: payload.plugins,
    systemStates: payload.systemStates,
    pluginTaps: payload.pluginTaps,
    stats: {
      categoryCount: categories.length,
      siteCount: sites.length,
      relationCount: payload.relations.length,
      tagCount: payload.tags.length,
      collectionCount: payload.collections.length,
      pluginCount: payload.plugins.length,
      systemStateCount: payload.systemStates.length,
      pluginTapCount: payload.pluginTaps.length,
    },
  };

  return JSON.stringify(backup, null, 2);
}

/**
 * 校验冷备文件并返回解析结果
 */
export function validateNavHubBackup(jsonStr: string): {
  valid: boolean;
  backup?: NavHubColdBackup;
  error?: string;
} {
  try {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || typeof parsed !== "object") {
      return { valid: false, error: "无效的 JSON 数据" };
    }
    if (parsed.version !== "1.0" && parsed.version !== "1.1") {
      return { valid: false, error: `不支持的备份版本: ${parsed.version}` };
    }
    if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.sites)) {
      return { valid: false, error: "缺少 categories 或 sites 数组" };
    }
    for (const field of ["relations", "tags", "tagAliases", "collections", "plugins", "systemStates", "pluginTaps"] as const) {
      if (parsed[field] !== undefined && !Array.isArray(parsed[field])) {
        return { valid: false, error: `备份域 ${field} 不是数组` };
      }
    }
    /**
     * 1.1 包做 stats 计数一致性校验：截断包（只剩前 N 条但 JSON 闭合）此前
     * 会被当完整包恢复。1.0 旧包不做此校验（旧导出 stats 口径未经此守卫，
     * 强校验会误杀存量包；完整性信封归 P1-5 线A）。
     */
    if (parsed.version === "1.1" && parsed.stats && typeof parsed.stats === "object") {
      const counts: Array<[string, number, number]> = [
        ["categoryCount", parsed.stats.categoryCount, parsed.categories.length],
        ["siteCount", parsed.stats.siteCount, parsed.sites.length],
        ["relationCount", parsed.stats.relationCount ?? 0, (parsed.relations ?? []).length],
        ["tagCount", parsed.stats.tagCount ?? 0, (parsed.tags ?? []).length],
        ["collectionCount", parsed.stats.collectionCount ?? 0, (parsed.collections ?? []).length],
        ["pluginCount", parsed.stats.pluginCount ?? 0, (parsed.plugins ?? []).length],
        ["systemStateCount", parsed.stats.systemStateCount ?? 0, (parsed.systemStates ?? []).length],
        ["pluginTapCount", parsed.stats.pluginTapCount ?? 0, (parsed.pluginTaps ?? []).length],
      ];
      for (const [name, declared, actual] of counts) {
        if (declared !== actual) {
          return { valid: false, error: `备份计数不一致（${name} 声明 ${declared}，实际 ${actual}）：包可能已截断或损坏` };
        }
      }
    }
    return {
      valid: true,
      backup: parsed as NavHubColdBackup,
    };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : "JSON 解析失败" };
  }
}
