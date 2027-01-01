/**
 * G2a：根分类与导航入口的跨端契约。
 *
 * 这里只定义数据形状、稳定身份和只读校验，不读文件、不访问网络、不做修复。
 */

import { CATEGORY_REGISTRY_ROOTS, REGISTRY_BY_SLUG, registryId } from "../category-registry.ts";

export const NAVIGATION_ROOT_CONTRACT_VERSION = 1 as const;

export interface NavigationEntryContract {
  readonly id: string;
  readonly title: string;
  readonly href: string;
  readonly [key: string]: unknown;
}

export interface NavigationSubcategoryContract {
  readonly id: string;
  readonly title: string;
  readonly parentId: string;
  readonly items?: readonly NavigationEntryContract[];
  readonly [key: string]: unknown;
}

export interface NavigationRootCategoryContract {
  readonly id: string;
  readonly title: string;
  readonly items?: readonly NavigationEntryContract[];
  readonly subCategories?: readonly NavigationSubcategoryContract[];
  readonly [key: string]: unknown;
}

export interface NavigationRootContract {
  readonly contractVersion: typeof NAVIGATION_ROOT_CONTRACT_VERSION;
  readonly navigationItems: readonly NavigationRootCategoryContract[];
  readonly [key: string]: unknown;
}

export type NavigationContractIssueCode =
  | "invalid-document-shape"
  | "missing-contract-version"
  | "unsupported-contract-version"
  | "invalid-navigation-items"
  | "invalid-root-shape"
  | "duplicate-root-id"
  | "duplicate-subcategory-id"
  | "unknown-root-id"
  | "invalid-subcategory-shape"
  | "unknown-subcategory-id"
  | "subcategory-parent-mismatch"
  | "invalid-entry-list"
  | "invalid-entry-shape"
  | "duplicate-entry-id"
  | "duplicate-entry-key";

export interface NavigationContractViolation {
  readonly code: NavigationContractIssueCode;
  readonly path: string;
  readonly message: string;
  readonly key?: string;
}

