/**
 * 站点 slug 分配（2026-12-24 SEO slug 化）。
 *
 * 与类目 reserveCategorySlug 的差异：站点显式 slug（备份恢复保 URL）
 * 撞名不抛错、确定性补 -2——恢复整批不能因一个 slug 撞名失败；
 * 类目显式 slug 是 registry 契约，撞名必须报错。两者口径不同是刻意的。
 *
 * 冲突判全表含软删行：回收站站点恢复后 URL 必须不变，
 * slug 不能在它躺在回收站期间被新站抢占。
 */
import { normalizeSiteSlug, siteSlugBase } from "@navhub/core";
import type { Repository } from "../repository.ts";
import type { SiteInput } from "./records.ts";

/** 在占用集合里确定性取空闲 slug：base、base-2、base-3… */
export function claimSlug(used: Set<string>, base: string): string {
  const root = base || "site";
  let candidate = root;
  for (let i = 2; used.has(candidate); i += 1) candidate = `${root}-${i}`;
  used.add(candidate);
  return candidate;
}

/** 入参 → slug 基底：显式 slug 合法则用它，否则按 title/titleEn/url 派生 */
export function siteSlugBaseForInput(input: SiteInput): string {
  return (
    normalizeSiteSlug(input.slug) ||
    siteSlugBase({ title: input.title ?? input.url, titleEn: input.titleEn, url: input.url })
  );
}

/**
 * 为单条新建/复活站点预留 slug（查全表占用，含软删）。
 * exceptId：复活自身行时排除自己（旧 slug 还在自己行上）。
 */
export async function reserveSiteSlug(
  repo: Repository,
  input: SiteInput,
  exceptId?: string,
): Promise<string> {
  const base = siteSlugBaseForInput(input);
  let candidate = base;
  for (let i = 2; i <= 200; i += 1) {
    const rows = await repo.raw(
      "SELECT id FROM sites WHERE slug = ? AND id <> ? LIMIT 1",
      [candidate, exceptId ?? ""],
    );
    if (!rows[0]) return candidate;
    candidate = `${base}-${i}`;
  }
  // 同名堆积异常兜底（与类目同口径）：时间戳保证可用且不覆盖
  return `${base}-${Date.now().toString(36)}`;
}

/**
 * 批量分配 slug（insertSitesBulk）：一次加载占用集合，批内顺序消解。
 * 5 万条恢复时占用集合是 5 万个短串，远比逐条查询便宜。
 */
export async function assignSiteSlugsBulk(
  repo: Repository,
  inputs: SiteInput[],
): Promise<string[]> {
  if (inputs.length === 0) return [];
  const used = new Set<string>(
    (await repo.raw("SELECT slug FROM sites WHERE slug IS NOT NULL")).map((r) => String(r.slug)),
  );
  return inputs.map((input) => claimSlug(used, siteSlugBaseForInput(input)));
}
