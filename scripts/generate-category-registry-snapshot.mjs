// 生成 apps/web-overlay/src/lib/category-registry-snapshot.ts：
// 把 @navhub/core 的类目权威树（CATEGORY_REGISTRY 扁平表）中 web 运行时
// 需要的字段（slug/titleEn/icon/sort/legacyTitles）快照一份到 overlay 内。
//
// 为什么快照而不是直接 import @navhub/core：
// web 生产镜像只含 overlay、不含 packages/core（见 lib/health-state.ts、
// lib/ssrf-guard.ts 的注释；Dockerfile.web 只拷 packages/core/package.json）。
// 分支直接 import @navhub/core 会让 docker build 在 Turbopack 阶段报
// "Module not found: Can't resolve '@navhub/core'"（2026-11-30 C 线实测）。
// 快照是本仓既有口径（ssrf-guard 的"数值副本"、category-url 的"重复一份"）。
//
// 用法：node scripts/generate-category-registry-snapshot.mjs
// 漂移守卫：apps/web-overlay/test/category-registry-snapshot.test.ts
// 逐项核对快照与 @navhub/core 一致（测试期可解析 core，见 vitest.config.ts）。
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));
const OUT = join(ROOT, "apps", "web-overlay", "src", "lib", "category-registry-snapshot.ts");

const dir = mkdtempSync(join(ROOT, "c-reg-snap-tmp-"));
const bundle = join(dir, "category-registry.mjs");
try {
  const result = await build({
    entryPoints: [join(ROOT, "packages", "core", "src", "category-registry.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "warning",
  });
  writeFileSync(bundle, result.outputFiles[0].text, "utf8");
  const core = await import(pathToFileURL(bundle).href);
  const entries = core.CATEGORY_REGISTRY.map((c) => ({
    slug: c.slug,
    titleEn: c.titleEn,
    icon: c.icon ?? null,
    sort: c.sort,
    legacyTitles: [...(c.legacyTitles ?? [])],
  }));
  const rootSlugs = core.CATEGORY_REGISTRY_ROOTS.map((r) => r.slug);
  if (entries.length === 0 || rootSlugs.length === 0) throw new Error("注册表为空，拒绝生成");
  const json = JSON.stringify(entries, null, 2);
  const roots = JSON.stringify(rootSlugs);
  const text = `/**
 * 类目权威树快照（生成文件，勿手改）。
 *
 * 生成：node scripts/generate-category-registry-snapshot.mjs
 * 来源：@navhub/core 的 CATEGORY_REGISTRY（扁平表，根 + 叶）。
 * 只含 web 运行时需要的字段（slug/titleEn/icon/sort/legacyTitles）。
 *
 * 为什么快照而不是直接 import @navhub/core：web 生产镜像只含 overlay、
 * 不含 packages/core（Dockerfile.web 只拷 packages/core/package.json，
 * 其 exports 指向的 ./src/index.ts 在镜像里不存在）。运行时 import
 * @navhub/core 会让 docker build 在 Turbopack 阶段报
 * "Module not found: Can't resolve '@navhub/core'"（2026-11-30 实测）。
 * 本仓既有口径：ssrf-guard 的"数值副本"、category-url 的"重复一份"。
 * 漂移守卫：test/category-registry-snapshot.test.ts 逐项核对快照与 core 一致。
 */
export interface RegistrySnapshotEntry {
  slug: string;
  titleEn: string;
  icon: string | null;
  sort: number;
  legacyTitles: string[];
}

/** 扁平表（根 + 叶，与 CATEGORY_REGISTRY 同序）。 */
export const CATEGORY_REGISTRY_SNAPSHOT: readonly RegistrySnapshotEntry[] = ${json};

/** 按 slug 查表（与 core 的 REGISTRY_BY_SLUG 同口径）。 */
export const REGISTRY_BY_SLUG_SNAPSHOT: ReadonlyMap<string, RegistrySnapshotEntry> = new Map(
  CATEGORY_REGISTRY_SNAPSHOT.map((c) => [c.slug, c]),
);

/** 一级根 slug（与 CATEGORY_REGISTRY_ROOTS 同序）。 */
export const CATEGORY_REGISTRY_ROOT_SLUGS: readonly string[] = ${roots};

/** 稳定内部 id：\`reg-<slug>\`（与 core 的 registryId 同款一行实现）。 */
export function registryId(slug: string): string {
  return \`reg-\${slug}\`;
}
`;
  writeFileSync(OUT, text, "utf8");
  console.log(`已生成：${OUT}（${entries.length} 条，${rootSlugs.length} 个根）`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
