import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 标题层品牌归一守卫（2026-12-18 fixall，#844）。
 *
 * site.json 是 vendor 落下来的上游基线，basic.title 实测为
 * 'NavSphere导航'。根 layout 经 normalizeBrandName 收敛为全站口径，
 * 但 collections/layout 曾直用 `basic?.title ?? '58q8'`，合集索引与
 * 详情标题后缀渲染成「- NavSphere导航」，与全站分裂；basic.title 为
 * 空字符串时 template 还会退化成 '%s - '。
 *
 * 规则：任何 layout 只要读 basic.title / basic?.title 拼品牌，就必须
 * 同文件走 normalizeBrandName( 收敛，不许裸用原始值兜底。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");
const APP_DIR = resolve(OVERLAY, "src/app");

function layoutFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...layoutFiles(full));
    else if (entry.name === "layout.tsx") out.push(full);
  }
  return out;
}

describe("标题层品牌归一", () => {
  it("collections layout 经 normalizeBrandName 收敛品牌后缀", () => {
    const src = readFileSync(resolve(APP_DIR, "collections/layout.tsx"), "utf8");
    expect(src).toContain("normalizeBrandName(site?.basic?.title)");
    expect(src).not.toMatch(/basic\?\.title\s*\?\?/);
  });

  it("全仓 layout 读 basic.title 必须同文件走 normalizeBrandName", () => {
    expect(existsSync(APP_DIR)).toBe(true);
    const offenders: string[] = [];
    for (const file of layoutFiles(APP_DIR)) {
      const src = readFileSync(file, "utf8");
      // 只看代码行，注释里提 basic.title 不算取数
      const code = src
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      if (/basic\??\.title/.test(code) && !code.includes("normalizeBrandName(")) {
        offenders.push(file.slice(OVERLAY.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });
});
