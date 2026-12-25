/**
 * Wave 2 §2.2 卡片分层守卫：浏览层不得静态引入编辑层订阅与编辑件。
 *
 * 分层前 navigation-card.tsx 同步引入 diy-drag-context 的每卡订阅、
 * use-home-diy 的单卡多选订阅与 DiyCardMenu 动态定义，浏览用户也会把
 * DIY 订阅链拉进卡片同步图。分层后：
 * - navigation-card.tsx 只保留共享渲染体、BrowseSiteCard 与动态开关；
 * - site-item-shell.tsx 的浏览控制器编辑成员为惰性空实现；
 * - site-card-edit-tier.tsx 承载 DIY 订阅、编辑胶囊、拖拽手柄与菜单移动，
 *   且只经 NavigationCard 的 import() 在编辑态加载。
 *
 * 本守卫是源码级检查（与仓库其它 *-guard.test.ts 同口径）；同步图体积与
 * 动态 chunk 证据由 fix-22-card-tiering 的 esbuild 量测落盘证明。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

function importLines(src: string): string[] {
  return src
    .split("\n")
    .filter((line) => /^\s*import\s/.test(line) || /from\s+['"]/.test(line));
}

describe("§2.2 卡片分层：浏览层零编辑件静态引入", () => {
  const card = overlaySource("src/components/navigation-card.tsx");
  const shell = overlaySource("src/components/site-item-shell.tsx");
  const editTier = overlaySource("src/components/site-card-edit-tier.tsx");

  it("navigation-card.tsx 不静态引入 DIY 订阅、拖拽上下文与编辑菜单", () => {
    const imports = importLines(card).join("\n");
    expect(imports).not.toContain("diy-drag-context");
    expect(imports).not.toContain("diy-card-menu");
    expect(imports).not.toContain("useIsDiyItemSelected");
    expect(imports).not.toContain("useDiyDragHandleRef");
    expect(imports).not.toContain("useDiyDragActive");
    expect(imports).not.toContain("useIsDiyMergeTarget");
    expect(card).not.toContain("const DiyCardMenu = dynamic");
    expect(card).not.toContain("useSiteItemController(");
  });

  it("NavigationCard 只在编辑态动态加载编辑层，未加载时回落浏览层", () => {
    expect(card).toContain("export function BrowseSiteCard");
    expect(card).toContain("export function SiteCardBody");
    expect(card).toContain("props.isEditingLayout === true || props.isDraggable === true");
    expect(card).toContain("void import('./site-card-edit-tier')");
    expect(card).toContain("setEditable(() => m.EditableSiteCard)");
    expect(card).toContain("if (needsEditTier && Editable) return <Editable {...props} />");
    expect(card).toContain("return <BrowseSiteCard {...props} />");
    expect(card).toContain("useBrowseSiteItemController({");
    expect(card).toContain("keyboardDragActive={false}");
    expect(card).toContain("renderDragControls={() => null}");
  });

  it("site-item-shell 浏览控制器不引入编辑件，编辑成员为惰性空实现", () => {
    const imports = importLines(shell).join("\n");
    expect(imports).not.toContain("diy-drag-context");
    expect(imports).not.toContain("diy-card-menu");
    expect(imports).not.toContain("use-home-diy");
    expect(shell).toContain("export function useBrowseSiteItemController");
    expect(shell).toContain("const handleMenuMove = (_direction: CardMoveDirection) => {}");
    expect(shell).toContain("const renderDragControls = (_sizeClass: string) => null");
    expect(shell).toContain("const renderEditCapsule = () => null");
    expect(shell).toContain("const dragHandleRef = editState?.dragHandleRef ?? null");
    expect(shell).toContain("const keyboardDragActive = editState?.keyboardDragActive ?? false");
  });

  it("编辑层承载 DIY 订阅与编辑件，DiyCardMenu 保持 ssr:false 动态加载", () => {
    expect(editTier).toContain("export function EditableSiteCard");
    expect(editTier).toContain("export function useEditableSiteItemController");
    expect(editTier).toContain("useDiyDragHandleRef()");
    expect(editTier).toContain("useDiyDragActive()");
    expect(editTier).toContain("useIsDiyMergeTarget(effectiveEditing ? item.id : undefined)");
    expect(editTier).toContain("useIsDiyItemSelected(effectiveEditing ? item.id : undefined)");
    expect(editTier).toContain("const DiyCardMenu = dynamic(");
    expect(editTier).toContain("import('@/components/diy/diy-card-menu')");
    expect(editTier).toContain("{ ssr: false, loading: () => null }");
    expect(editTier).toContain("onMoveCard?.(item.id, direction)");
    expect(editTier).toContain("data-diy-drag-handle=\"\"");
    expect(editTier).toContain("data-diy-card-capsule=\"true\"");
  });

  it("SiteFavicon 调用点保持 props 形态（与 favicon 线易于合并）", () => {
    const thumb = overlaySource("src/components/navigation-card-thumbnail.tsx");
    expect(card).toContain("import { SiteFavicon } from '@/components/site-favicon'");
    expect(thumb).toContain("import { extractFaviconMonogram, getDeterministicGradient } from '@/components/site-favicon'");
    expect(card).toContain("<SiteFavicon");
  });
});
