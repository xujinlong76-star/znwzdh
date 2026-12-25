import { createHash } from "node:crypto";
import type { PluginKind, PluginManifest, PluginStatus } from "@navhub/core";

/** 插件仓储入参类型与 ownerKey 工具（自 repository/plugins.ts 拆分，行数棘轮治理）。 */
export const SLUG_MAX = 80;

export interface PluginCreateInput {
  manifest: PluginManifest;
  author?: string | null;
  authorKind?: string | null;
  ownerIdentity?: string | null;
  source?: string;
  status?: PluginStatus | undefined;
  slug?: string | undefined;
  authorVerified?: boolean;
  forkedFromSlug?: string | null;
}

export interface PluginListFilter {
  status?: string | undefined;
  kind?: string | undefined;
  q?: string | undefined;
  featured?: boolean | undefined;
  ownerKey?: string | undefined;
  ownerIdentity?: string;
  sort?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  hasPendingVersion?: boolean | undefined;
  tag?: string | undefined;
  tags?: string[] | undefined;
  ids?: string[] | undefined;
}

export function pluginOwnerKey(identity: string): string {
  return createHash("sha256").update("navhub:plugin-owner:" + identity).digest("hex").slice(0, 24);
}

export type PluginReviewAction = "approve" | "reject" | "delist";

export interface PluginBundleInstallItem {
  slug: string;
  kind: PluginKind;
  name: string;
  alreadyInstalled: boolean;
  sitesAdded: number;
  sitesSkipped: number;
  enginesAdded: number;
}
