import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * /videos 空目录结构化数据守卫（2026-12-24，#844，PR #1429 复核项）。
 *
 * 背景：#1429 给 /videos 补了可见面包屑 + BreadcrumbList，但 `<Breadcrumbs>`
 * 没传 `jsonLd`，走的是组件默认 `jsonLd = true`。本页 `generateMetadata`
 * 用 `countVisibleVideos(...) > 0` 决定 `robots.index`：目录读空时页面
 * 已 noindex，却仍输出 BreadcrumbList —— 结构化数据对不进索引的薄页
 * 没有意义，也与同级枢纽（/sites 分页 ≥2、/tags 空态）「无索引不出 LD」
 * 的口径不一致（components/breadcrumbs.tsx 头部第 4 条注释写的就是这条）。
 *
 * 锁的不变量（结构关系，不钉字面量）：
 *   1. `<Breadcrumbs>` 挂载必须显式传 `jsonLd`，**不能**吃默认 true；
 *   2. `jsonLd` 的值不能是恒定常量（`true`/`false` 都算退化成一刀切）；
 *   3. `jsonLd` 的判据必须与同页 ItemList 层**共用同一可见集来源**
 *      （同一个标识符）—— 两层结构化数据同生同灭，不各算一套。
 *
 * 可见面包屑 DOM 不在本守卫范围（#1429 的 videos-breadcrumbs.test.ts 已锁）：
 * 空目录仍要给人留导航，本守卫只关 JSON-LD 那一层。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

/** 双候选解析：overlay 原位跑（HERE=apps/web-overlay/test）与镜像跑（HERE=apps/web/test）都命中 overlay 源 */
function overlaySource(rel: string): string {
  const candidates = [
    resolve(HERE, "..", rel),
    resolve(HERE, "..", "..", "web-overlay", rel),
  ];
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p),
  );
  if (!hit) {
    throw new Error(
      "无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）",
    );
  }
  return readFileSync(hit, "utf8");
}

/** 取某个 JSX 元素的开标签片段（自 `<Tag` 到首个 `/>`），锚点缺失直接抛，避免 -1 静默空串 */
function jsxOpenTag(src: string, tag: string): string {
  const open = src.indexOf("<" + tag);
  if (open < 0) throw new Error("没有 <" + tag + " 挂载");
  const close = src.indexOf("/>", open);
  if (close < 0) throw new Error("<" + tag + " 没有自闭合结尾，取不到属性区");
  return src.slice(open, close + 2);
}

/** 取 `prop={expr}` 的 expr 原文；无该 prop 返回 null（undefined 与「传了空表达式」要区分开） */
function jsxPropExpr(block: string, prop: string): string | null {
  const re = new RegExp("\\b" + prop + "=\\{([\\s\\S]*?)\\}(?=\\s|>)");
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

/** JS 关键字与属性名不算「判据来源」，其余标识符才是（origin 是域配置，与可见集无关） */
const NON_SOURCE_TOKENS = new Set([
  "origin",
  "true",
  "false",
  "null",
  "undefined",
  "length",
  "number",
  "string",
  "boolean",
]);

function sourceTokens(expr: string): string[] {
  const tokens = expr.match(/[A-Za-z_$][\w$]*/g) ?? [];
  return [...new Set(tokens.filter((t) => !NON_SOURCE_TOKENS.has(t)))];
}

/** 恒定常量判据：整表达式就是字面 true/false/0/1（含取反），等于没按可见集门控 */
function isConstant(expr: string): boolean {
  return /^!?\s*(true|false|0|1)\s*$/.test(expr);
}

/** ItemList 层的可见集判据：`generateVideoItemListSchema(...)` 挂载前最近的 `X.length > 0` 条件 */
function itemListGateTokens(src: string): string[] {
  const anchor = src.indexOf("generateVideoItemListSchema(");
  if (anchor < 0) throw new Error("没有 generateVideoItemListSchema 挂载，取不到可见集判据");
  const before = src.slice(0, anchor);
  const gates = [...before.matchAll(/[A-Za-z_$][\w$]*\s*\.\s*length\s*[!<>=]=?\s*0/g)];
  if (gates.length === 0) {
    throw new Error("ItemList 挂载前没有 X.length 判据，无法比对同源可见集");
  }
  return sourceTokens(gates[gates.length - 1][0]);
}

function breadcrumbBlock(src: string): string {
  return jsxOpenTag(src, "Breadcrumbs");
}

describe("/videos 空目录不输出 BreadcrumbList", () => {
  it("<Breadcrumbs> 必须显式传 jsonLd，不吃默认 true", () => {
    const block = breadcrumbBlock(overlaySource("src/app/videos/page.tsx"));
    expect(jsxPropExpr(block, "jsonLd")).not.toBeNull();
  });

  it("jsonLd 判据与 ItemList 层共用同一可见集来源", () => {
    const src = overlaySource("src/app/videos/page.tsx");
    const jsonLdExpr = jsxPropExpr(breadcrumbBlock(src), "jsonLd");
    expect(jsonLdExpr).not.toBeNull();
    const expr = jsonLdExpr as string;
    expect(isConstant(expr)).toBe(false);

    const gateTokens = itemListGateTokens(src);
    expect(gateTokens.length).toBeGreaterThan(0);
    const shared = sourceTokens(expr).filter((t) => gateTokens.includes(t));
    expect(shared.length).toBeGreaterThan(0);
  });

  it("可见面包屑本体仍在（关掉的只是 LD，不给用户也拔掉导航）", () => {
    const block = breadcrumbBlock(overlaySource("src/app/videos/page.tsx"));
    expect(block).toContain("items={");
    expect(block).toContain("path: '/videos'");
  });

  it("守卫自检：恒定 true 判据被判为未门控", () => {
    const sample = "<Container><Breadcrumbs items={[]} jsonLd={true} /></Container>";
    const expr = jsxPropExpr(jsxOpenTag(sample, "Breadcrumbs"), "jsonLd") as string;
    expect(expr).toBe("true");
    expect(isConstant(expr)).toBe(true);
    expect(sourceTokens(expr)).toEqual([]);
  });

  it("守卫自检：跟随可见集的条件判据通过", () => {
    const sample =
      "<Container><Breadcrumbs items={[]} jsonLd={visibleVideos.length > 0} /></Container>";
    const expr = jsxPropExpr(jsxOpenTag(sample, "Breadcrumbs"), "jsonLd") as string;
    expect(isConstant(expr)).toBe(false);
    expect(sourceTokens(expr)).toEqual(["visibleVideos"]);
  });
});
