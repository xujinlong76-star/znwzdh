import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 作者页 layout BreadcrumbList 门控守卫（2026-12-25 每小时维护，#844）。
 *
 * /marketplace/author/[key] 的 generateMetadata 在 probe=failed 时
 * noindex,follow、miss/invalid 时 404；layout 的 <Breadcrumbs> 此前无
 * jsonLd 门控，降级/404 壳仍输出 BreadcrumbList，与 breadcrumbs.tsx
 * 既定口径「noindex 页传 jsonLd={false}」冲突，同族 brief/hot、枢纽页、
 * scenes/[id]、similar 已修，此面漏网。
 *
 * 锁的不变量：layout 用与 page 同一 loadPluginAuthor probe 的 ok 态
 * 门控 jsonLd，非法 key 不打中枢，可见面包屑保留；page 的 failed
 * noindex 判定不被改动（两处同源才成立）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 与 hub-breadcrumbs.test.ts 同款双候选解析：overlay 原位跑与镜像跑都能命中 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("作者页 layout BreadcrumbList 门控", () => {
  it("jsonLd 跟随同一 probe 的 ok 态，非法 key 不取数", () => {
    const layout = overlayFile("src/app/marketplace/author/[key]/layout.tsx");
    expect(layout).toContain(
      "import { AUTHOR_KEY_RE, loadPluginAuthor } from '@/lib/server/plugin-author'",
    );
    expect(layout).toContain(
      "safeKey && AUTHOR_KEY_RE.test(safeKey) ? await loadPluginAuthor(safeKey) : null",
    );
    expect(layout).toContain("jsonLd={probe?.status === 'ok'}");
    // 可见面包屑保留
    expect(layout).toContain("label: '作者主页'");
  });

  it("page 的 failed noindex 判定仍在（门控同源前提）", () => {
    const page = overlayFile("src/app/marketplace/author/[key]/page.tsx");
    expect(page).toContain("if (probe.status === 'failed')");
    expect(page).toContain("robots: { index: false, follow: true }");
  });
});
