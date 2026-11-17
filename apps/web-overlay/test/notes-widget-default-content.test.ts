/**
 * 随手便签默认内容守卫（走查 C10）。
 *
 * 默认便签是给新用户的上手引导，不是开发待办。末行「尝试 Excalidraw 嵌入画板」
 * 是开发期残行，C10 已删并抽成导出常量 DEFAULT_QUICK_NOTES_CONTENT。
 * 这里钉死三件事：默认值里不许再出现开发期残行；默认值就是三行上手引导；
 * 首次打开走常量，不再内联写默认值。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function widgetSource(): string {
  return readFileSync(
    join(HERE, "..", "src", "components", "modular", "modules", "notes-widget.tsx"),
    "utf8",
  );
}

function defaultContent(source: string): string {
  const m = source.match(/export const DEFAULT_QUICK_NOTES_CONTENT\s*=\s*'([^']*)'/);
  if (!m) throw new Error("notes-widget.tsx 里找不到 DEFAULT_QUICK_NOTES_CONTENT");
  return m[1].replace(/\\n/g, "\n");
}

describe("随手便签默认内容（C10）", () => {
  it("默认值不含开发期残行", () => {
    const source = widgetSource();
    const value = defaultContent(source);
    expect(value).not.toContain("Excalidraw");
    expect(value).not.toContain("Excalidr");
    expect(value).not.toContain("嵌入画板");
    expect(value).not.toContain("尝试");
  });

  it("默认值就是三行上手引导", () => {
    const value = defaultContent(widgetSource());
    expect(value).toBe(
      [
        "## 🎯 极客工作台备忘",
        "- [x] 体验 12 栅格自适应模块化布局",
        "- [x] 体验主页站点 📌 一键固定到启动坞",
        "- [ ] 探索 GitHub 提交热力足迹",
      ].join("\n"),
    );
  });

  it("首次打开走常量、不再内联默认值", () => {
    const source = widgetSource();
    expect(source).toContain("setContent(DEFAULT_QUICK_NOTES_CONTENT)");
    expect(source).not.toMatch(/setContent\('[^']*Excalidraw[^']*'\)/);
  });
});
