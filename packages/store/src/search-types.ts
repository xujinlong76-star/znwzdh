import type { FusionWeights, SearchQuery } from "@navhub/core";
import type { Db } from "./driver.ts";
import type { FullTextStore } from "./fts.ts";
import type { VectorStore } from "./vector/types.ts";

/** SearchEngine 公共类型与过滤辅助（自 search.ts 拆分，行数棘轮治理）。 */
export const EXCLUDED_TERM_SQL =
  "NOT (lower(title) LIKE ? ESCAPE '!' OR lower(coalesce(description,'')) LIKE ? ESCAPE '!' OR lower(url) LIKE ? ESCAPE '!')";

export const hasSearchFilter = (opt: SearchQuery) =>
  Boolean(
    opt.categoryId ||
      opt.tag ||
      opt.tags?.length ||
      (opt.facets && Object.keys(opt.facets).length > 0) ||
      opt.excludedTerms?.length ||
      opt.statuses?.length,
  );

export interface SearchEngineDeps {
  db: Db;
  fts: FullTextStore | null;
  vectors: VectorStore | null;
  embed?: ((text: string) => Promise<Float32Array>) | null;
  weights?: FusionWeights;
  repo?: {
    getSystemState<T = unknown>(key: string): Promise<T | null>;
    setSystemState(key: string, value: unknown): Promise<void>;
    recordEvent?(
      kind: string,
      payload: {
        siteId?: string | undefined;
        query?: string;
        categoryId?: string;
        identity?: string | undefined;
        meta?: unknown;
      },
    ): Promise<boolean>;
    onSearchDataChanged?(listener: (table: string) => void): () => void;
    listQuerySiteCtr?(query: string): Promise<Array<{ siteId: string; score: number | null }>>;
  };
}

export interface SearchEngineOptions {
  perChannel?: number;
  earlyExitExactHits?: number;
  semanticMinSimilarity?: number;
  semanticOnlyMinSimilarity?: number;
}

export interface ChannelTimings {
  exactMs: number;
  ftsMs: number;
  pinyinMs: number;
  semanticMs: number;
  skippedSemantic: boolean;
  semanticFiltered: number;
}

export interface FilterCache {
  category?: Promise<Set<string>>;
  tag?: Promise<Set<string>>;
  tags?: Promise<Set<string>>;
  facets?: Promise<Set<string>>;
}

export interface SiteRow {
  id: string;
  url: string;
  title: string;
  description: string | null;
  categoryid: string;
  pinyinfull: string;
  pinyininitials: string;
  status: string;
  tags: string | null;
}