const TITLE_GENERIC_SUFFIX_RE =
  /[\s\-–—|·:：,，(（【\[]*(官网|官方网站|官方站点|官方|official site|official website|official|home|homepage|在线|免费|平台|网站|入口|登录|中文版|国内版|国际版|app|web版|网页版).*$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function titleCore(title: string): string {
  let normalized = title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  normalized = normalized.replace(/\([^)]*\)|（[^）]*）/g, " ").replace(/\s+/g, " ").trim();
  return normalized
    .replace(TITLE_GENERIC_SUFFIX_RE, "")
    .replace(/[\s\-–—|·:：,，()（）[\]]+$/g, "")
    .trim();
}

function normalizeHref(href: string): string {
  try {
    const url = new URL(href);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = "";
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return href.trim();
  }
}

/** 有 href 时按规范化 href 去重；仅缺 href 时才用标题核心兜底。 */
export function navigationEntryDedupeKey(entry: Pick<NavigationEntryContract, "id" | "title" | "href">): string {
  const href = nonEmptyString(entry.href) ? normalizeHref(entry.href) : "";
  if (href) return "h:" + href;
  const core = nonEmptyString(entry.title) ? titleCore(entry.title) : "";
  return core ? "t:" + core : "h:" + entry.id;
}

function issue(code: NavigationContractIssueCode, path: string, message: string, key?: string): NavigationContractViolation {
  return key === undefined ? { code, path, message } : { code, path, message, key };
}

function rootSlugById(id: string): string | null {
  for (const root of CATEGORY_REGISTRY_ROOTS) {
    if (registryId(root.slug) === id) return root.slug;
  }
  return null;
}

function validateEntryList(value: unknown, path: string, issues: NavigationContractViolation[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push(issue("invalid-entry-list", path, "入口列表必须是数组"));
    return;
  }

  const ids = new Set<string>();
  const keys = new Map<string, string>();
  for (const [index, rawEntry] of value.entries()) {
    const entryPath = path + "[" + index + "]";
    if (!isRecord(rawEntry) || !nonEmptyString(rawEntry.id) || !nonEmptyString(rawEntry.title) || !nonEmptyString(rawEntry.href)) {
      issues.push(issue("invalid-entry-shape", entryPath, "入口必须包含非空 id、title、href"));
      continue;
    }

    if (ids.has(rawEntry.id)) {
      issues.push(issue("duplicate-entry-id", entryPath + ".id", "同一父级列表内重复入口 id：" + rawEntry.id, rawEntry.id));
    } else {
      ids.add(rawEntry.id);
    }

    const key = navigationEntryDedupeKey(rawEntry as NavigationEntryContract);
    const firstPath = keys.get(key);
    if (firstPath) {
      issues.push(issue("duplicate-entry-key", entryPath, "同一父级列表内重复入口键：" + key + "（首次出现于 " + firstPath + "）", key));
    } else {
      keys.set(key, entryPath);
    }
  }
}

/** 只读校验根分类/入口文档，返回稳定顺序的违规清单；不会修改输入。 */
export function validateNavigationRootContract(input: unknown): NavigationContractViolation[] {
  const issues: NavigationContractViolation[] = [];
  if (!isRecord(input)) {
    return [issue("invalid-document-shape", "$", "导航契约必须是对象")];
  }
  if (input.contractVersion === undefined) {
    issues.push(issue("missing-contract-version", "contractVersion", "缺少 G2a 契约版本（期望 " + NAVIGATION_ROOT_CONTRACT_VERSION + "）"));
  } else if (input.contractVersion !== NAVIGATION_ROOT_CONTRACT_VERSION) {
    issues.push(issue("unsupported-contract-version", "contractVersion", "不支持的 G2a 契约版本：" + String(input.contractVersion)));
  }
  if (!Array.isArray(input.navigationItems)) {
    issues.push(issue("invalid-navigation-items", "navigationItems", "navigationItems 必须是数组"));
    return issues;
  }

  const rootIds = new Set<string>();
  for (const [rootIndex, rawRoot] of input.navigationItems.entries()) {
    const rootPath = "navigationItems[" + rootIndex + "]";
    if (!isRecord(rawRoot) || !nonEmptyString(rawRoot.id) || !nonEmptyString(rawRoot.title)) {
      issues.push(issue("invalid-root-shape", rootPath, "根分类必须包含非空 id、title"));
      continue;
    }

    if (rootIds.has(rawRoot.id)) {
      issues.push(issue("duplicate-root-id", rootPath + ".id", "重复根分类 id：" + rawRoot.id, rawRoot.id));
    } else {
      rootIds.add(rawRoot.id);
    }
    const rootSlug = rootSlugById(rawRoot.id);
    if (!rootSlug) {
      issues.push(issue("unknown-root-id", rootPath + ".id", "根分类 id 不在权威注册表：" + rawRoot.id, rawRoot.id));
    }

    validateEntryList(rawRoot.items, rootPath + ".items", issues);
    if (rawRoot.subCategories === undefined) continue;
    if (!Array.isArray(rawRoot.subCategories)) {
      issues.push(issue("invalid-subcategory-shape", rootPath + ".subCategories", "subCategories 必须是数组"));
      continue;
    }

    const subcategoryIds = new Set<string>();
    for (const [subIndex, rawSubcategory] of rawRoot.subCategories.entries()) {
      const subPath = rootPath + ".subCategories[" + subIndex + "]";
      if (!isRecord(rawSubcategory) || !nonEmptyString(rawSubcategory.id) || !nonEmptyString(rawSubcategory.title)) {
        issues.push(issue("invalid-subcategory-shape", subPath, "子分类必须包含非空 id、title"));
        continue;
      }
      if (subcategoryIds.has(rawSubcategory.id)) {
        issues.push(issue("duplicate-subcategory-id", subPath + ".id", "同一根分类下重复子分类 id：" + rawSubcategory.id, rawSubcategory.id));
      } else {
        subcategoryIds.add(rawSubcategory.id);
      }
      const subSlug = rawSubcategory.id.startsWith("reg-") ? rawSubcategory.id.slice(4) : "";
      const subcategory = REGISTRY_BY_SLUG.get(subSlug);
      if (!subcategory || !subcategory.parentSlug) {
        issues.push(issue("unknown-subcategory-id", subPath + ".id", "子分类 id 不在权威叶子注册表：" + rawSubcategory.id, rawSubcategory.id));
      }
      if (rawSubcategory.parentId !== rawRoot.id) {
        const actualParentId = typeof rawSubcategory.parentId === "string" ? rawSubcategory.parentId : undefined;
        issues.push(issue("subcategory-parent-mismatch", subPath + ".parentId", "子分类父级应为 " + rawRoot.id + "，实际为 " + String(rawSubcategory.parentId), actualParentId));
      }
      if (subcategory?.parentSlug && rootSlug && subcategory.parentSlug !== rootSlug) {
        issues.push(issue("subcategory-parent-mismatch", subPath + ".id", "子分类 " + rawSubcategory.id + " 不属于根 " + rawRoot.id, rawSubcategory.id));
      }
      validateEntryList(rawSubcategory.items, subPath + ".items", issues);
    }
  }
  return issues;
}