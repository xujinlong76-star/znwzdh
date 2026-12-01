/**
 * 卡片侧「钉入速览坞」满额谎报修复（2026-12-01 进化轮）。
 *
 * 背景：速览坞上限 9 个。坞满时卡片侧点 Zap 仍走「先调 toggle、再按旧态
 * toast 成功」：pinToSpeedDial 把第 10 个 id 写进 speedDialPinnedIds，
 * 渲染层 computeSpeedDialSites() 末尾 slice(0, 9) 把它静默切掉，坞里不
 * 出现；但 toast 按点击前的 isSpeedDialPinned=false 旧态报「已钉入」。
 * 写盘成功、显示成功、坞里没有——三处口径分裂。弹窗侧已在上轮修好
 * （peek-speed-dial-pin.test.ts），本文件锁卡片侧。
 * 风格同 peek-speed-dial-pin.test.ts：读源码断言，不起 DOM。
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

describe("卡片侧：钉入速览坞满额不再谎报", () => {
  const section = overlaySource("src/components/navigation-category-section.tsx");
  const shell = overlaySource("src/components/site-item-shell.tsx");
  const card = overlaySource("src/components/navigation-card.tsx");
  const variants = overlaySource("src/components/navigation-card-variants.tsx");
  const dialog = overlaySource("src/components/site-peek-dialog.tsx");

  it("toggle 改三态：满 9 个返回 'full' 且不写盘", () => {
    expect(section).toContain("SPEED_DIAL_LIMIT");
    expect(section).toContain("(siteId: string): 'pinned' | 'unpinned' | 'full' => {");
    expect(section).toContain("if (speedDialPinnedSet.size >= SPEED_DIAL_LIMIT) return 'full'");
    expect(section).toContain("return 'pinned'");
    expect(section).toContain("return 'unpinned'");
  });

  it("prop 类型收紧：卡片链三处都返回三态，不再是 void", () => {
    expect(shell).toContain(
      "onToggleSpeedDialPin?: (siteId: string) => 'pinned' | 'unpinned' | 'full'",
    );
    expect(card).toContain(
      "onToggleSpeedDialPin?: (siteId: string) => 'pinned' | 'unpinned' | 'full'",
    );
    expect(shell).not.toContain("onToggleSpeedDialPin?: (siteId: string) => void");
  });

  it("toast 按返回值走：满额报满，成功/移除用全角冒号，与弹窗侧逐字一致", () => {
    expect(shell).toContain("const res = onToggleSpeedDialPin(item.id)");
    expect(shell).toContain("if (res === 'full')");
    expect(shell).toContain("速览坞已满（9 个）");
    expect(shell).toContain("先从速览坞移出一个站点，再钉入新站。");
    expect(shell).toContain("📌 已钉入速览坞：${item.title}");
    expect(shell).toContain("已从速览坞移除：${item.title}");
    // 旧的半角冒号文案必须消失（否则两处文案分叉）
    expect(shell).not.toContain("📌 已钉入速览坞: ${item.title}");
    expect(shell).not.toContain("已从速览坞移除: ${item.title}");
    // 满额文案与弹窗侧逐字一致
    expect(dialog).toContain("速览坞已满（9 个）");
    expect(dialog).toContain("先从速览坞移出一个站点，再钉入新站。");
  });

  it("toast 不再读点击前的 isSpeedDialPinned 旧态做分支", () => {
    const start = shell.indexOf("const handleToggleSpeedDial = (e: React.MouseEvent) => {");
    const end = shell.indexOf("const handleLinkClick = (e: React.MouseEvent) => {", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = shell.slice(start, end);
    expect(handler).not.toContain("isSpeedDialPinned");
  });

  it("两处 live 的 Zap 按钮补 aria-pressed，与弹窗侧一致", () => {
    const hits = variants.split("aria-pressed={isSpeedDialPinned}").length - 1;
    expect(hits).toBe(2);
    expect(variants).toContain("aria-pressed={isSpeedDialPinned}");
  });

  it("标准卡 Zap 按钮仍是死代码：登记在案，本轮不顺手改", () => {
    // actionBar 在 isEditingLayout 时为 undefined，而 Zap 按钮又只在
    // isEditingLayout 时渲染，两处守卫互斥，按钮永远渲染不出来。
    // 这里只锁「现状未变」（按钮仍在编辑态守卫内），清理另记候选。
    expect(card).toContain("isEditingLayout || (!engaged && !isCoarsePointer) ? undefined : (");
  });
});
