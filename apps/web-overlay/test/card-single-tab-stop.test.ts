/**
 * 站点卡片键盘模型：整卡一个 Tab 停留点。
 *
 * 真实缺陷（改动前）：卡片根节点 tabIndex=0，加上主链接、置顶、速览、
 * 工作台、收藏五个按钮，一张卡 6 个停留点。首页 1000+ 卡片 ≈ 6000 次 Tab，
 * 键盘用户实际到不了页尾。
 *
 * 现行模型（WAI-ARIA 复合控件）：主链接是唯一 Tab 停留点；→ 进入操作区，
 * 操作区内 ←/→ 切换、Esc 返回主链接。这里锁住接线，防止重构退回旧模型。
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

describe("站点卡片：单一 Tab 入口 + 方向键操作区", () => {
  const card = overlaySource("src/components/navigation-card.tsx");

  it("卡片根节点不再进入 Tab 序列", () => {
    expect(card).not.toContain("tabIndex={0}");
  });

  it("主链接承载 Space 速览与 → 进入操作区", () => {
    // S2 迁移（2026-11-26）：标准档覆盖层经 SiteCard overlayProps 透传（对象字面量），
    // 紧凑/富卡仍是 JSX 属性——两种接线形态都认。
    expect(card).toMatch(/ref: linkRef,|ref=\{linkRef\}/);
    expect(card).toMatch(/onKeyDown: handleKeyDown,|onKeyDown=\{handleKeyDown\}/);
    expect(card).toContain("e.key === 'ArrowRight'");
    expect(card).toContain("[data-card-action]");
  });

  it("操作区支持 ←/→ 与 Esc 回到主链接", () => {
    expect(card).toContain("handleActionsKeyDown");
    expect(card).toContain("e.key === 'ArrowLeft'");
    expect(card).toContain("e.key === 'Escape'");
    expect(card).toContain("linkRef.current?.focus()");
  });

  it("操作按钮全部退出 Tab 序列（三个变体 × 置顶/速览/工作台 + 共用详情入口）", () => {
    const marked = card.match(/data-card-action=""/g) ?? [];
    // 9 个内联按钮 + detailAction() 里那 1 个共用详情入口。
    // §2.2 分层（2026-12-07）：拖拽手柄随编辑层迁至 site-card-edit-tier.tsx
    // （三个变体共用同一份源码，只计 1 次；⋯ 菜单触发器在 diy-card-menu.tsx
    // 里，不计入），同样 tabIndex={-1}、同样进方向键漫游，不增加 Tab 停留点。
    expect(marked.length).toBe(13);
    const editTier = overlaySource("src/components/site-card-edit-tier.tsx");
    expect(editTier).toContain('data-diy-drag-handle=""');
    expect(editTier).toContain("tabIndex={-1}");
    // 详情入口必须真的被三个变体各用一次（不计函数定义），否则有一种密度无法用键盘进入站点详情
    expect((card.match(/\{detailAction\(/g) ?? []).length).toBe(3);
    // 收藏按钮走组件参数，紧凑/丰富/标准三档与 Bento 大卡都必须显式传入并标记为卡片操作。
    // 只匹配真实 JSX 标签，避免把注释里的 cardAction 也算进去。
    const favs = card.match(/<FavoriteButton\b[\s\S]*?\/>/g) ?? [];
    expect(favs).toHaveLength(4);
    for (const fav of favs) {
      expect(fav).toMatch(/\n\s*cardAction\n/);
      expect(fav).toContain("tabIndex={-1}");
    }
  });

  it("主链接声明快捷键与操作说明（读屏用户能发现方向键入口）", () => {
    // dialKeyshortcuts 是动态构造（navigation-card.tsx:210）：基础 Space + ArrowRight，
    // 有坞直达位追加数字，有自定义快拨位追加 Ctrl+Shift+数字；三处渲染点共用它，
    // 字面量 aria-keyshortcuts="Space ArrowRight" 已不存在，断言跟随构造。
    expect(card).toContain("const dialKeyshortcuts = [");
    expect(card).toContain("'Space'");
    expect(card).toContain("'ArrowRight'");
    expect(card).toContain("...(dialDigit ? [String(dialDigit)] : [])");
    expect(card).toContain("...(quickDialDigit ? [`Ctrl+Shift+${quickDialDigit}`] : [])");
    expect(card).toContain("].join(' ')");
    // 三处渲染点共用它：紧凑/富卡 JSX 属性形态 + 标准档 overlayProps 对象字面量形态（S2）。
    const shortcutWiring =
      (card.match(/aria-keyshortcuts=\{dialKeyshortcuts\}/g) ?? []).length +
      (card.match(/'aria-keyshortcuts': dialKeyshortcuts,/g) ?? []).length;
    expect(shortcutWiring).toBe(3);
    expect(card).toMatch(/aria-describedby=\{keyboardHintId\}|'aria-describedby': keyboardHintId,/);
  });

  it("键盘拖拽进行中 ←/→/Esc 交给 dnd-kit 传感器，不抢焦点（W4）", () => {
    // dnd-kit KeyboardSensor 在 document 捕获阶段先收到方向键；
    // 操作区漫游再 preventDefault + 挪焦点，方向键就只动焦点、拖不动卡片。
    // 所以拖拽进行中且焦点在手柄上时，漫游必须直接放行。
    // §2.2 分层：useDiyDragActive 订阅归编辑层，活跃态经 keyboardDragActive
    // 注入共享渲染体；放行守卫本体仍在 navigation-card.tsx 的漫游处理器里。
    const editTier = overlaySource("src/components/site-card-edit-tier.tsx");
    expect(editTier).toContain("useDiyDragActive");
    expect(card).toContain("keyboardDragActive");
    expect(card).toContain("hasAttribute('data-diy-drag-handle')");
  });

  it("拖拽手柄有可见焦点环（W4，WCAG 2.4.7）", () => {
    // §2.2 分层：手柄渲染归编辑层，焦点环断言随之迁至编辑层文件。
    const editTier = overlaySource("src/components/site-card-edit-tier.tsx");
    expect(editTier).toContain("focus-visible:ring-2 focus-visible:ring-primary/60");
  });

  it("⋯ 菜单移动在调用点播报标题、方向与新序号（W4）", () => {
    // §2.2 分层：菜单移动与播报归编辑层控制器，断言随之迁至编辑层文件。
    const editTier = overlaySource("src/components/site-card-edit-tier.tsx");
    expect(editTier).toContain("handleMenuMove");
    expect(editTier).toContain("现在是第");
  });

  it("收藏按钮组件支持退出 Tab 序列并标记为卡片操作", () => {
    const fav = overlaySource("src/components/favorite-button.tsx");
    expect(fav).toContain("tabIndex?: number");
    expect(fav).toContain("cardAction?: boolean");
    expect(fav).toContain("data-card-action={cardAction ? '' : undefined}");
  });
});
