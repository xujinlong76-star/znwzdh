/**
 * 速览弹窗里的「钉入速览坞」按钮（2026-12-01 进化轮）。
 *
 * 背景：卡片上的 Zap 钉入按钮只在 DIY 编辑态渲染，手机正常态用户想把
 * 正在速览的站钉到首屏速览坞没有入口。这里锁住弹窗侧的接线与三条底线：
 *   1. props 透传完整（已钉入态 + toggle 回调）；
 *   2. 钉入后弹窗不关，用户能原地看到「已钉入」态并一键取消；
 *   3. 坞满 9 个时 toggle 返回 'full'、弹窗如实提示，不谎报成功
 *      （computeSpeedDialSites 只取前 9 个钉选，第 10 个会被 slice 切掉）。
 * 风格同 peek-action-parity.test.ts：读源码断言，不起 DOM。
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

describe("速览弹窗：钉入速览坞按钮", () => {
  const dialog = overlaySource("src/components/site-peek-dialog.tsx");
  const home = overlaySource("src/components/navigation-content.tsx");
  const diy = overlaySource("src/lib/modular/use-home-diy.ts");

  it("props 透传完整：已钉入态 + 返回三态的 toggle 回调", () => {
    expect(dialog).toContain("isSpeedDialPinned?: boolean");
    expect(dialog).toContain(
      "onToggleSpeedDialPin?: (siteId: string) => 'pinned' | 'unpinned' | 'full'",
    );
  });

  it("弹窗里渲染了钉入按钮：Zap 图标、aria-pressed、双态文案", () => {
    expect(dialog).toContain("onToggleSpeedDialPin ? (");
    expect(dialog).toContain("aria-pressed={isSpeedDialPinned}");
    expect(dialog).toContain("aria-label={isSpeedDialPinned ? `从速览坞取消固定：${item.title}` : `钉入速览坞：${item.title}`}");
    expect(dialog).toContain("{isSpeedDialPinned ? '取消钉入' : '钉入速览坞'}");
    expect(dialog).toContain("onClick={handleToggleSpeedDialPin}");
  });

  it("钉入后弹窗不关：全文件只有隐藏站点一条路调 onOpenChange(false)", () => {
    // handleHideSite 是唯一该关弹窗的动作；钉入 handler 里绝不能出现它，
    // 否则用户看不到「已钉入」态、也无法原地取消钉入。
    const closes = dialog.split("onOpenChange(false)").length - 1;
    expect(closes).toBe(1);
    expect(dialog).toContain("const handleToggleSpeedDialPin = () => {");
    expect(dialog).toContain("onToggleSpeedDialPin(item.id)");
  });

  it("满 9 个时如实提示：toggle 返回 'full'，弹窗弹「速览坞已满」而不谎报成功", () => {
    expect(dialog).toContain("if (res === 'full')");
    expect(dialog).toContain("速览坞已满（9 个）");
    expect(home).toContain("if (pinned.length >= SPEED_DIAL_LIMIT) return 'full'");
    expect(home).toContain("SPEED_DIAL_LIMIT");
  });

  it("首页挂载时透传已钉入态与 toggle：态从 speedDialPinnedIds 实时派生", () => {
    expect(home).toContain("isSpeedDialPinned={(speedDialPinnedIds || []).includes(peek.item.id)}");
    expect(home).toContain("onToggleSpeedDialPin={handleToggleSpeedDialPin}");
    expect(home).toContain("pinToSpeedDial,");
    expect(home).toContain("unpinFromSpeedDial,");
  });

  it("store 层去重：重复钉入同一站不产生重复 id", () => {
    expect(diy).toContain("if (current.includes(siteId)) return prev");
  });
});
