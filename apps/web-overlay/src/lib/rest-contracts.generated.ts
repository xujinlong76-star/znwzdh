/**
 * 自动生成，请勿手改。
 *
 * 事实源：packages/core/src/rest-responses.ts 的 RESPONSE_SCHEMA_BINDINGS。
 * 重新生成：node --experimental-strip-types scripts/generate-rest-contract-types.mjs
 * 漂移门禁：scripts/generate-rest-contract-types.test.ts（生成物与源码不同源即红）。
 *
 * 这里的形状与 /api/openapi.json 的 components.schemas 是同一次 zod -> JSON Schema
 * 转换的产物，所以前端类型、文档、契约测试三者只可能一起变。
 */

/**
 * GET /api/auth-nh/session
 */
export interface AuthSessionResponse {
  session: {
    id: string;
    userId: string;
    expiresAt: string;
    [key: string]: unknown;
  };
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/health
 */
export interface HealthResponse {
  ok: true;
  mode: "lite" | "standard";
  capabilities: {
    semantic: boolean;
    fts: boolean;
    llm: boolean;
    notes: string[];
  };
  db: {
    ok: boolean;
  };
  stats: {
    sites: number;
    categories: number;
    tags: number;
    broken: number;
    pending: number;
    trashed: number;
  } | null;
  embedding?: {
    cache: {
      size: number;
      hits: number;
      misses: number;
    };
  };
  navSnapshot?: {
    version: number | null;
    triggersMissing: number;
    cached: boolean;
    ttlMs: number;
  };
  [key: string]: unknown;
}

/**
 * GET /api/search
 * POST /api/search
 */
export interface SearchResponse {
  hits: ({
    siteId: string;
    score: number;
    contributions: Record<string, {
      rank: number;
      value: number;
    }>;
    site: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
  })[];
  items: ({
    siteId: string;
    score: number;
    contributions: Record<string, {
      rank: number;
      value: number;
    }>;
    site: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
  })[];
  channelsUsed: string[];
  semanticAvailable: boolean;
  tookMs: number;
  offset?: number;
  hasMore?: boolean;
  fallback?: "filter" | "fuzzy";
  planner?: "early-exit";
  channelTimings?: {
    exactMs: number;
    ftsMs: number;
    pinyinMs: number;
    semanticMs: number;
    skippedSemantic: boolean;
    semanticFiltered: number;
  };
  inferredFacets?: Record<string, string[]>;
  inferredTag?: string;
  inferredCategory?: string;
  excludedTerms?: string[];
  didYouMean?: string;
  correction?: {
    original: string;
    corrected: string;
    reason: "alias" | "pinyin-typo" | "spelling" | "chinese-typo";
  };
  queryExpansion?: string[];
  suggestions?: string[];
  popular?: string[];
  suggestionsDegraded?: true;
  relationHits?: ({
    targetTitle: string;
    targetUrl: string;
    relationType: string;
    sourceSite: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/search/hotwords
 */
export interface SearchHotwordsResponse {
  hotwords: string[];
  suggestionsDegraded?: true;
  [key: string]: unknown;
}

/**
 * GET /api/sites
 * GET /api/sites/{id}/similar
 */
export type SiteListResponse = ({
  id: string;
  url: string;
  title: string;
  categoryId: string;
  tags: string[];
  status: "active" | "pending" | "broken" | "archived";
  enabled: boolean;
  sort: number;
  weight: number;
  health: {
    ok: boolean;
    httpStatus?: number | null;
    latencyMs?: number | null;
    redirectTo?: string | null;
    error?: string | null;
    lastCheckedAt?: number | null;
  };
  createdAt: number;
  updatedAt: number;
  titleEn?: string | null;
  description?: string | null;
  descriptionEn?: string | null;
  iconKey?: string | null;
  screenshotKey?: string | null;
  subCategoryId?: string | null;
  featured?: boolean;
  source?: string | null;
  visitCount?: number;
  lastVisitedAt?: number | null;
  trendScore?: number;
  deletedAt?: number | null;
  workspaces?: string[];
  facets?: Record<string, string[]>;
  [key: string]: unknown;
})[];

/**
 * GET /api/categories
 */
export type CategoryListResponse = ({
  id: string;
  anchor: string;
  parentId: string | null;
  title: string;
  enabled: boolean;
  sort: number;
  createdAt: number;
  updatedAt: number;
  titleEn?: string | null;
  slug?: string | null;
  description?: string | null;
  icon?: string | null;
  source?: string | null;
  altLabels?: string[];
  relatedCategories?: string[];
  [key: string]: unknown;
})[];

/**
 * GET /api/categories/page
 */
export interface CategoryPageResponse {
  items: ({
    id: string;
    anchor: string;
    parentId: string | null;
    title: string;
    enabled: boolean;
    sort: number;
    createdAt: number;
    updatedAt: number;
    titleEn?: string | null;
    slug?: string | null;
    description?: string | null;
    icon?: string | null;
    source?: string | null;
    altLabels?: string[];
    relatedCategories?: string[];
    [key: string]: unknown;
  })[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * GET /api/categories/counts
 */
export interface CategoryCountsResponse {
  counts: {
    categoryId: string;
    sites: number;
  }[];
}

/**
 * GET /api/tags
 */
export type TagListResponse = ({
  id: string;
  name: string;
  slug: string;
  count: number;
  group: string;
  aliases: string[];
  color?: string | null;
  description?: string | null;
  [key: string]: unknown;
})[];

/**
 * GET /api/rank/trending
 */
export interface RankTrendingResponse {
  hits: ({
    site: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    };
    trend: {
      visits: number;
      trendScore: number;
      lastVisitedAt: number | null;
    };
  })[];
  recomputedAt: number | null;
  [key: string]: unknown;
}

/**
 * GET /api/rank/new
 */
export interface RankNewResponse {
  hits: ({
    site: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    };
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/scenes
 */
export interface SceneListResponse {
  ok: true;
  degraded: "error" | null;
  total: number;
  scenes: ({
    id: string;
    title: string;
    description: string;
    intro: string;
    stepCount: number;
    resolvedStepCount: number;
    siteCount: number;
    stepLabels: string[];
    updatedAt: number | null;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/scenes/{id}
 */
export interface SceneDetailResponse {
  ok: true;
  degraded: "error" | null;
  scene: {
    id: string;
    title: string;
    description: string;
    intro: string;
    steps: ({
      label: string;
      queries: string[];
      sites: ({
        siteId: string;
        title: string;
        url: string;
        description: string | null;
        categoryId: string;
        reason: string;
        [key: string]: unknown;
      })[];
      [key: string]: unknown;
    })[];
    siteCount: number;
    updatedAt: number | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/scenes/generate
 */
export interface SceneGenerateResponse {
  ok: true;
  mode: "ai" | "local";
  degraded: "unconfigured" | "quota" | "error" | null;
  scene: {
    id: string;
    title: string;
    description: string;
    intro: string;
    steps: ({
      label: string;
      queries: string[];
      sites: ({
        siteId: string;
        title: string;
        url: string;
        description: string | null;
        categoryId: string;
        reason: string;
        [key: string]: unknown;
      })[];
      [key: string]: unknown;
    })[];
    siteCount: number;
    updatedAt: number | null;
    generated: true;
    [key: string]: unknown;
  };
  notice: string;
  [key: string]: unknown;
}

/**
 * POST /api/scenes/submissions
 */
export interface SceneSubmissionCreateResponse {
  ok: true;
  submission: {
    id: string;
    identity: string;
    title: string;
    description: string | null;
    steps: string[];
    sceneId: string | null;
    status: string;
    xpAwarded: number;
    createdAt: number;
    [key: string]: unknown;
  };
  xp: {
    awarded: number;
    total: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/scenes/submissions/mine
 */
export interface SceneSubmissionsMineResponse {
  ok: true;
  identity: string;
  items: ({
    id: string;
    identity: string;
    title: string;
    description: string | null;
    steps: string[];
    sceneId: string | null;
    status: string;
    xpAwarded: number;
    createdAt: number;
    [key: string]: unknown;
  })[];
  xpTotal: number;
  [key: string]: unknown;
}

/**
 * GET /api/hotlist
 */
export interface HotlistResponse {
  ok: true;
  generatedAt: number | null;
  sources: ({
    id: string;
    name: string;
    homeUrl: string;
    status: "ok" | "stale" | "empty";
    fetchedAt: number | null;
    items: ({
      rank: number;
      title: string;
      url: string;
      hotValue: number | null;
      hotLabel: string | null;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  })[];
  uncovered: {
    id: string;
    name: string;
    homeUrl: string;
    reason: string;
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
}

/**
 * GET /api/brief/today
 */
export interface BriefTodayResponse {
  ok: true;
  date: string;
  isToday: boolean;
  generatedAt: number;
  opening: string;
  openingMode: "ai" | "template";
  hotPicks: ({
    rank: number;
    title: string;
    url: string;
    hotValue: number | null;
    hotLabel: string | null;
    source: string;
    sourceName: string;
    fetchedAt: number;
    [key: string]: unknown;
  })[];
  newSitesScope: "today" | "recent";
  newSites: ({
    id: string;
    title: string;
    url: string;
    description: string | null;
    createdAt: number;
    addedOn: string;
    [key: string]: unknown;
  })[];
  watch: {
    due: ({
      key: string;
      title: string;
      platformTitle: string;
      playUrl: string;
      episode: number;
      priority: "high" | "normal";
      [key: string]: unknown;
    })[];
    check: ({
      key: string;
      title: string;
      platformTitle: string;
      playUrl: string;
      episode: number;
      priority: "high" | "normal";
      [key: string]: unknown;
    })[];
    premieringToday: ({
      key: string;
      title: string;
      platformTitle: string;
      playUrl: string;
      episode: number;
      priority: "high" | "normal";
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

/**
 * GET /api/brief/history
 */
export interface BriefHistoryResponse {
  ok: true;
  days: ({
    date: string;
    generatedAt: number;
    opening: string;
    openingMode: "ai" | "template";
    newSites: ({
      id: string;
      title: string;
      url: string;
      description: string | null;
      createdAt: number;
      addedOn: string;
      [key: string]: unknown;
    })[];
    newSitesScope: "today" | "recent";
    hotPicks: ({
      rank: number;
      title: string;
      url: string;
      hotValue: number | null;
      hotLabel: string | null;
      source: string;
      sourceName: string;
      fetchedAt: number;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  })[];
  hasMore: boolean;
  [key: string]: unknown;
}

/**
 * GET /api/drama/calendar
 */
export interface DramaCalendarResponse {
  ok: true;
  status: "ok" | "stale" | "empty";
  fetchedAt: number | null;
  sourceDateModified: string | null;
  sourceName: string;
  sourceUrl: string;
  lastError: string | null;
  days: ({
    date: string;
    label: string;
    items: ({
      title: string;
      premiereDate: string;
      reservations: number | null;
      rawLabel: string;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  })[];
  monthPending: ({
    month: number;
    label: string;
    overdue: boolean;
    status: "upcoming" | "delayed";
    items: ({
      title: string;
      reservations: number | null;
      rawLabel: string;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  })[];
  expired: ({
    title: string;
    premiereDate: string;
    reservations: number | null;
    rawLabel: string;
    [key: string]: unknown;
  })[];
  recentlyDropped: ({
    title: string;
    lastLabel: string | null;
    lastDate: string | null;
    at: number;
    [key: string]: unknown;
  })[];
  scheduleConflicts: {
    title: string;
    resolution: string;
    [key: string]: unknown;
  }[];
  delayed: ({
    title: string;
    expectedMonth: string;
    lastLabel: string | null;
    [key: string]: unknown;
  })[];
  recentChanges: ({
    title: string;
    from: string | null;
    to: string | null;
    at: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/drama/rankings
 */
export interface DramaRankingsResponse {
  ok: true;
  status: "ok" | "stale" | "empty";
  fetchedAt: number | null;
  lists: ({
    kind: "rebo" | "reso" | "shoucang";
    label: string;
    sourceUrl: string;
    sourceName: string;
    fetchedAt: number | null;
    sourceDateModified: string | null;
    status: "ok" | "stale" | "empty";
    lastError: string | null;
    droppedTitles: number;
    entries: ({
      rank: number;
      title: string;
      key: string;
      detailUrl: string;
      metric: number | null;
      metricLabel: string | null;
      rating: number | null;
      favorites: number | null;
      shares: number | null;
      likes: number | null;
      totalEpisodes: number | null;
      genre: string | null;
      actors: string[];
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/plugins
 */
export interface PluginListResponse {
  items: ({
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    ownerKey?: string | null;
    license: string | null;
    homepage: string | null;
    version: string;
    status: string;
    reviewNote: string | null;
    reviewedAt: number | null;
    source: string;
    installCount: number;
    starCount: number;
    reportCount: number;
    featured: boolean;
    featuredRank: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    publishedAt: number | null;
    summary: {
      kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
      siteCount: number;
      categoryCount: number;
      uniqueTagCount: number;
      hosts: string[];
      boardCount: number;
      widgetCount: number;
      widgetTypes: string[];
      themeTokenCount: number;
      engineCount: number;
      enginePrefixes: string[];
      bundleItemCount: number;
      bundleKinds: string[];
      [key: string]: unknown;
    };
    manifest?: unknown;
    aiAudit?: {
      score: number;
      level: string;
      auditedAt: number;
    } | null;
    [key: string]: unknown;
  })[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * GET /api/plugins/installed
 */
export interface InstalledPluginsResponse {
  items: ({
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    version: string;
    installedVersion: string;
    installedAt: number;
    source: string;
    disabled: boolean;
    disabledAt: number | null;
    [key: string]: unknown;
  })[];
  total: number;
}

/**
 * GET /api/plugins/{slug}/trend
 */
export interface PluginInstallTrendResponse {
  ok: true;
  pluginId: string;
  slug: string;
  days: number;
  total: number;
  series: {
    date: string;
    installs: number;
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
}

/**
 * GET /api/plugins/taps
 */
export interface PluginTapsResponse {
  ok: true;
  items: {
    id: string;
    name: string;
    url: string;
    description?: string;
    enabled: boolean;
    pluginCount: number;
    lastSyncedAt?: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  }[];
  featuredTaps: {
    id: string;
    name: string;
    description: string;
    url: string;
    isFeatured: true;
    author: string;
  }[];
}

/**
 * GET /api/plugins/taps/public
 */
export interface PublicPluginTapsResponse {
  ok: true;
  items: ({
    id: string;
    name: string;
    description?: string;
    pluginCount: number;
    lastSyncedAt: number | null;
  })[];
  featuredTaps: {
    id: string;
    name: string;
    description: string;
    url: string;
    isFeatured: true;
    author: string;
  }[];
}

/**
 * GET /api/sites/{id}
 * POST /api/sites
 * PATCH /api/sites/{id}
 * POST /api/trash/{id}/restore
 */
export interface SitePayload {
  id: string;
  url: string;
  title: string;
  categoryId: string;
  tags: string[];
  status: "active" | "pending" | "broken" | "archived";
  enabled: boolean;
  sort: number;
  weight: number;
  health: {
    ok: boolean;
    httpStatus?: number | null;
    latencyMs?: number | null;
    redirectTo?: string | null;
    error?: string | null;
    lastCheckedAt?: number | null;
  };
  createdAt: number;
  updatedAt: number;
  titleEn?: string | null;
  description?: string | null;
  descriptionEn?: string | null;
  iconKey?: string | null;
  screenshotKey?: string | null;
  subCategoryId?: string | null;
  featured?: boolean;
  source?: string | null;
  visitCount?: number;
  lastVisitedAt?: number | null;
  trendScore?: number;
  deletedAt?: number | null;
  workspaces?: string[];
  facets?: Record<string, string[]>;
  [key: string]: unknown;
}

/**
 * GET /api/search-history
 */
export interface SearchHistoryPageResponse {
  items: {
    id: number;
    query: string;
    resultCount: number;
    createdAt: number;
    [key: string]: unknown;
  }[];
  hasMore: boolean;
  nextOffset: number;
}

/**
 * GET /api/me
 */
export interface MeOverviewResponse {
  ok: true;
  identity: string;
  user: {
    id: string;
    username: string;
    email: string | null;
    avatar: string | null;
    source: string;
  } | null;
  counts: {
    favorites: number;
    folders: number;
    searches: number;
    activePluginInstalls: number;
    pluginStars: number;
    authoredPlugins: number;
    recentEvents: number;
  };
  profile: {
    exists: boolean;
    updatedAt: number | null;
  };
  vault: {
    exists: boolean;
    version: number | null;
    updatedAt: number | null;
  };
  llmConfig: {
    exists: boolean;
  };
  aliases: string[];
  settings: {
    identity: string;
    personalizationEnabled: boolean;
    favoriteSignalCutoff: number;
    updatedAt: number;
    defaultSearchEngine: "internal" | "google" | "baidu" | "bing" | "sogou" | "duckduckgo" | "github" | "perplexity";
    openLinksInNewTab: boolean;
    cardDensity: "comfortable" | "compact" | "minimal";
    speculativeZeroRttEnabled: boolean;
    daypartSceneEnabled: boolean;
    spotlightShortcut: "mod+k" | "slash" | "both";
    searchHistoryEnabled: boolean;
    telemetryEnabled: boolean;
    numberDialEnabled: boolean;
    historyRetentionDays: 30 | 90 | 180 | 365;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/me/safety
 */
export interface MeSafetyResponse {
  ok: true;
  checkedAt: number;
  overall: "ok" | "warning" | "critical" | "unknown";
  lastExport: {
    at: number | null;
    format: "json" | "netscape" | null;
    counts: {
      favorites: number;
      folders: number;
      searches: number;
    } | null;
    truncated: boolean | null;
    sizeBytes: number | null;
  } | null;
  lastImport: {
    at: number | null;
    imported: {
      folders: number;
      favorites: number;
      searches: number;
    };
    skipped: number;
  } | null;
  sync: {
    favorites: {
      lastSuccessAt: number | null;
      lastFailureAt: number | null;
      lastErrorCode: "timeout" | "network" | "server_5xx" | "validation_4xx" | "unknown" | null;
    };
    watchlist: {
      lastSuccessAt: number | null;
      lastFailureAt: number | null;
      lastErrorCode: "timeout" | "network" | "server_5xx" | "validation_4xx" | "unknown" | null;
    };
    exams: {
      lastSuccessAt: number | null;
      lastFailureAt: number | null;
      lastErrorCode: "timeout" | "network" | "server_5xx" | "validation_4xx" | "unknown" | null;
    };
    vault: {
      exists: boolean;
      version: number | null;
      updatedAt: number | null;
    };
    crdt: {
      exists: boolean;
      updatedAt: number | null;
    };
    unreadSyncFailures: number;
  };
  localCounts: {
    favorites: number;
    folders: number;
    searches: number;
    recentEvents: number;
  };
  serverBackup: {
    status: "unknown";
    reason: "not-instrumented";
  };
  checks: ({
    id: string;
    label: string;
    status: "ok" | "warning" | "critical" | "unknown";
    detail: string;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/me/drama-check-states
 */
export interface DramaCheckStatesResponse {
  ok: true;
  states: ({
    dramaKey: string;
    latestEpisode: number | null;
    lastCheckedAt: number;
    lastError: string | null;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/favorites
 */
export interface FavoritesListResponse {
  items: ({
    id: string;
    siteId: string;
    folderId: string | null;
    note: string | null;
    tags?: string[] | null;
    createdAt: number;
    updatedAt?: number;
    deletedAt?: number | null;
    site?: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
    [key: string]: unknown;
  })[];
  folders: {
    id: string;
    name: string;
    sort: number;
    createdAt: number;
    existed?: boolean;
    [key: string]: unknown;
  }[];
  total?: number;
  hasMore?: boolean;
  identity?: string;
  [key: string]: unknown;
}

/**
 * GET /api/ask/status
 */
export interface AskStatusResponse {
  favoritesCount: number;
  canAsk: boolean;
  llmReady: boolean;
  samples: string[];
  [key: string]: unknown;
}

/**
 * GET /api/compare
 */
export interface CompareResponse {
  ok: true;
  mode?: "favorites" | "public";
  items: ({
    siteId: string;
    title: string;
    url: string;
    pricing: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    platform: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    form: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    maintenance: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    note: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    migration: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    price?: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    rank?: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    favorites?: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    tags?: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    summary?: {
      value: string | string[] | null;
      source: string;
      verified: boolean;
      verifiedAt: number | null;
      lastCheckedAt?: number | null;
      stale?: boolean;
      sourceUrl?: string | null;
      amountMinor?: number;
      currency?: string;
      period?: string;
      freeTierLimit?: string | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/compare/snapshots
 */
export interface ComparisonSnapshotCreateResponse {
  ok: true;
  snapshot: {
    id: string;
    siteIds: string[];
    items: ({
      siteId: string;
      title: string;
      url: string;
      pricing: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      platform: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      form: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      maintenance: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      note: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      migration: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      price?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      rank?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      favorites?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      tags?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      summary?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    })[];
    createdAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/compare/snapshots/{id}/publish
 */
export interface ComparisonSharePublishResponse {
  ok: true;
  share: {
    slug: string;
    fields: string[];
    status: string;
    createdAt: number;
    updatedAt: number;
    url: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * PATCH /api/compare/shares/{slug}
 */
export interface ComparisonShareUpdateResponse {
  ok: true;
  share: {
    slug: string;
    fields: string[];
    status: string;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/compare/shares/{slug}
 * DELETE /api/admin/sites/{id}/screenshot
 * DELETE /api/favorites/folders/{id}
 * PATCH /api/tags/{id}
 * DELETE /api/tags/{id}/aliases/{alias}
 * DELETE /api/admin/client-errors
 * DELETE /api/me/tokens/{id}
 * DELETE /api/me/sessions/{id}
 * DELETE /api/search-history/{id}
 * DELETE /api/search-history
 * POST /api/events
 */
export interface OkResponse {
  ok: true;
  [key: string]: unknown;
}

/**
 * POST /api/admin/sites/{id}/screenshot
 */
export interface ScreenshotUploadResponse {
  ok: true;
  screenshotKey: string;
  bytes: number;
  width: number;
  height: number;
  [key: string]: unknown;
}

/**
 * POST /api/admin/sites/{id}/screenshot/failure
 */
export interface ScreenshotFailureResponse {
  ok: true;
  failures: number;
  attempts: number;
  [key: string]: unknown;
}

/**
 * GET /api/admin/screenshots/due
 */
export interface ScreenshotDueResponse {
  items: {
    id: string;
    url: string;
    title: string;
    attempts: number;
    failures: number;
    refresh: boolean;
    [key: string]: unknown;
  }[];
  stats: {
    activeSites: number;
    withScreenshot: number;
    captureOk: number;
    captureFailed: number;
    dueNow: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/admin/screenshots/stats
 */
export interface ScreenshotStatsResponse {
  activeSites: number;
  withScreenshot: number;
  captureOk: number;
  captureFailed: number;
  dueNow: number;
  [key: string]: unknown;
}

/**
 * POST /api/sites/{id}/price
 */
export interface SitePriceUpsertResponse {
  ok: true;
  price: {
    id: string;
    siteId: string;
    amountMinor: number;
    currency: string;
    period: string;
    freeTierLimit: string | null;
    sourceType: "manual" | "official_scrape";
    sourceUrl: string | null;
    verifiedAt: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/sites/{id}/price
 */
export interface SitePriceDeleteResponse {
  ok: true;
  deleted: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/sites/{id}/price/scrape
 */
export interface PriceScrapeResponse {
  ok: true;
  siteId: string;
  sourceUrl: string | null;
  robots_disallowed: boolean;
  candidates: ({
    text: string;
    amount: number | null;
    amountMinor: number | null;
    currency: string | null;
    period: string | null;
    confirmToken: string | null;
    [key: string]: unknown;
  })[];
  message: string;
  [key: string]: unknown;
}

/**
 * POST /api/sites/{id}/verify
 */
export interface SiteVerifyResponse {
  ok: true;
  siteId: string;
  status: "pending" | "robots_disallowed";
  robots_disallowed: boolean;
  message: string;
  lastCheckedAt: number | null;
  [key: string]: unknown;
}

/**
 * GET /api/compare/snapshots
 */
export interface ComparisonSnapshotListResponse {
  ok: true;
  snapshots: ({
    id: string;
    siteIds: string[];
    items: ({
      siteId: string;
      title: string;
      url: string;
      pricing: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      platform: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      form: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      maintenance: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      note: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      migration: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      price?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      rank?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      favorites?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      tags?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      summary?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        lastCheckedAt?: number | null;
        stale?: boolean;
        sourceUrl?: string | null;
        amountMinor?: number;
        currency?: string;
        period?: string;
        freeTierLimit?: string | null;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    })[];
    createdAt: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/compare/snapshots/{id}/diff
 */
export interface ComparisonSnapshotDiffResponse {
  ok: true;
  diff: {
    base: {
      id: string;
      createdAt: number;
    };
    against: {
      id: string;
      createdAt: number;
    };
    changes: ({
      siteId: string;
      title: string;
      dimension: "pricing" | "price" | "platform" | "form" | "maintenance" | "note" | "migration";
      kind: "value_changed" | "became_verified" | "verification_added";
      oldValue: string | null;
      newValue: string | null;
      oldVerified: boolean;
      newVerified: boolean;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/compare/shares/{slug}
 */
export interface ComparisonShareReadResponse {
  ok: true;
  share: {
    slug: string;
    fields: string[];
    createdAt: number;
    [key: string]: unknown;
  };
  snapshot: {
    id: string;
    siteIds: string[];
    items: ({
      siteId: string;
      title: string;
      url: string;
      pricing?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      platform?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      form?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      maintenance?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      price?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      rank?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      favorites?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      tags?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      summary?: {
        value: string | string[] | null;
        source: string;
        verified: boolean;
        verifiedAt: number | null;
        stale?: boolean;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    })[];
    createdAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/sites/{id}/verify
 */
export interface SiteVerifyStatusResponse {
  ok: true;
  siteId: string;
  status: "idle" | "pending" | "done" | "robots_disallowed";
  outcome: {
    kind: "ok" | "blocked" | "parked" | "dead" | "unverified" | "server-error";
    status?: number;
    latencyMs: number;
    redirectTo?: string | null;
    reason: string;
    robotsDisallowed?: boolean;
    fromCache?: boolean;
    checkedAt?: number;
    [key: string]: unknown;
  } | null;
  robots_disallowed: boolean;
  finishedAt: number | null;
  lastCheckedAt: number | null;
  previousLastCheckedAt: number | null;
  [key: string]: unknown;
}

/**
 * GET /api/collections
 */
export type CollectionListResponse = ({
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  kind: "topic" | "geo" | "roadmap";
  icon?: string | null;
  sort: number;
  enabled: boolean;
  siteCount?: number;
  createdAt: number;
  updatedAt: number;
  [key: string]: unknown;
})[];

/**
 * GET /api/collections/{slug}
 */
export interface CollectionDetailResponse {
  collection: {
    id: string;
    slug: string;
    title: string;
    description?: string | null;
    kind: "topic" | "geo" | "roadmap";
    icon?: string | null;
    sort: number;
    enabled: boolean;
    siteCount?: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  sites: ({
    id: string;
    url: string;
    title: string;
    categoryId: string;
    tags: string[];
    status: "active" | "pending" | "broken" | "archived";
    enabled: boolean;
    sort: number;
    weight: number;
    health: {
      ok: boolean;
      httpStatus?: number | null;
      latencyMs?: number | null;
      redirectTo?: string | null;
      error?: string | null;
      lastCheckedAt?: number | null;
    };
    createdAt: number;
    updatedAt: number;
    titleEn?: string | null;
    description?: string | null;
    descriptionEn?: string | null;
    iconKey?: string | null;
    screenshotKey?: string | null;
    subCategoryId?: string | null;
    featured?: boolean;
    source?: string | null;
    visitCount?: number;
    lastVisitedAt?: number | null;
    trendScore?: number;
    deletedAt?: number | null;
    workspaces?: string[];
    facets?: Record<string, string[]>;
    collectionNote?: string | null;
    collectionSort?: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/me/notifications
 * GET /api/admin/notifications
 */
export interface NotificationListResponse {
  items: ({
    id: string;
    identity: string;
    kind: string;
    title: string;
    body: string | null;
    readAt: number | null;
    createdAt: number;
    [key: string]: unknown;
  })[];
  hasMore: boolean;
  unread: number;
  nextOffset: number;
  [key: string]: unknown;
}

/**
 * GET /api/me/notifications/unread-count
 */
export interface NotificationUnreadCountResponse {
  ok: true;
  unread: number;
  [key: string]: unknown;
}

/**
 * GET /api/admin/ai/prices
 */
export interface AdminAiPricesResponse {
  prices: {
    model: string;
    promptPer1kRmb: number;
    completionPer1kRmb: number;
    updatedAt: number;
    [key: string]: unknown;
  }[];
  legacyUnitPriceRmb: number | null;
  [key: string]: unknown;
}

/**
 * GET /api/admin/notifications/deliveries
 */
export interface NotificationDeliveryListResponse {
  items: ({
    id: string;
    identity: string;
    channel: string;
    kind: string;
    status: "pending" | "delivered" | "deferred" | "failed";
    attempts: number;
    nextAttemptAt: number | null;
    lastError: string | null;
    createdAt: number;
    deliveredAt: number | null;
    [key: string]: unknown;
  })[];
  hasMore: boolean;
  nextOffset: number;
  [key: string]: unknown;
}

/**
 * GET /api/categories/{id}/impact
 */
export interface CategoryImpactResponse {
  category: {
    id: string;
    title: string;
    slug: string | null;
    enabled: boolean;
    parentId: string | null;
    anchor: string;
    [key: string]: unknown;
  };
  childCategories: number;
  descendantCategories: number;
  directSites: number;
  subtreeSites: number;
  [key: string]: unknown;
}

/**
 * GET /api/categories/{id}
 * GET /api/categories/by-slug/{slug}
 * POST /api/categories
 * PATCH /api/categories/{id}
 * POST /api/categories/{id}/move
 */
export interface CategoryPayload {
  id: string;
  anchor: string;
  parentId: string | null;
  title: string;
  enabled: boolean;
  sort: number;
  createdAt: number;
  updatedAt: number;
  titleEn?: string | null;
  slug?: string | null;
  description?: string | null;
  icon?: string | null;
  source?: string | null;
  altLabels?: string[];
  relatedCategories?: string[];
  [key: string]: unknown;
}

/**
 * GET /api/tags/resolve
 */
export interface ResolveTagResponse {
  ok: true;
  tag: {
    id: string;
    name: string;
    slug: string;
    count: number;
    group: string;
    aliases: string[];
    color?: string | null;
    description?: string | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/facets
 */
export interface FacetsResponse {
  ok: true;
  definitions: {
    key: string;
    label: string;
    labelEn?: string;
    description?: string;
    multiselect?: boolean;
    options: {
      value: string;
      label: string;
      labelEn?: string;
      [key: string]: unknown;
    }[];
    [key: string]: unknown;
  }[];
  facets: {
    key: string;
    label: string;
    labelEn?: string;
    description?: string;
    options: {
      value: string;
      label: string;
      labelEn?: string;
      count: number;
      [key: string]: unknown;
    }[];
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
}

/**
 * GET /api/sites/{id}/facets
 * PUT /api/sites/{id}/facets
 */
export interface SiteFacetsResponse {
  ok: true;
  siteId: string;
  facets: Record<string, string[]>;
  [key: string]: unknown;
}

/**
 * GET /api/sites/{id}/decision
 */
export interface SiteDecisionResponse {
  pricing: {
    value: string;
    label: string;
    [key: string]: unknown;
  } | null;
  categoryRank: {
    rank: number;
    total: number;
    percentile: number | null;
    [key: string]: unknown;
  } | null;
  favoritesCount: number;
  health: {
    ok: boolean | null;
    httpStatus: number | null;
    latencyMs: number | null;
    lastCheckedAt: number | null;
    checks: number;
    okRate: number | null;
    trend: "stable" | "flaky" | "down" | null;
    [key: string]: unknown;
  };
  screenshotKey: string | null;
  visitCount: number;
  [key: string]: unknown;
}

/**
 * POST /api/sites/decision-batch
 */
export interface SiteDecisionBatchResponse {
  signals: Record<string, {
    pricing: {
      value: string;
      label: string;
      [key: string]: unknown;
    } | null;
    categoryRank: {
      rank: number;
      total: number;
      percentile: number | null;
      [key: string]: unknown;
    } | null;
    health: {
      ok: boolean | null;
      lastCheckedAt: number | null;
      checks: number;
      okRate: number | null;
      trend: "stable" | "flaky" | "down" | null;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

/**
 * GET /api/tags/{id}/related
 */
export interface RelatedTagsResponse {
  ok: true;
  tagId: string;
  tagSlug: string;
  related: ({
    id: string;
    name: string;
    slug: string;
    group: string;
    color: string | null;
    sharedSites: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/plugins/{slug}
 */
export interface PluginDetailResponse {
  plugin: {
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    version: string;
    status: string;
    source: string;
    installCount: number;
    starCount: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    installed: boolean;
    starred: boolean;
    installedVersion: string | null;
    installedAt: number | null;
    hasUpgrade: boolean;
    upgradeDiff: unknown;
    reviewStats: unknown;
    myReview: unknown;
    isOwner: boolean;
    [key: string]: unknown;
  };
  summary: unknown;
  [key: string]: unknown;
}

/**
 * GET /api/videos
 */
export interface VideoListResponse {
  source: "db" | "kv";
  total: number;
  limit: number;
  offset: number;
  returned: number;
  items: ({
    id: string;
    categoryId: string;
    title: string;
    href: string;
    description: string | null;
    icon: string | null;
    enabled: boolean;
    sort: number;
    platform: string | null;
    externalId: string | null;
    author: string | null;
    durationSec: number | null;
    publishedAt: string | null;
    qualityScore: number | null;
    freshnessScore: number | null;
    healthStatus: string | null;
    sourceType: string | null;
    pinned: boolean;
    updatedAt: number;
    videoConfig?: Record<string, unknown> | null;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/videos/{id}
 */
export interface VideoDetailResponse {
  source: "db" | "kv";
  item: {
    id: string;
    categoryId: string;
    title: string;
    href: string;
    description: string | null;
    icon: string | null;
    enabled: boolean;
    sort: number;
    platform: string | null;
    externalId: string | null;
    author: string | null;
    durationSec: number | null;
    publishedAt: string | null;
    qualityScore: number | null;
    freshnessScore: number | null;
    healthStatus: string | null;
    sourceType: string | null;
    pinned: boolean;
    updatedAt: number;
    videoConfig?: Record<string, unknown> | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/install
 */
export interface PluginInstallResponse {
  ok: true;
  plugin: {
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    version: string;
    status: string;
    source: string;
    installCount: number;
    starCount: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  install: {
    pluginId: string;
    version: string;
    installedAt: number;
    removedAt: number | null;
    [key: string]: unknown;
  };
  alreadyInstalled: boolean;
  applied: {
    sitesAdded: number;
    sitesSkipped: number;
    categoriesCreated: number;
    createdSiteIds: string[];
    enginesAdded?: number;
    categoryGaps?: string[];
    categoryParentMismatches?: string[];
    bundleItems?: ({
      slug: string;
      kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
      name: string;
      alreadyInstalled: boolean;
      sitesAdded: number;
      sitesSkipped: number;
      enginesAdded: number;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/uninstall
 * DELETE /api/plugins/{slug}/install
 */
export interface PluginUninstallResponse {
  ok: true;
  plugin: {
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    version: string;
    status: string;
    source: string;
    installCount: number;
    starCount: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  removed: boolean;
  removedSites: number;
  removedCategories: number;
  sitesRemoved: number;
  categoriesRemoved: number;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/star
 * DELETE /api/plugins/{slug}/star
 */
export interface PluginStarResponse {
  ok: true;
  starred: boolean;
  starCount: number;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/disable
 * POST /api/plugins/{slug}/enable
 */
export interface PluginDisableResponse {
  ok: true;
  slug: string;
  version: string;
  disabled: boolean;
  disabledAt: number | null;
  changed: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/rollback
 */
export interface PluginRollbackResponse {
  ok: true;
  plugin: {
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    version: string;
    status: string;
    source: string;
    installCount: number;
    starCount: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  install: {
    pluginId: string;
    version: string;
    installedAt: number;
    removedAt: number | null;
    [key: string]: unknown;
  };
  alreadyInstalled: boolean;
  applied: {
    sitesAdded: number;
    sitesSkipped: number;
    categoriesCreated: number;
    createdSiteIds: string[];
    enginesAdded?: number;
    categoryGaps?: string[];
    categoryParentMismatches?: string[];
    bundleItems?: ({
      slug: string;
      kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
      name: string;
      alreadyInstalled: boolean;
      sitesAdded: number;
      sitesSkipped: number;
      enginesAdded: number;
      [key: string]: unknown;
    })[];
    [key: string]: unknown;
  };
  rolledBackFrom: string;
  rolledBackTo: string;
  sitesRemoved: number;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/author/profile
 */
export interface PluginAuthorProfileResponse {
  ok: true;
  profile: {
    ownerKey: string;
    displayName: string | null;
    bio: string | null;
    avatar: string | null;
    links: {
      homepage?: string;
      github?: string;
      x?: string;
      [key: string]: unknown;
    };
    donateUrl: string | null;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/plugins/{slug}/reviews/{id}
 */
export interface PluginReviewDeleteResponse {
  ok: true;
  deleted: true;
  review: {
    id: string;
    pluginId: string;
    identity: string;
    rating: number;
    title: string | null;
    content: string | null;
    installedVersion: string;
    status: string;
    reportCount: number;
    moderationNote: string | null;
    moderatedAt: number | null;
    moderatedBy: string | null;
    authorReply?: string | null;
    authorRepliedAt?: number | null;
    helpfulCount: number;
    helpfulByMe?: boolean;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/reviews/{id}/helpful
 */
export interface PluginReviewHelpfulResponse {
  ok: true;
  helpful: boolean;
  helpfulCount: number;
  review: {
    id: string;
    pluginId: string;
    identity: string;
    rating: number;
    title: string | null;
    content: string | null;
    installedVersion: string;
    status: string;
    reportCount: number;
    moderationNote: string | null;
    moderatedAt: number | null;
    moderatedBy: string | null;
    authorReply?: string | null;
    authorRepliedAt?: number | null;
    helpfulCount: number;
    helpfulByMe?: boolean;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/favorites
 */
export interface FavoriteCreateResponse {
  favorite: {
    id: string;
    siteId: string;
    folderId: string | null;
    note: string | null;
    tags?: string[] | null;
    createdAt: number;
    updatedAt?: number;
    deletedAt?: number | null;
    site?: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
    [key: string]: unknown;
  };
  existed: boolean;
  [key: string]: unknown;
}

/**
 * PATCH /api/favorites/{siteId}
 */
export interface FavoriteUpdateResponse {
  ok: true;
  favorite: {
    id: string;
    siteId: string;
    folderId: string | null;
    note: string | null;
    tags?: string[] | null;
    createdAt: number;
    updatedAt?: number;
    deletedAt?: number | null;
    site?: {
      id: string;
      url: string;
      title: string;
      categoryId: string;
      tags: string[];
      status: "active" | "pending" | "broken" | "archived";
      enabled: boolean;
      sort: number;
      weight: number;
      health: {
        ok: boolean;
        httpStatus?: number | null;
        latencyMs?: number | null;
        redirectTo?: string | null;
        error?: string | null;
        lastCheckedAt?: number | null;
      };
      createdAt: number;
      updatedAt: number;
      titleEn?: string | null;
      description?: string | null;
      descriptionEn?: string | null;
      iconKey?: string | null;
      screenshotKey?: string | null;
      subCategoryId?: string | null;
      featured?: boolean;
      source?: string | null;
      visitCount?: number;
      lastVisitedAt?: number | null;
      trendScore?: number;
      deletedAt?: number | null;
      workspaces?: string[];
      facets?: Record<string, string[]>;
      [key: string]: unknown;
    } | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/favorites/{siteId}
 */
export interface FavoriteSiteRemovalResponse {
  ok: true;
  removed: boolean;
  [key: string]: unknown;
}

/**
 * DELETE /api/favorites
 */
export interface FavoriteRemovalResponse {
  ok: true;
  removed: number;
  [key: string]: unknown;
}

/**
 * POST /api/favorites/folders
 */
export interface FavoriteFolderPayload {
  id: string;
  name: string;
  sort: number;
  createdAt: number;
  existed?: boolean;
  [key: string]: unknown;
}

/**
 * PATCH /api/favorites/folders/{id}
 */
export interface FavoriteFolderUpdateResponse {
  ok: true;
  folder: {
    id: string;
    name: string;
    sort: number;
    createdAt: number;
    existed?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/collections
 * PATCH /api/collections/{id}
 */
export interface CollectionPayload {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  kind: "topic" | "geo" | "roadmap";
  icon?: string | null;
  sort: number;
  enabled: boolean;
  siteCount?: number;
  createdAt: number;
  updatedAt: number;
  [key: string]: unknown;
}

/**
 * DELETE /api/collections/{id}
 */
export interface CollectionDeleteResponse {
  ok: true;
  id: string;
  [key: string]: unknown;
}

/**
 * POST /api/collections/{id}/items
 * PATCH /api/collections/{id}/items/{siteId}
 * DELETE /api/collections/{id}/items/{siteId}
 */
export interface CollectionItemMutationResponse {
  ok: true;
  collectionId: string;
  siteId: string;
  [key: string]: unknown;
}

/**
 * POST /api/sites/bulk
 */
export interface SiteBulkResponse {
  dryRun: boolean;
  op: "delete" | "setCategory" | "setStatus";
  total?: number;
  wouldApply?: number;
  applied?: number;
  skipped?: number;
  plan: ({
    id: string;
    action: "apply" | "skip";
    reason?: string;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/sites/batch
 */
export interface SiteBatchResponse {
  ok: true;
  created: number;
  duplicates: number;
  categoryDegraded: number;
  sites: ({
    id: string;
    url: string;
    title: string;
    categoryId: string;
    tags: string[];
    status: "active" | "pending" | "broken" | "archived";
    enabled: boolean;
    sort: number;
    weight: number;
    health: {
      ok: boolean;
      httpStatus?: number | null;
      latencyMs?: number | null;
      redirectTo?: string | null;
      error?: string | null;
      lastCheckedAt?: number | null;
    };
    createdAt: number;
    updatedAt: number;
    titleEn?: string | null;
    description?: string | null;
    descriptionEn?: string | null;
    iconKey?: string | null;
    screenshotKey?: string | null;
    subCategoryId?: string | null;
    featured?: boolean;
    source?: string | null;
    visitCount?: number;
    lastVisitedAt?: number | null;
    trendScore?: number;
    deletedAt?: number | null;
    workspaces?: string[];
    facets?: Record<string, string[]>;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/categories/merge
 */
export interface CategoryMergeResponse {
  ok: true;
  movedSites: number;
  removedCategories: number;
  [key: string]: unknown;
}

/**
 * DELETE /api/tags/{id}
 * POST /api/tags/merge
 * POST /api/tags/{id}/aliases
 */
export interface TagMutationResponse {
  ok: true;
  unbound?: number;
  moved?: number;
  alias?: string;
  [key: string]: unknown;
}

/**
 * PUT /api/sites/{id}/relations
 */
export interface RelationsUpdateResponse {
  ok: true;
  siteId: string;
  total: number;
  relations: ({
    id?: string;
    sourceSiteId?: string;
    targetSiteId?: string | null;
    targetTitle: string;
    targetUrl: string;
    relationType: "alternative" | "ecosystem" | "complementary" | "part_of" | "upstream" | "mirror" | "related";
    isFreeOrOpenSource?: boolean;
    note?: string;
    confidence?: number;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/taxonomy/audit
 */
export interface TaxonomyAuditResponse {
  ok: true;
  dryRun: boolean;
  proposalsCount: number;
  byKind: Record<string, number>;
  proposals: ({
    id: string;
    kind: "categorization_mismatch" | "tag_consolidation" | "zero_result_gap" | "facet_gap" | "category_gap" | "leaf_too_small" | "duplicate_title";
    targetId: string;
    targetTitle?: string;
    currentValue?: string;
    suggestedValue: string;
    confidence: number;
    reason: string;
    status: "pending" | "applied" | "dismissed";
    meta?: Record<string, unknown>;
    createdAt: number;
    appliedAt?: number | null;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/taxonomy/proposals/{id}/apply
 * POST /api/taxonomy/proposals/{id}/dismiss
 */
export interface TaxonomyProposalMutationResponse {
  ok: true;
  message?: string;
  proposal: {
    id: string;
    kind: "categorization_mismatch" | "tag_consolidation" | "zero_result_gap" | "facet_gap" | "category_gap" | "leaf_too_small" | "duplicate_title";
    targetId: string;
    targetTitle?: string;
    currentValue?: string;
    suggestedValue: string;
    confidence: number;
    reason: string;
    status: "pending" | "applied" | "dismissed";
    meta?: Record<string, unknown>;
    createdAt: number;
    appliedAt?: number | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/taxonomy/proposals/batch
 */
export interface TaxonomyBatchResponse {
  ok: true;
  action: "apply" | "dismiss";
  total: number;
  successCount: number;
  failedCount: number;
  errors: string[];
  [key: string]: unknown;
}

/**
 * POST /api/admin/crawl/moderation-gold-cases/{id}/claim
 */
export interface CrawlModerationGoldClaimResponse {
  ok: true;
  assignment: {
    id: string;
    slot: number;
    leaseExpiresAt: number;
  };
  case: {
    id: string;
    title: string | null;
    description: string | null;
    category: string | null;
    sanitizedExcerpt: string | null;
    status: string;
  } | null;
}

/**
 * POST /api/admin/crawl/moderation-evaluate
 */
export interface CrawlModerationEvaluateResponse {
  ok: true;
  evaluationId: string;
  model: string;
  sampleSize: number;
  exactMatchRate: number | null;
  coverage: number | null;
  riskDetection: {
    precision: number | null;
    recall: number | null;
    falseNegatives: number;
    falsePositives: number;
    support: number;
  } | null;
}

/**
 * POST /api/admin/crawl/moderation-run
 */
export interface CrawlModerationRunResponse {
  ok: true;
  jobId: string | null;
  queued: boolean;
}

/**
 * POST /api/jobs
 */
export interface JobEnqueuedResponse {
  id: string;
  kind: string;
}

/**
 * POST /api/jobs/{id}/cancel
 */
export interface JobCancelResponse {
  ok: true;
  id: string;
  status: "cancelled" | "cancelling";
  abortedLocally: boolean;
}

/**
 * POST /api/jobs/{id}/retry
 */
export interface JobRetryResponse {
  ok: true;
  job: {
    id: string;
    kind: string;
    status: string;
    attempts: number;
    error: string | null;
    createdAt: number;
    updatedAt: number;
    nextRunAt?: number | null;
    progressDone?: number;
    progressTotal?: number;
    [key: string]: unknown;
  };
}

/**
 * POST /api/jobs/prune
 */
export interface JobPruneResponse {
  ok: true;
  pruned: number;
  olderThanDays: number;
}

/**
 * GET /api/tokens
 */
export type ApiTokenListResponse = ({
  id: string;
  name: string;
  scopes: string[];
  ownerIdentity: string | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
  revokedAt: number | null;
  rotatedAt: number | null;
  tokenPrefix: string | null;
  [key: string]: unknown;
})[];

/**
 * POST /api/tokens
 * POST /api/tokens/{id}/rotate
 */
export interface ApiTokenIssueResponse {
  id: string;
  name: string;
  scopes: string[];
  ownerIdentity: string | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
  revokedAt: number | null;
  rotatedAt: number | null;
  tokenPrefix: string | null;
  token: string;
  note: string;
  [key: string]: unknown;
}

/**
 * PATCH /api/tokens/{id}
 * POST /api/tokens/{id}/revoke
 */
export interface ApiTokenPayload {
  id: string;
  name: string;
  scopes: string[];
  ownerIdentity: string | null;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
  revokedAt: number | null;
  rotatedAt: number | null;
  tokenPrefix: string | null;
  [key: string]: unknown;
}

/**
 * POST /api/submissions
 */
export interface SubmissionCreateResponse {
  ok: true;
  message: string;
  siteId: string;
}

/**
 * PATCH /api/submissions/{number}
 */
export interface SubmissionReviewResponse {
  ok: true;
  message: string;
  siteId: string;
  reasonSource?: "ai" | "template" | "quota";
  reasonQuota?: {
    scope: "identity" | "anonymous" | "system";
    metric: "calls" | "tokens";
    limit: number;
    used: number;
    blockedBy: "usage" | "reservation" | "both";
    retryAfterSeconds: number;
  };
}

/**
 * GET /api/submissions/feedback
 */
export interface SubmissionFeedbackResponse {
  ok: true;
  items: ({
    siteId: string;
    title: string;
    url: string;
    submittedAt: number;
    status: "pending" | "approved" | "rejected";
    reason: string;
    reviewedAt: number | null;
  })[];
}

/**
 * POST /api/sites/{id}/reports
 */
export interface SiteReportCreateResponse {
  ok: true;
  id: string;
}

/**
 * GET /api/admin/site-reports
 */
export interface SiteReportsListResponse {
  ok: true;
  items: ({
    id: string;
    siteId: string;
    siteTitle: string | null;
    siteUrl: string | null;
    kinds: ("wrong-description" | "dead-link" | "wrong-category" | "wrong-pricing" | "other")[];
    kindLabels: string[];
    detail: string;
    contact: string | null;
    source: "site-detail" | "search" | "peek";
    status: "open" | "in_progress" | "resolved" | "rejected";
    createdAt: number;
  })[];
  total: number;
  limit: number;
  offset: number;
}

/**
 * PATCH /api/admin/site-reports/{id}
 */
export interface SiteReportReviewResponse {
  ok: true;
  id: string;
  status: "open" | "in_progress" | "resolved" | "rejected";
}

/**
 * POST /api/admin/notifications/read-all
 * POST /api/me/notifications/read-all
 * POST /api/me/notifications/{id}/read
 */
export interface NotificationReadAllResponse {
  ok: true;
  marked: number;
}

/**
 * PATCH /api/plugins/{slug}/featured
 */
export interface PluginFeaturedResponse {
  ok: true;
  plugin: {
    id: string;
    slug: string;
    kind: "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle";
    name: string;
    description: string;
    icon: string | null;
    tags: string[];
    author: string | null;
    authorKind: string | null;
    version: string;
    status: string;
    source: string;
    installCount: number;
    starCount: number;
    ratingAvg: number;
    reviewCount: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/shortlinks
 */
export interface ShortlinkCreateResponse {
  ok: true;
  code: string;
  path: string;
  target: string;
}

/**
 * GET /api/admin/maintenance/status
 */
export interface MaintenanceStatusResponse {
  ok: boolean;
  dialect: "sqlite" | "pg";
  integrity: string;
  dbSizeBytes: number | null;
  pageCount?: number;
  pageSize?: number;
  freePages?: number;
  tableCounts: Record<string, number>;
  [key: string]: unknown;
}

/**
 * GET /api/admin/link-health
 */
export interface LinkHealthOverviewResponse {
  ok: boolean;
  summary: {
    totalSites: number;
    checkedSites: number;
    uncheckedSites: number;
    coveragePct: number;
    brokenCount: number;
    failingCount: number;
    failThreshold: number;
    lastPatrolAt: number | null;
    [key: string]: unknown;
  };
  items: ({
    siteId: string;
    title: string;
    url: string;
    categoryId: string;
    status: string;
    enabled: boolean;
    consecutiveFailures: number;
    lastCheckedAt: number | null;
    httpStatus: number | null;
    error: string | null;
    errorKind: string;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/admin/link-health/visibility
 */
export interface LinkHealthVisibilityResponse {
  ok: boolean;
  updated: number;
  results: {
    siteId: string;
    ok: boolean;
    enabled?: boolean;
    reason?: string;
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
}

/**
 * POST /api/admin/maintenance/checkpoint
 * POST /api/admin/maintenance/optimize
 * POST /api/admin/maintenance/vacuum
 */
export interface MaintenanceActionResult {
  ok: boolean;
  tookMs: number;
  message?: string;
  skipped?: boolean;
  logSize?: number;
  [key: string]: unknown;
}

/**
 * POST /api/admin/maintenance/backups/restore
 */
export interface BackupRestoreStageResponse {
  staged: true;
  restartRequired: true;
  sourceFile: string;
  safetyFile: string;
  sha256: string;
  sites?: number;
}

/**
 * GET /api/storage/list
 */
export interface StorageAssetListResponse {
  assets: ({
    references: string[];
    kind: string;
    createdAt: number;
    mime: string | null;
    sha256: string | null;
    width: number | null;
    height: number | null;
    path: string;
    name: string;
    bytes: number;
    updatedAt: number;
    [key: string]: unknown;
  })[];
  limit: number;
}

/**
 * PUT /api/storage
 */
export interface StorageWriteResponse {
  ok: true;
  note: string;
  version?: number;
  [key: string]: unknown;
}

/**
 * DELETE /api/storage
 */
export interface StorageDeleteResponse {
  ok: true;
  path: string;
}

/**
 * POST /api/site/asset
 */
export interface SiteAssetUploadResponse {
  success: true;
  url: string;
  name: string;
  bytes: number;
  mime: string;
  kind: string;
  sha256: string;
  width: number | null;
  height: number | null;
}

/**
 * POST /api/admin/audit/scan
 */
export interface SiteAuditScanResponse {
  ok: true;
  scanned: number;
  summary: {
    scannedAt: number;
    totalSites: number;
    activeCount: number;
    brokenCount: number;
    healthScore: number;
    issues: {
      siteId: string;
      url: string;
      title: string;
      [key: string]: unknown;
    }[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/admin/audit/apply
 */
export interface SiteAuditApplyResponse {
  ok: true;
  action: "wayback" | "replacement" | "dismiss";
  siteId: string;
  [key: string]: unknown;
}

/**
 * PATCH /api/me/settings
 */
export interface MeSettingsResponse {
  ok: true;
  settings: {
    identity: string;
    personalizationEnabled: boolean;
    favoriteSignalCutoff: number;
    updatedAt: number;
    defaultSearchEngine: "internal" | "google" | "baidu" | "bing" | "sogou" | "duckduckgo" | "github" | "perplexity";
    openLinksInNewTab: boolean;
    cardDensity: "comfortable" | "compact" | "minimal";
    speculativeZeroRttEnabled: boolean;
    daypartSceneEnabled: boolean;
    spotlightShortcut: "mod+k" | "slash" | "both";
    searchHistoryEnabled: boolean;
    telemetryEnabled: boolean;
    numberDialEnabled: boolean;
    historyRetentionDays: 30 | 90 | 180 | 365;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * PATCH /api/me/profile
 */
export interface MeProfileUpdateResponse {
  ok: true;
  user: {
    id: string;
    username: string;
    email: string | null;
    avatar: string | null;
    source: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/me/tokens
 */
export interface MeTokenCreateResponse {
  ok: true;
  token: string;
  record: {
    id: string;
    name: string;
    scopes: string[];
    ownerIdentity: string | null;
    expiresAt: number | null;
    lastUsedAt: number | null;
    createdAt: number;
    revokedAt: number | null;
    rotatedAt: number | null;
    tokenPrefix: string | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/me/sessions/check
 */
export interface MeSessionCheckResponse {
  ok: true;
  revoked: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/me/diagnostics
 */
export interface MeDiagnosticsResponse {
  ok: true;
  identity: string;
  repairedCount: number;
  checks: ({
    id: string;
    label: string;
    status: "ok" | "repaired" | "warning" | "critical" | "unknown";
    detail: string;
    [key: string]: unknown;
  })[];
  checkedAt: number;
  [key: string]: unknown;
}

/**
 * POST /api/me/prune
 */
export interface MePruneResponse {
  ok: true;
  identity: string;
  pruned: Record<string, number>;
  [key: string]: unknown;
}

/**
 * DELETE /api/me
 */
export interface MeDeleteResponse {
  ok: true;
  deleted: Record<string, number>;
  [key: string]: unknown;
}

/**
 * POST /api/me/merge
 */
export interface MeMergeResponse {
  ok: true;
  alreadyMerged: boolean;
  source: string;
  target: string;
  favoritesMoved: number;
  favoritesSkipped: number;
  examFollowsMoved: number;
  foldersMoved: number;
  searchesMoved: number;
  eventsMoved: number;
  pluginsMoved: number;
  starsMoved: number;
  reviewsMoved: number;
  llmConfigMoved: boolean;
  settingsMoved: boolean;
  workspacesMoved: boolean;
  vaultNeedsChoice: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/me/favorites/sync
 */
export interface MeFavoritesSyncResponse {
  ok: true;
  applied: number;
  version: number;
  items: unknown[];
  folders: unknown[];
  truncatedNotes: number;
  [key: string]: unknown;
}

/**
 * GET /api/me/favorites/trash
 */
export interface MeFavoriteTrashListResponse {
  ok: true;
  items: unknown[];
  total: number;
  [key: string]: unknown;
}

/**
 * POST /api/me/favorites/trash/{siteId}/restore
 */
export interface MeFavoriteTrashRestoreResponse {
  ok: true;
  favorite: unknown;
  folderLost: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/me/favorites/trash/restore-batch
 */
export interface MeFavoriteTrashRestoreBatchResponse {
  ok: true;
  restored: string[];
  failed: {
    siteId: string;
    error: string;
    [key: string]: unknown;
  }[];
  [key: string]: unknown;
}

/**
 * DELETE /api/me/favorites/trash/{siteId}
 */
export interface MeFavoriteTrashPurgeResponse {
  ok: true;
  purged: boolean;
  [key: string]: unknown;
}

/**
 * DELETE /api/me/favorites/trash
 */
export interface MeFavoriteTrashClearResponse {
  ok: true;
  purged: number;
  [key: string]: unknown;
}

/**
 * POST /api/me/watchlist/sync
 */
export interface MeWatchlistSyncResponse {
  ok: true;
  applied: number;
  version: number;
  entries: unknown[];
  [key: string]: unknown;
}

/**
 * POST /api/me/exams/sync
 */
export interface MeExamsSyncResponse {
  ok: true;
  applied: number;
  version: number;
  items: unknown[];
  [key: string]: unknown;
}

/**
 * GET /api/me/custom-sites
 */
export interface MeCustomSitesListResponse {
  ok: true;
  items: ({
    id: string;
    userId: string;
    title: string;
    url: string;
    note: string | null;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  })[];
  total: number;
  [key: string]: unknown;
}

/**
 * POST /api/me/custom-sites
 * PATCH /api/me/custom-sites/{id}
 */
export interface MeCustomSiteItemResponse {
  ok: true;
  item: {
    id: string;
    userId: string;
    title: string;
    url: string;
    note: string | null;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/me/custom-sites/{id}
 */
export interface MeCustomSiteDeleteResponse {
  ok: true;
  removed: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/me/custom-sites/reorder
 */
export interface MeCustomSitesReorderResponse {
  ok: true;
  items: ({
    id: string;
    userId: string;
    title: string;
    url: string;
    note: string | null;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * GET /api/me/wanted
 */
export interface MeWantedSearchesListResponse {
  ok: true;
  items: ({
    id: string;
    identity: string;
    query: string;
    correctedQuery: string | null;
    status: "open" | "notified";
    notifiedSiteId: string | null;
    notifiedAt: number | null;
    createdAt: number;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/me/wanted
 */
export interface MeWantedSearchItemResponse {
  ok: true;
  item: {
    id: string;
    identity: string;
    query: string;
    correctedQuery: string | null;
    status: "open" | "notified";
    notifiedSiteId: string | null;
    notifiedAt: number | null;
    createdAt: number;
    [key: string]: unknown;
  };
  duplicate?: true;
  [key: string]: unknown;
}

/**
 * DELETE /api/me/wanted/{id}
 */
export interface MeWantedSearchDeleteResponse {
  ok: true;
  removed: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/me/import
 */
export interface MeImportResponse {
  ok: true;
  identity: string;
  foldersImported: number;
  favoritesImported: number;
  favoritesSkipped: number;
  favoritesSkippedMissingSite: number;
  searchesImported: number;
  searchesSkippedDuplicate: number;
  searchesTruncated: number;
  settingsRestored: boolean;
  settingsError: string | null;
  backupHistoryTruncated: boolean;
  historyExportLimit: number;
  historyImportCap: number;
  nextHistoryOffset: number | null;
  starsImported: number;
  starsSkippedDuplicate: number;
  starsSkippedMissing: number;
  reviewsImported: number;
  reviewsSkippedMissing: number;
  reviewsSkippedNotInstalled: number;
  reviewsSkippedInvalid: number;
  favoritesExportLimit: number;
  [key: string]: unknown;
}

/**
 * POST /api/import/health-probe
 */
export interface ImportHealthProbeResponse {
  ok: boolean;
  received: number;
  probed: number;
  privateSkipped: number;
  results: ({
    id: string;
    url: string;
    state: "accessible" | "dead" | "suspect-bot" | "suspect-parked" | "suspect-soft404" | "suspect-thin" | "anomaly" | "unchecked";
    httpStatus: number | null;
    latencyMs: number | null;
    checkedAt: number | null;
    reason: string;
    [key: string]: unknown;
  })[];
  summary: {
    received: number;
    probed: number;
    privateSkipped: number;
    accessible: number;
    dead: number;
    suspect: number;
    bot: number;
    unchecked: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/profile
 */
export interface ProfileResetResponse {
  ok: true;
  profileCleared: boolean;
  eventsRemoved: number;
  [key: string]: unknown;
}

/**
 * DELETE /api/profile/signals/{kind}
 */
export interface ProfileSignalClearResponse {
  ok: true;
  kind: "click" | "search" | "favorite";
  removed: number;
  profileRebuilt: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/search-history
 */
export interface SearchHistoryRecordResponse {
  ok: true;
  recorded: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/search-history/batch-delete
 */
export interface SearchHistoryBatchDeleteResponse {
  ok: true;
  removed: number;
  [key: string]: unknown;
}

/**
 * POST /api/users/sync
 */
export interface OauthUserSyncResponse {
  id: string;
  username: string;
  email: string | null;
  avatar: string | null;
  source: string;
  [key: string]: unknown;
}

/**
 * POST /api/workspaces
 */
export interface WorkspaceCreateResponse {
  ok: true;
  workspace: {
    id: string;
    name: string;
    slug: string;
    description?: string;
    type: "personal" | "team";
    role: "owner" | "maintainer" | "member" | "viewer";
    icon?: string;
    memberCount: number;
    isDefault?: boolean;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * PATCH /api/workspaces/{id}
 */
export interface WorkspaceUpdateResponse {
  ok: true;
  workspace: {
    id: string;
    name: string;
    slug: string;
    description?: string;
    type: "personal" | "team";
    role: "owner" | "maintainer" | "member" | "viewer";
    icon?: string;
    memberCount: number;
    isDefault?: boolean;
    createdAt: number;
    updatedAt: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * DELETE /api/workspaces/{id}
 */
export interface WorkspaceDeleteResponse {
  ok: true;
  deletedId: string;
  [key: string]: unknown;
}

/**
 * POST /api/workspaces/{id}/members
 * DELETE /api/workspaces/{id}/members/{userId}
 */
export interface WorkspaceMembersResponse {
  ok: true;
  members: ({
    userId: string;
    username: string;
    role: "owner" | "maintainer" | "member" | "viewer";
    joinedAt: number;
    avatar?: string;
    email?: string;
    [key: string]: unknown;
  })[];
  [key: string]: unknown;
}

/**
 * POST /api/speculation/rules
 */
export interface SpeculationRulesResponse {
  ok: true;
  hasRules: boolean;
  rules: unknown | null;
  script: string;
  fallbackTags: unknown[];
  [key: string]: unknown;
}

/**
 * POST /api/account/register
 */
export interface AccountRegisterResponse {
  ok: true;
  user: {
    id: string;
    username: string;
    email: string;
    [key: string]: unknown;
  };
  message: string;
  [key: string]: unknown;
}

/**
 * POST /api/account/verify-email
 * POST /api/account/resend-verification
 * POST /api/account/forgot-password
 * POST /api/account/reset-password
 */
export interface OkMessageResponse {
  ok: true;
  message: string;
  [key: string]: unknown;
}

/**
 * POST /api/vault/import-sync
 */
export interface ImportVaultSyncResponse {
  ok: true;
  revision: number;
  updatedAt: number;
  envelopeVersion: number;
  [key: string]: unknown;
}

/**
 * GET /api/vault/import-sync
 */
export interface ImportVaultSyncGetResponse {
  ok: true;
  envelope: {
    version: 2;
    cipherTextBase64: string;
    ivHex: string;
    itemCount: number;
    updatedAt: number;
    dekAlg: "AES-256-GCM";
    kdf: {
      name: "PBKDF2";
      hash: "SHA-256";
      iterations: number;
    };
    wrappedDek: {
      password: {
        saltHex: string;
        ivHex: string;
        cipherTextBase64: string;
      };
      recovery: {
        saltHex: string;
        ivHex: string;
        cipherTextBase64: string;
      };
    };
    [key: string]: unknown;
  };
  revision: number;
  envelopeVersion: number;
  updatedAt: number;
  [key: string]: unknown;
}

/**
 * GET /api/news
 */
export interface NewsListResponse {
  ok: true;
  degraded: string | null;
  total: number;
  items: ({
    id: string;
    title: string;
    summary: string;
    sourceUrl: string | null;
    publishedAt: number;
    tags: string[];
    status: "pending" | "approved" | "rejected";
    derivedFrom: string | null;
    siteIds: string[];
  })[];
}

/**
 * GET /api/news/{id}
 */
export interface NewsDetailResponse {
  ok: true;
  item: {
    id: string;
    title: string;
    summary: string;
    sourceUrl: string | null;
    publishedAt: number;
    tags: string[];
    status: "pending" | "approved" | "rejected";
    derivedFrom: string | null;
    siteIds: string[];
  };
}

/**
 * POST /api/news
 */
export interface NewsCreateResponse {
  ok: true;
  item: {
    id: string;
    title: string;
    summary: string;
    sourceUrl: string | null;
    publishedAt: number;
    tags: string[];
    status: "pending" | "approved" | "rejected";
    derivedFrom: string | null;
    siteIds: string[];
  };
}

/**
 * POST /api/admin/news/{id}/review
 */
export interface NewsReviewResponse {
  ok: true;
  item: {
    id: string;
    title: string;
    summary: string;
    sourceUrl: string | null;
    publishedAt: number;
    tags: string[];
    status: "pending" | "approved" | "rejected";
    derivedFrom: string | null;
    siteIds: string[];
  } | null;
  note?: string;
}

/**
 * POST /api/me/scene-favorites
 * DELETE /api/me/scene-favorites/{sceneId}
 */
export interface SceneFavoritesMutationResponse {
  ok: true;
  items: string[];
}

/**
 * PATCH /api/admin/scene-submissions/{id}
 */
export interface SceneSubmissionReviewResponse {
  ok: true;
  submission: {
    id: string;
    identity: string;
    title: string;
    description: string | null;
    steps: string[];
    sceneId: string | null;
    status: string;
    xpAwarded: number;
    createdAt: number;
    [key: string]: unknown;
  };
}

/**
 * POST /api/admin/crawl-sources
 * PATCH /api/admin/crawl-sources/{id}
 */
export interface CrawlSourceMutationResponse {
  ok: true;
  item: {
    id: string;
    url: string;
    kind: "sitemap" | "rss" | "page";
    enabled: boolean;
    priority: number;
    intervalMs: number;
    nextRunAt: number;
    lastRunAt: number | null;
    lastStatus: string | null;
    lastError: string | null;
  };
}

/**
 * POST /api/admin/crawl-sources/{id}/run
 */
export interface CrawlSourceRunResponse {
  ok: true;
  report: {
    sourceId: string;
    sourceUrl: string;
    kind: "sitemap" | "rss" | "page";
    dryRun: boolean;
    discoveredCount: number;
    processedCount: number;
    upsertedCount: number;
    duplicateCount: number;
    robotsBlockedCount: number;
    failedCount: number;
    aiReviewedCount: number;
    status: "ok" | "partial" | "failed";
    durationMs: number;
    previews: Record<string, unknown>[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/public-pages
 */
export interface PublicPageCreateResponse {
  page: {
    id: string;
    slug: string;
    title: string;
    description: string | null;
    folderId: string | null;
    status: "published" | "unpublished";
    createdAt: number;
    updatedAt: number;
  };
  url: string;
}

/**
 * PATCH /api/public-pages/{slug}
 */
export interface PublicPageUpdateResponse {
  page: {
    id: string;
    slug: string;
    title: string;
    description: string | null;
    folderId: string | null;
    status: "published" | "unpublished";
    createdAt: number;
    updatedAt: number;
  };
}

/**
 * PUT /api/vault/sync
 */
export interface VaultSyncWriteResponse {
  ok: true;
  version: number;
  updatedAt: number;
}

/**
 * DELETE /api/vault/sync
 */
export interface VaultSyncDeleteResponse {
  ok: true;
  deleted: boolean;
}

/**
 * POST /api/crdt/sync
 */
export interface CrdtSyncWriteResponse {
  ok: true;
  operations: unknown[];
  state: Record<string, unknown>;
  mergedCount: number;
  totalCount: number;
  [key: string]: unknown;
}

/**
 * PUT /api/admin/ai/config
 * POST /api/admin/ai/config/reset
 * POST /api/admin/ai/config/rotate-key
 */
export interface AdminAiConfigMutationResponse {
  config: {
    source?: string;
    configured?: boolean;
    [key: string]: unknown;
  };
}

/**
 * POST /api/admin/crawl/candidates/{id}/review
 */
export interface CrawlCandidateReviewResponse {
  ok: true;
  candidate: {
    id: string;
    status: string;
    reviewedAt?: number | null;
  };
  [key: string]: unknown;
}

/**
 * POST /api/admin/crawl/moderation-gold-cases
 */
export interface CrawlGoldCaseCreateResponse {
  ok: true;
  id: string;
  status: string;
  [key: string]: unknown;
}

/**
 * POST /api/admin/crawl/moderation-gold-cases/{id}/annotations
 */
export interface CrawlGoldAnnotationResponse {
  ok: true;
  status: string;
  [key: string]: unknown;
}

/**
 * POST /api/admin/crawl/moderation-gold-cases/{id}/adjudicate
 */
export interface CrawlGoldAdjudicateResponse {
  ok: true;
  status: "gold_ready";
  [key: string]: unknown;
}

/**
 * PUT /api/admin/crawl-moderation/policy
 */
export interface CrawlModerationPolicyResponse {
  ok: true;
  policy: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * POST /api/admin/crawl/probe-preview
 * POST /api/me/crawl/probe
 */
export interface CrawlProbePreviewResponse {
  ok: true;
  probe: {
    ok: boolean;
    url: string;
    finalUrl: string | null;
    status: number | null;
    contentType: string | null;
    charset: string | null;
    durationMs: number;
    ssrfBlocked: boolean;
    robotsAllowed: boolean;
    detectedKind: "sitemap" | "rss" | "page";
    excerpt: string;
    tokenCount: number;
    discoveredCount: number;
    error: string | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * GET /api/admin/crawl/health-summary
 */
export interface CrawlHealthSummaryResponse {
  ok: true;
  generatedAt: number;
  siteCrawl: {
    totalSources: number;
    enabledSources: number;
    failedSources: number;
    lastRunAt: number | null;
  };
  hotlist: {
    coveredCount: number;
    okCount: number;
    unconfiguredCount: number;
    failedCount: number;
    sources: Record<string, unknown>[];
    [key: string]: unknown;
  };
  drama: {
    calendarEntries: number;
    calendarFetchedAt: number | null;
    rankingsFetchedAt: number | null;
    [key: string]: unknown;
  };
  latestJobs: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

/**
 * GET /api/me/crawl-configs
 * POST /api/me/crawl-configs
 */
export interface MeCrawlConfigsResponse {
  ok: true;
  items: ({
    id: string;
    name: string;
    url: string;
    kind: "sitemap" | "rss" | "page";
    maxUrls: number;
    intervalMinutes: number;
    enabled: boolean;
    tags: string[];
    includeKeywords?: string[];
    excludeKeywords?: string[];
    createdAt: number;
    updatedAt: number;
  })[];
  updatedAt: number;
  [key: string]: unknown;
}

/**
 * POST /api/me/crawl/run
 */
export interface MeCrawlRunResponse {
  ok: true;
  persistedOnServer: false;
  result: {
    sourceUrl: string;
    kind: "sitemap" | "rss" | "page";
    detectedKind: "sitemap" | "rss" | "page";
    discoveredCount: number;
    processedCount: number;
    skippedExistingCount?: number;
    filteredOutCount?: number;
    robotsBlockedCount: number;
    failedCount: number;
    durationMs: number;
    items: Record<string, unknown>[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/admin/plugins/seed-sync
 */
export interface PluginSeedSyncResponse {
  ok: true;
  summary: {
    total: number;
    added: number;
    updated: number;
    upToDate: number;
    failed: number;
  };
  details: ({
    slug: string;
    action: "added" | "updated" | "up_to_date" | "failed";
    version: string;
    error?: string;
    [key: string]: unknown;
  })[];
  syncedAt: number;
  [key: string]: unknown;
}

/**
 * PATCH /api/admin/plugin-reviews/{id}
 */
export interface AdminPluginReviewModerateResponse {
  ok: true;
  review: {
    id: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/reviews
 */
export interface PluginReviewUpsertResponse {
  success: true;
  review: {
    id: string;
    [key: string]: unknown;
  };
  stats: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/reviews/{id}/reply
 */
export interface PluginReviewReplyResponse {
  success: true;
  review: {
    id: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/reviews/{id}/report
 */
export interface PluginReviewReportResponse {
  ok: true;
  reportCount: number;
  deduplicated: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/{slug}/report
 */
export interface PluginReportResponse {
  success: true;
  message: string;
  deduplicated?: boolean;
  quarantined?: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/taps
 */
export interface PluginTapCreateResponse {
  ok: true;
  tap: {
    id: string;
    name: string;
    url: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/taps/{id}/sync
 */
export interface PluginTapSyncResponse {
  ok: true;
  fetchedCount: number;
  processedCount: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicate: number;
  rejectedInvalid: number;
  failedWrite: number;
  truncated: boolean;
  importCap: number;
  tap: {
    id: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * POST /api/plugins/url-health/jobs
 */
export interface PluginUrlHealthJobEnqueueResponse {
  ok: true;
  id: string;
  slug: string;
  state: string;
  total: number;
  deduplicated: boolean;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/url-health/jobs/{id}/cancel
 */
export interface PluginUrlHealthJobCancelResponse {
  ok: true;
  id: string;
  state: string;
  [key: string]: unknown;
}

/**
 * POST /api/plugins/url-health/jobs/{id}/retry
 */
export interface PluginUrlHealthJobRetryResponse {
  ok: true;
  id: string;
  state: string;
  cursor: number;
  [key: string]: unknown;
}

/**
 * PUT /api/user/ai/config
 * DELETE /api/user/ai/config
 */
export interface UserAiConfigMutationResponse {
  config: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * POST /api/user/ai/chat
 */
export interface UserAiChatResponse {
  reply: string;
  model: string;
  source: string;
  latencyMs: number;
  reasoningContent?: string | null;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * POST /api/ai/chat
 */
export interface AiChatResponse {
  ok: true;
  mode: "ai" | "local";
  degraded: "unconfigured" | "quota" | "error" | null;
  reply: string;
  recommendations: {
    siteId: string;
    title: string;
    url: string;
    reason: string;
    [key: string]: unknown;
  }[];
  categorySuggestions: Record<string, unknown>[];
  [key: string]: unknown;
}

/**
 * POST /api/ai/find
 */
export interface AiFindResponse {
  ok: true;
  mode: "ai" | "local" | "none";
  degraded: "unconfigured" | "quota" | "error" | null;
  notice: string;
  query: string;
  recommendations: {
    siteId: string;
    title: string;
    url: string;
    reason: string;
    [key: string]: unknown;
  }[];
  steps: Record<string, unknown>[];
  categorySuggestions: Record<string, unknown>[];
  [key: string]: unknown;
}

/**
 * POST /api/videos/bili-summary
 */
export interface VideoBiliSummaryResponse {
  ok: true;
  mode: "ai" | "local";
  degraded: "unconfigured" | "quota" | "error" | null;
  summary: string | null;
  sources: string[];
  note: string;
  fallback: {
    description: string | null;
    chapters: string[];
  };
  [key: string]: unknown;
}

/**
 * POST /api/jobs/retention/preview
 */
export interface RetentionPreviewResponse {
  mode: string;
  apply: boolean;
  [key: string]: unknown;
}

/** 路由键 -> 响应类型（前端按端点取类型，避免自己再抄一份接口） */
export interface RestContractRoutes {
  "DELETE /api/admin/client-errors": OkResponse;
  "DELETE /api/admin/sites/{id}/screenshot": OkResponse;
  "DELETE /api/categories/{id}": undefined;
  "DELETE /api/collections/{id}": CollectionDeleteResponse;
  "DELETE /api/collections/{id}/items/{siteId}": CollectionItemMutationResponse;
  "DELETE /api/compare/shares/{slug}": OkResponse;
  "DELETE /api/favorites": FavoriteRemovalResponse;
  "DELETE /api/favorites/folders/{id}": OkResponse;
  "DELETE /api/favorites/{siteId}": FavoriteSiteRemovalResponse;
  "DELETE /api/me": MeDeleteResponse;
  "DELETE /api/me/custom-sites/{id}": MeCustomSiteDeleteResponse;
  "DELETE /api/me/favorites/trash": MeFavoriteTrashClearResponse;
  "DELETE /api/me/favorites/trash/{siteId}": MeFavoriteTrashPurgeResponse;
  "DELETE /api/me/scene-favorites/{sceneId}": SceneFavoritesMutationResponse;
  "DELETE /api/me/sessions/{id}": OkResponse;
  "DELETE /api/me/tokens/{id}": OkResponse;
  "DELETE /api/me/wanted/{id}": MeWantedSearchDeleteResponse;
  "DELETE /api/plugins/{slug}/install": PluginUninstallResponse;
  "DELETE /api/plugins/{slug}/reviews/{id}": PluginReviewDeleteResponse;
  "DELETE /api/plugins/{slug}/star": PluginStarResponse;
  "DELETE /api/profile": ProfileResetResponse;
  "DELETE /api/profile/signals/{kind}": ProfileSignalClearResponse;
  "DELETE /api/search-history": OkResponse;
  "DELETE /api/search-history/{id}": OkResponse;
  "DELETE /api/sites/{id}": undefined;
  "DELETE /api/sites/{id}/price": SitePriceDeleteResponse;
  "DELETE /api/storage": StorageDeleteResponse;
  "DELETE /api/tags/{id}": TagMutationResponse;
  "DELETE /api/tags/{id}/aliases/{alias}": OkResponse;
  "DELETE /api/tokens/{id}": undefined;
  "DELETE /api/trash/{id}": undefined;
  "DELETE /api/user/ai/config": UserAiConfigMutationResponse;
  "DELETE /api/vault/sync": VaultSyncDeleteResponse;
  "DELETE /api/workspaces/{id}": WorkspaceDeleteResponse;
  "DELETE /api/workspaces/{id}/members/{userId}": WorkspaceMembersResponse;
  "GET /api/admin/ai/prices": AdminAiPricesResponse;
  "GET /api/admin/crawl/health-summary": CrawlHealthSummaryResponse;
  "GET /api/admin/link-health": LinkHealthOverviewResponse;
  "GET /api/admin/maintenance/status": MaintenanceStatusResponse;
  "GET /api/admin/notifications": NotificationListResponse;
  "GET /api/admin/notifications/deliveries": NotificationDeliveryListResponse;
  "GET /api/admin/screenshots/due": ScreenshotDueResponse;
  "GET /api/admin/screenshots/stats": ScreenshotStatsResponse;
  "GET /api/admin/site-reports": SiteReportsListResponse;
  "GET /api/ask/status": AskStatusResponse;
  "GET /api/auth-nh/session": AuthSessionResponse;
  "GET /api/brief/history": BriefHistoryResponse;
  "GET /api/brief/today": BriefTodayResponse;
  "GET /api/categories": CategoryListResponse;
  "GET /api/categories/by-slug/{slug}": CategoryPayload;
  "GET /api/categories/counts": CategoryCountsResponse;
  "GET /api/categories/page": CategoryPageResponse;
  "GET /api/categories/{id}": CategoryPayload;
  "GET /api/categories/{id}/impact": CategoryImpactResponse;
  "GET /api/collections": CollectionListResponse;
  "GET /api/collections/{slug}": CollectionDetailResponse;
  "GET /api/compare": CompareResponse;
  "GET /api/compare/shares/{slug}": ComparisonShareReadResponse;
  "GET /api/compare/snapshots": ComparisonSnapshotListResponse;
  "GET /api/compare/snapshots/{id}/diff": ComparisonSnapshotDiffResponse;
  "GET /api/drama/calendar": DramaCalendarResponse;
  "GET /api/drama/rankings": DramaRankingsResponse;
  "GET /api/facets": FacetsResponse;
  "GET /api/favorites": FavoritesListResponse;
  "GET /api/health": HealthResponse;
  "GET /api/hotlist": HotlistResponse;
  "GET /api/me": MeOverviewResponse;
  "GET /api/me/crawl-configs": MeCrawlConfigsResponse;
  "GET /api/me/custom-sites": MeCustomSitesListResponse;
  "GET /api/me/drama-check-states": DramaCheckStatesResponse;
  "GET /api/me/favorites/trash": MeFavoriteTrashListResponse;
  "GET /api/me/notifications": NotificationListResponse;
  "GET /api/me/notifications/unread-count": NotificationUnreadCountResponse;
  "GET /api/me/safety": MeSafetyResponse;
  "GET /api/me/wanted": MeWantedSearchesListResponse;
  "GET /api/news": NewsListResponse;
  "GET /api/news/{id}": NewsDetailResponse;
  "GET /api/plugins": PluginListResponse;
  "GET /api/plugins/installed": InstalledPluginsResponse;
  "GET /api/plugins/taps": PluginTapsResponse;
  "GET /api/plugins/taps/public": PublicPluginTapsResponse;
  "GET /api/plugins/{slug}": PluginDetailResponse;
  "GET /api/plugins/{slug}/trend": PluginInstallTrendResponse;
  "GET /api/rank/new": RankNewResponse;
  "GET /api/rank/trending": RankTrendingResponse;
  "GET /api/scenes": SceneListResponse;
  "GET /api/scenes/submissions/mine": SceneSubmissionsMineResponse;
  "GET /api/scenes/{id}": SceneDetailResponse;
  "GET /api/search": SearchResponse;
  "GET /api/search-history": SearchHistoryPageResponse;
  "GET /api/search/hotwords": SearchHotwordsResponse;
  "GET /api/sites": SiteListResponse;
  "GET /api/sites/{id}": SitePayload;
  "GET /api/sites/{id}/decision": SiteDecisionResponse;
  "GET /api/sites/{id}/facets": SiteFacetsResponse;
  "GET /api/sites/{id}/similar": SiteListResponse;
  "GET /api/sites/{id}/verify": SiteVerifyStatusResponse;
  "GET /api/storage/list": StorageAssetListResponse;
  "GET /api/submissions/feedback": SubmissionFeedbackResponse;
  "GET /api/tags": TagListResponse;
  "GET /api/tags/resolve": ResolveTagResponse;
  "GET /api/tags/{id}/related": RelatedTagsResponse;
  "GET /api/tokens": ApiTokenListResponse;
  "GET /api/vault/import-sync": ImportVaultSyncGetResponse;
  "GET /api/videos": VideoListResponse;
  "GET /api/videos/{id}": VideoDetailResponse;
  "PATCH /api/admin/crawl-sources/{id}": CrawlSourceMutationResponse;
  "PATCH /api/admin/plugin-reviews/{id}": AdminPluginReviewModerateResponse;
  "PATCH /api/admin/scene-submissions/{id}": SceneSubmissionReviewResponse;
  "PATCH /api/admin/site-reports/{id}": SiteReportReviewResponse;
  "PATCH /api/categories/{id}": CategoryPayload;
  "PATCH /api/collections/{id}": CollectionPayload;
  "PATCH /api/collections/{id}/items/{siteId}": CollectionItemMutationResponse;
  "PATCH /api/compare/shares/{slug}": ComparisonShareUpdateResponse;
  "PATCH /api/favorites/folders/{id}": FavoriteFolderUpdateResponse;
  "PATCH /api/favorites/{siteId}": FavoriteUpdateResponse;
  "PATCH /api/me/custom-sites/{id}": MeCustomSiteItemResponse;
  "PATCH /api/me/profile": MeProfileUpdateResponse;
  "PATCH /api/me/settings": MeSettingsResponse;
  "PATCH /api/plugins/{slug}/featured": PluginFeaturedResponse;
  "PATCH /api/public-pages/{slug}": PublicPageUpdateResponse;
  "PATCH /api/sites/{id}": SitePayload;
  "PATCH /api/submissions/{number}": SubmissionReviewResponse;
  "PATCH /api/tags/{id}": OkResponse;
  "PATCH /api/tokens/{id}": ApiTokenPayload;
  "PATCH /api/workspaces/{id}": WorkspaceUpdateResponse;
  "POST /api/account/forgot-password": OkMessageResponse;
  "POST /api/account/register": AccountRegisterResponse;
  "POST /api/account/resend-verification": OkMessageResponse;
  "POST /api/account/reset-password": OkMessageResponse;
  "POST /api/account/verify-email": OkMessageResponse;
  "POST /api/admin/ai/config/reset": AdminAiConfigMutationResponse;
  "POST /api/admin/ai/config/rotate-key": AdminAiConfigMutationResponse;
  "POST /api/admin/audit/apply": SiteAuditApplyResponse;
  "POST /api/admin/audit/scan": SiteAuditScanResponse;
  "POST /api/admin/crawl-sources": CrawlSourceMutationResponse;
  "POST /api/admin/crawl-sources/{id}/run": CrawlSourceRunResponse;
  "POST /api/admin/crawl/candidates/{id}/review": CrawlCandidateReviewResponse;
  "POST /api/admin/crawl/moderation-evaluate": CrawlModerationEvaluateResponse;
  "POST /api/admin/crawl/moderation-gold-cases": CrawlGoldCaseCreateResponse;
  "POST /api/admin/crawl/moderation-gold-cases/{id}/adjudicate": CrawlGoldAdjudicateResponse;
  "POST /api/admin/crawl/moderation-gold-cases/{id}/annotations": CrawlGoldAnnotationResponse;
  "POST /api/admin/crawl/moderation-gold-cases/{id}/claim": CrawlModerationGoldClaimResponse;
  "POST /api/admin/crawl/moderation-run": CrawlModerationRunResponse;
  "POST /api/admin/crawl/probe-preview": CrawlProbePreviewResponse;
  "POST /api/admin/link-health/visibility": LinkHealthVisibilityResponse;
  "POST /api/admin/maintenance/backups/restore": BackupRestoreStageResponse;
  "POST /api/admin/maintenance/checkpoint": MaintenanceActionResult;
  "POST /api/admin/maintenance/optimize": MaintenanceActionResult;
  "POST /api/admin/maintenance/vacuum": MaintenanceActionResult;
  "POST /api/admin/news/{id}/review": NewsReviewResponse;
  "POST /api/admin/notifications/read-all": NotificationReadAllResponse;
  "POST /api/admin/plugins/seed-sync": PluginSeedSyncResponse;
  "POST /api/admin/sites/{id}/screenshot": ScreenshotUploadResponse;
  "POST /api/admin/sites/{id}/screenshot/failure": ScreenshotFailureResponse;
  "POST /api/ai/chat": AiChatResponse;
  "POST /api/ai/find": AiFindResponse;
  "POST /api/categories": CategoryPayload;
  "POST /api/categories/merge": CategoryMergeResponse;
  "POST /api/categories/{id}/move": CategoryPayload;
  "POST /api/collections": CollectionPayload;
  "POST /api/collections/{id}/items": CollectionItemMutationResponse;
  "POST /api/compare/snapshots": ComparisonSnapshotCreateResponse;
  "POST /api/compare/snapshots/{id}/publish": ComparisonSharePublishResponse;
  "POST /api/crdt/sync": CrdtSyncWriteResponse;
  "POST /api/errors": undefined;
  "POST /api/events": OkResponse;
  "POST /api/favorites": FavoriteCreateResponse;
  "POST /api/favorites/folders": FavoriteFolderPayload;
  "POST /api/import/health-probe": ImportHealthProbeResponse;
  "POST /api/jobs": JobEnqueuedResponse;
  "POST /api/jobs/prune": JobPruneResponse;
  "POST /api/jobs/retention/preview": RetentionPreviewResponse;
  "POST /api/jobs/{id}/cancel": JobCancelResponse;
  "POST /api/jobs/{id}/retry": JobRetryResponse;
  "POST /api/me/crawl-configs": MeCrawlConfigsResponse;
  "POST /api/me/crawl/probe": CrawlProbePreviewResponse;
  "POST /api/me/crawl/run": MeCrawlRunResponse;
  "POST /api/me/custom-sites": MeCustomSiteItemResponse;
  "POST /api/me/custom-sites/reorder": MeCustomSitesReorderResponse;
  "POST /api/me/diagnostics": MeDiagnosticsResponse;
  "POST /api/me/exams/sync": MeExamsSyncResponse;
  "POST /api/me/favorites/sync": MeFavoritesSyncResponse;
  "POST /api/me/favorites/trash/restore-batch": MeFavoriteTrashRestoreBatchResponse;
  "POST /api/me/favorites/trash/{siteId}/restore": MeFavoriteTrashRestoreResponse;
  "POST /api/me/import": MeImportResponse;
  "POST /api/me/merge": MeMergeResponse;
  "POST /api/me/notifications/read-all": NotificationReadAllResponse;
  "POST /api/me/notifications/{id}/read": NotificationReadAllResponse;
  "POST /api/me/prune": MePruneResponse;
  "POST /api/me/scene-favorites": SceneFavoritesMutationResponse;
  "POST /api/me/sessions/check": MeSessionCheckResponse;
  "POST /api/me/tokens": MeTokenCreateResponse;
  "POST /api/me/wanted": MeWantedSearchItemResponse;
  "POST /api/me/watchlist/sync": MeWatchlistSyncResponse;
  "POST /api/news": NewsCreateResponse;
  "POST /api/plugins/author/profile": PluginAuthorProfileResponse;
  "POST /api/plugins/taps": PluginTapCreateResponse;
  "POST /api/plugins/taps/{id}/sync": PluginTapSyncResponse;
  "POST /api/plugins/url-health/jobs": PluginUrlHealthJobEnqueueResponse;
  "POST /api/plugins/url-health/jobs/{id}/cancel": PluginUrlHealthJobCancelResponse;
  "POST /api/plugins/url-health/jobs/{id}/retry": PluginUrlHealthJobRetryResponse;
  "POST /api/plugins/{slug}/disable": PluginDisableResponse;
  "POST /api/plugins/{slug}/enable": PluginDisableResponse;
  "POST /api/plugins/{slug}/install": PluginInstallResponse;
  "POST /api/plugins/{slug}/report": PluginReportResponse;
  "POST /api/plugins/{slug}/reviews": PluginReviewUpsertResponse;
  "POST /api/plugins/{slug}/reviews/{id}/helpful": PluginReviewHelpfulResponse;
  "POST /api/plugins/{slug}/reviews/{id}/reply": PluginReviewReplyResponse;
  "POST /api/plugins/{slug}/reviews/{id}/report": PluginReviewReportResponse;
  "POST /api/plugins/{slug}/rollback": PluginRollbackResponse;
  "POST /api/plugins/{slug}/star": PluginStarResponse;
  "POST /api/plugins/{slug}/uninstall": PluginUninstallResponse;
  "POST /api/public-pages": PublicPageCreateResponse;
  "POST /api/scenes/generate": SceneGenerateResponse;
  "POST /api/scenes/submissions": SceneSubmissionCreateResponse;
  "POST /api/search": SearchResponse;
  "POST /api/search-history": SearchHistoryRecordResponse;
  "POST /api/search-history/batch-delete": SearchHistoryBatchDeleteResponse;
  "POST /api/shortlinks": ShortlinkCreateResponse;
  "POST /api/site/asset": SiteAssetUploadResponse;
  "POST /api/sites": SitePayload;
  "POST /api/sites/batch": SiteBatchResponse;
  "POST /api/sites/bulk": SiteBulkResponse;
  "POST /api/sites/decision-batch": SiteDecisionBatchResponse;
  "POST /api/sites/{id}/price": SitePriceUpsertResponse;
  "POST /api/sites/{id}/price/scrape": PriceScrapeResponse;
  "POST /api/sites/{id}/reports": SiteReportCreateResponse;
  "POST /api/sites/{id}/verify": SiteVerifyResponse;
  "POST /api/speculation/rules": SpeculationRulesResponse;
  "POST /api/submissions": SubmissionCreateResponse;
  "POST /api/tags/merge": TagMutationResponse;
  "POST /api/tags/{id}/aliases": TagMutationResponse;
  "POST /api/taxonomy/audit": TaxonomyAuditResponse;
  "POST /api/taxonomy/proposals/batch": TaxonomyBatchResponse;
  "POST /api/taxonomy/proposals/{id}/apply": TaxonomyProposalMutationResponse;
  "POST /api/taxonomy/proposals/{id}/dismiss": TaxonomyProposalMutationResponse;
  "POST /api/tokens": ApiTokenIssueResponse;
  "POST /api/tokens/{id}/revoke": ApiTokenPayload;
  "POST /api/tokens/{id}/rotate": ApiTokenIssueResponse;
  "POST /api/trash/{id}/restore": SitePayload;
  "POST /api/user/ai/chat": UserAiChatResponse;
  "POST /api/users/sync": OauthUserSyncResponse;
  "POST /api/vault/import-sync": ImportVaultSyncResponse;
  "POST /api/videos/bili-summary": VideoBiliSummaryResponse;
  "POST /api/vitals": undefined;
  "POST /api/workspaces": WorkspaceCreateResponse;
  "POST /api/workspaces/{id}/members": WorkspaceMembersResponse;
  "PUT /api/admin/ai/config": AdminAiConfigMutationResponse;
  "PUT /api/admin/crawl-moderation/policy": CrawlModerationPolicyResponse;
  "PUT /api/sites/{id}/facets": SiteFacetsResponse;
  "PUT /api/sites/{id}/relations": RelationsUpdateResponse;
  "PUT /api/storage": StorageWriteResponse;
  "PUT /api/user/ai/config": UserAiConfigMutationResponse;
  "PUT /api/vault/sync": VaultSyncWriteResponse;
}
