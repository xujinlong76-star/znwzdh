import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 多皮肤守卫（2026-12-24，138 规格 A 项：G1/G2/G3）。
 *
 * G3：14 套种子皮肤此前无任何对比度门禁（a11y-token-contrast 只锁默认
 * token 与 accent 三皮肤）。本守卫解析种子源文件，逐套断言 21 变量齐全
 * 且五组配对 WCAG 对比度 ≥4.5:1（公式与 a11y-token-contrast 同口径）。
 * 现状数值全过（最低 sakura-mist muted-fg/bg ≈4.87），先红靠故障注入
 * 证伪：临时把任一套 --muted-foreground 改成与背景同值，本守卫必须红。
 *
 * G1：皮肤 tokens 以行内样式注入 <html>，行内声明压过样式表规则；
 * 高对比块四项（--muted-foreground/--border/--input/--ring，与皮肤
 * 白名单重叠的全部四项）必须带 !important，否则开皮肤时高对比静默失效。
 *
 * G2：--radius 归风格轴。data-visual-style 存在时（双风格 editorial
 * 全直角）皮肤不得注入 --radius 盖过风格轴；图片直角规则恒在。
 * 合流前无 data-visual-style 时皮肤圆角照常生效，行为不变。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
// 测试执行面可能是 apps/web-overlay/test（事实源）或 apps/web/test（镜像）。
function overlayPath(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find(
    (p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p),
  );
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return hit;
}
// apps/api 与 apps/web-overlay、apps/web 均平级，两种执行面同解。
const SEED_DIR = resolve(HERE, "..", "..", "api", "src", "seed-data");

// ---------- WCAG 相对亮度 / 对比度（与 a11y-token-contrast 同公式） ----------
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return [r + m, g + m, b + m];
}
function lin(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function luminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function parseHsl(slug: string, name: string, raw: string): [number, number, number] {
  const m = /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/.exec(raw.trim());
  if (!m) throw new Error(`${slug} ${name} 不是 HSL 三元组: ${raw}`);
  return hslToRgb(Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100);
}

// ---------- 种子皮肤解析 ----------
const EXPECTED_VARS = [
  "--background", "--foreground", "--card", "--card-foreground",
  "--popover", "--popover-foreground", "--primary", "--primary-foreground",
  "--link", "--secondary", "--secondary-foreground", "--muted",
  "--muted-foreground", "--accent", "--accent-foreground", "--destructive",
  "--destructive-foreground", "--border", "--input", "--ring", "--radius",
] as const;

const KNOWN_SLUGS = [
  "nord-frost", "gruvbox-retro", "paper-latte", "forest-pine",
  "ocean-deep", "sakura-mist", "aurora-emerald", "catppuccin-mocha",
  "dracula-dark", "mac-sonoma-glass", "nordic-glacier", "oled-pure-black",
  "seed-dusk-compass", "sunlit-amber",
] as const;

interface Skin { slug: string; tokens: Map<string, string>; file: string }

function parseSkinsInFile(file: string): Skin[] {
  const text = readFileSync(file, "utf8");
  const skins: Skin[] = [];
  for (const slugMatch of text.matchAll(/slug:\s*"([a-z0-9-]+)"/g)) {
    const after = text.slice(slugMatch.index);
    const tokensMatch = /"?tokens"?\s*:\s*\{([\s\S]*?)\n\s*\},?/.exec(after);
    if (!tokensMatch) continue; // 非主题种子（无 tokens）不归本守卫
    const tokens = new Map<string, string>();
    for (const t of tokensMatch[1].matchAll(/"(--[a-z-]+)":\s*"([^"]+)"/g)) {
      tokens.set(t[1], t[2]);
    }
    skins.push({ slug: slugMatch[1], tokens, file });
  }
  return skins;
}

function loadSkins(): Skin[] {
  const files = [
    join(SEED_DIR, "themes.ts"),
    ...readdirSync(join(SEED_DIR, "themes"))
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => join(SEED_DIR, "themes", f)),
  ];
  return files.flatMap(parseSkinsInFile);
}

const PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["--foreground", "--background"],
  ["--card-foreground", "--card"],
  ["--muted-foreground", "--background"],
  ["--primary-foreground", "--primary"],
  ["--link", "--background"],
];

describe("G3 种子皮肤对比度门禁（14 套 × 21 变量 × 五组配对 ≥4.5:1）", () => {
  const skins = loadSkins();

  it("已知 14 套全部在册且无重复 slug", () => {
    const slugs = skins.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of KNOWN_SLUGS) expect(slugs).toContain(slug);
    expect(skins.length).toBeGreaterThanOrEqual(KNOWN_SLUGS.length);
  });

  it.each(loadSkins().map((s) => [s.slug, s] as const))(
    "%s：21 变量齐全且五组配对对比度 ≥4.5:1",
    (_slug, skin) => {
      expect([...skin.tokens.keys()].sort()).toEqual([...EXPECTED_VARS].sort());
      for (const [fg, bg] of PAIRS) {
        const ratio = contrast(
          parseHsl(skin.slug, fg, skin.tokens.get(fg)!),
          parseHsl(skin.slug, bg, skin.tokens.get(bg)!),
        );
        expect(
          ratio,
          `${skin.slug} ${fg} 对 ${bg} = ${ratio.toFixed(2)}:1，须 ≥4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

// ---------- G1 高对比压过皮肤行内注入 ----------
function blockBody(css: string, openRe: RegExp, label: string): string {
  const m = openRe.exec(css);
  if (!m) throw new Error("globals.css 里找不到 " + label + " 块");
  const open = css.indexOf("{", m.index + m[0].length - 1);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(label + " 块花括号不闭合");
}

describe("G1 高对比四项带 !important（压过皮肤行内 token）", () => {
  const css = readFileSync(overlayPath("src/styles/globals.css"), "utf8");
  const blocks: ReadonlyArray<readonly [string, RegExp]> = [
    ["浅色高对比", /\[data-high-contrast="on"\]\s*\{/],
    ["深色高对比", /\.dark\[data-high-contrast="on"\]\s*\{/],
  ];
  const FOUR = ["--muted-foreground", "--border", "--input", "--ring"] as const;

  it.each(blocks.map(([label, re]) => [label, re] as const))(
    "%s块四项均为 !important",
    (label, re) => {
      const body = blockBody(css, re, label);
      for (const name of FOUR) {
        const decl = new RegExp(`${name}:\\s*([^;]+);`).exec(body);
        expect(decl, `${label}块缺 ${name}`).not.toBeNull();
        expect(
          decl![1].trim().endsWith("!important"),
          `${label}块 ${name} = ${decl![1].trim()}，须带 !important 才能压过皮肤行内注入`,
        ).toBe(true);
      }
    },
  );
});

// ---------- G2 风格轴圆角不被皮肤盖 + 图片直角恒在 ----------
describe("G2 data-visual-style 存在时皮肤不注入 --radius，img 恒直角", () => {
  it("theme-runtime 注入前按 data-visual-style 跳过 --radius", () => {
    const runtime = readFileSync(
      overlayPath("src/lib/plugins/theme-runtime.ts"),
      "utf8",
    );
    expect(runtime).toContain("data-visual-style");
    // 跳过逻辑须与 --radius 绑定出现，防只写注释不写代码
    expect(runtime).toMatch(
      /data-visual-style[\s\S]{0,400}--radius|--radius[\s\S]{0,400}data-visual-style/,
    );
    expect(runtime).toMatch(/hasAttribute\(['"]data-visual-style['"]\)|getAttribute\(['"]data-visual-style['"]\)/);
  });

  it("globals.css 图片直角规则恒在（img border-radius:0 !important）", () => {
    const css = readFileSync(overlayPath("src/styles/globals.css"), "utf8");
    expect(css).toMatch(/(^|\n)img\s*\{[^}]*border-radius:\s*0\s*!important/);
  });
});
