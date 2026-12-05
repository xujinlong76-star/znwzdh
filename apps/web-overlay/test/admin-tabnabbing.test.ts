import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { safeWindowOpen } from "../src/lib/safe-url";

/**
 * R92 [Low 已确认]：反向 Tabnabbing。
 *
 * 现状（2026-12-05 核查本树 HEAD @ 0138b35f，vendor-web.mjs 重建镜像后复核）：
 * 审计报告引用的 `apps/web/src/app/admin/navigation/[id]/items/page.tsx:481`
 * 在本树不存在；等价的现役管理端条目页是
 * `apps/web-overlay/src/app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx`，
 * 其 :493 已调 safeWindowOpen（W252 fcfb144f 落地），无需再改代码。
 * ResourceCard.tsx 只存在于上游 vendor 树（apps/web/src，gitignored、未跟踪），
 * overlay 无此文件；它只被同为 vendor 死代码的 ResourceTabs.tsx 引用，
 * ResourceTabs 无任何页面引用、无路由可达，且文件内无 window.open 调用；
 * 其 <Link target="_blank"> 缺 rel 属于上游死代码，不构成线上攻击面，
 * 本轮不改 vendor 树。本文件只锁现状，防回归。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ADMIN_ITEMS = resolve(
  HERE,
  "..",
  "src/app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx",
);
const itemsSrc = readFileSync(ADMIN_ITEMS, "utf8");

describe("R92 管理端条目页：访问链接走 safeWindowOpen", () => {
  it("调 safeWindowOpen(item.href)，不再裸 window.open", () => {
    expect(itemsSrc).toContain("safeWindowOpen(item.href)");
    expect(itemsSrc).not.toContain("window.open(item.href, '_blank')");
    expect(itemsSrc).not.toMatch(/window\.open\s*\(/);
  });
});

describe("R92 safeWindowOpen：不安全值返回 null，不开空标签页", () => {
  it("空值 / 伪协议一律 null（在返回前拦截，不触 window）", () => {
    expect(safeWindowOpen(undefined)).toBeNull();
    expect(safeWindowOpen("")).toBeNull();
    expect(safeWindowOpen("javascript:alert(1)")).toBeNull();
    expect(safeWindowOpen("data:text/html,<script>alert(1)</script>")).toBeNull();
  });
});

describe("R92 ResourceCard：只在 vendor 树存在，overlay 无此文件、且无 window.open", () => {
  it("overlay 无 ResourceCard.tsx；vendor 副本若存在则不含 window.open", () => {
    // 测试在镜像（apps/web/test）与 overlay（apps/web-overlay/test）两处都跑，
    // 相对路径会随 HERE 漂移，故用 apps 层锚定两棵树。
    const overlayCard = resolve(
      HERE,
      "..",
      "..",
      "web-overlay",
      "src/components/ResourceCard.tsx",
    );
    expect(existsSync(overlayCard)).toBe(false);
    const vendorCard = resolve(
      HERE,
      "..",
      "..",
      "web",
      "src/components/ResourceCard.tsx",
    );
    if (existsSync(vendorCard)) {
      expect(readFileSync(vendorCard, "utf8")).not.toMatch(/window\.open\s*\(/);
    }
  });
});
