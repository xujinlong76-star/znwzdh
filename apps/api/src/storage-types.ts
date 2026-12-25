import type { SiteAction, SiteHealth, SiteLiveMetrics, SiteRelation } from "@navhub/core";

/** NavSphere 存储适配层类型（自 storage.ts 拆分，行数棘轮治理）。 */
export interface NsItem {
  id: string;
  slug?: string | undefined;
  title: string;
  href: string;
  description?: string | undefined;
  icon?: string | undefined;
  useDefaultIcon?: boolean | undefined;
  enabled: boolean;
  status?: string | undefined;
  hubId?: string | undefined;
  weight?: number | undefined;
  trendScore?: number | undefined;
  tags?: string[] | undefined;
  actions?: SiteAction[] | undefined;
  relations?: SiteRelation[] | undefined;
  liveMetrics?: SiteLiveMetrics | undefined;
  workspaces?: string[] | undefined;
  health?: SiteHealth | undefined;
}

export interface NsSubCategory {
  id: string;
  title: string;
  icon?: string | undefined;
  description?: string | undefined;
  parentId?: string;
  enabled?: boolean;
  items?: NsItem[];
}

export interface NsCategory {
  id: string;
  title: string;
  description?: string | undefined;
  icon?: string | undefined;
  enabled?: boolean;
  items?: NsItem[];
  subCategories?: NsSubCategory[];
}

export interface NsNavigationData {
  navigationItems: NsCategory[];
}
