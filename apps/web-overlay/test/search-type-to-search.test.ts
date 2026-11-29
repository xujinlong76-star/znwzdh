/**
 * 首页顶栏搜索框「首字直输」（type-to-search）。
 *
 * 真实缺陷（改动前）：首屏搜索框是一枚 <button>（LazySearchPalette 未挂载态），
 * 约 1500 行的 SearchPalette 本体 dynamic(ssr:false) 按需加载；按钮没有接管
 * 首字按键，用户到首页直接打字会被静默吞掉，必须先点一下再等 chunk。
 *
 * 这里锁住三件事：
 *   1. 判定纯函数：可打印单字符返回该字符，其余（'/'、修饰键组合、功能键、
 *      IME 'Process'）返回 null；
 *   2. 接线：toolbar 的按钮 onKeyDown 用判定挂载面板并把首字存进 pendingQuery，
 *      挂载分支把 pendingQuery 透传给 SearchPalette 的 initialQuery；
 *   3. 不动接入形式：navigation-toolbar 仍走 dynamic(ssr:false) 内联按需加载，
 *      不许改回静态引入（首屏预算由 search-entrypoint.test.ts 另锁）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { typeToSearchInitialQuery } from "../src/lib/search-type-to-search";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

describe("typeToSearchInitialQuery：可打印首字才挂载", () => {
  it("字母 / 数字 / 中文单字原样返回", () => {
    expect(typeToSearchInitialQuery({ key: "r" })).toBe("r");
    expect(typeToSearchInitialQuery({ key: "R" })).toBe("R");
    expect(typeToSearchInitialQuery({ key: "5" })).toBe("5");
    expect(typeToSearchInitialQuery({ key: "站" })).toBe("站");
  });

  it("符号单字符也返回（首字是符号同样不该丢）", () => {
    expect(typeToSearchInitialQuery({ key: "!" })).toBe("!");
    expect(typeToSearchInitialQuery({ key: "@" })).toBe("@");
  });

  it("'/' 返回 null：它是超级搜索弹窗的呼出键，交给全局网守", () => {
    expect(typeToSearchInitialQuery({ key: "/" })).toBeNull();
  });

  it("带修饰键的组合返回 null：mod+K 聚焦顶栏、mod+Shift+K 开弹窗，各有其主", () => {
    expect(typeToSearchInitialQuery({ key: "k", ctrlKey: true })).toBeNull();
    expect(typeToSearchInitialQuery({ key: "K", metaKey: true })).toBeNull();
    expect(typeToSearchInitialQuery({ key: "a", altKey: true })).toBeNull();
    expect(typeToSearchInitialQuery({ key: "@", ctrlKey: true, metaKey: true })).toBeNull();
  });

  it("AltGr（Ctrl+Alt 同真）打出的可打印字符允许直输：它是输字符不是快捷键", () => {
    expect(typeToSearchInitialQuery({ key: "@", ctrlKey: true, altKey: true })).toBe("@");
    expect(typeToSearchInitialQuery({ key: "€", ctrlKey: true, altKey: true })).toBe("€");
  });

  it("功能键返回 null：按钮原生行为已覆盖，不抢", () => {
    for (const key of ["Enter", " ", "Tab", "ArrowDown", "ArrowUp", "Escape", "Backspace", "Delete"]) {
      expect(typeToSearchInitialQuery({ key })).toBeNull();
    }
  });

  it("IME 组字中的 'Process' 等多字符 key 返回 null", () => {
    expect(typeToSearchInitialQuery({ key: "Process" })).toBeNull();
    expect(typeToSearchInitialQuery({ key: "Unidentified" })).toBeNull();
    expect(typeToSearchInitialQuery({ key: "" })).toBeNull();
  });
});

describe("接线守卫：首字从按钮一路透传到面板的初始查询", () => {
  const toolbar = overlaySource("src/components/navigation-toolbar.tsx");
  const palette = overlaySource("src/components/search-palette.tsx");

  it("toolbar 引入判定函数，按钮 onKeyDown 命中时存首字并挂载", () => {
    expect(toolbar).toContain("typeToSearchInitialQuery");
    expect(toolbar).toContain("setPendingQuery(firstChar)");
    expect(toolbar).toContain("setMounted(true)");
  });

  it("挂载分支把 pendingQuery 透传给 SearchPalette 的 initialQuery", () => {
    expect(toolbar).toContain("initialQuery={pendingQuery}");
  });

  it("SearchPalette 声明 initialQuery 并用它初始化查询态", () => {
    expect(palette).toContain("initialQuery?: string");
    expect(palette).toContain("useState(initialQuery ?? '')");
  });

  it("接入形式未变：toolbar 仍走 dynamic(ssr:false) 内联按需加载，未改静态引入", () => {
    expect(toolbar).toContain("ssr: false");
    expect(toolbar).not.toContain("from '@/components/search-palette'");
    expect(toolbar).not.toContain('from "@/components/search-palette"');
  });
});
