/**
 * vendor 残留登记守卫单测（DS1204-C1）。
 *
 * R7 真实回放：2026-12-04 深扫实测 main（ad9623556）前端 tsc 恒红 11 错，
 * 全部来自 3 个 vendor-only 文件 import 已移除的 next-auth
 * （[...nextauth]/auth.ts、config.ts、components/admin/user-nav.tsx）。
 * 本守卫把「vendor-only + import 已移除依赖 ⇒ 必须登记 tsconfig exclude」
 * 钉成常驻执法：真实树用例在修复前红、修复后绿。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { bareImportsOf, findUnexcludedVendorResidue, isExcluded } from "./lib/vendor-residue.mjs";

const ROOT = resolve(".");

function walk(dir: string, base: string, out: Map<string, string>) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, base, out);
    else if (/\.(ts|tsx)$/.test(name)) out.set(relative(base, full).replace(/\\/g, "/"), readFileSync(full, "utf8"));
  }
  return out;
}

describe("bareImportsOf", () => {
  it("提取裸包名并归一到包根，忽略相对/别名/node 内置", () => {
    const text = [
      `import x from "next-auth/providers/github"`,
      `import { y } from "@scope/pkg/sub"`,
      `import "./local"`,
      `import "@/lib/auth"`,
      `import { readFile } from "node:fs"`,
      `const z = await import("react")`,
    ].join("\n");
    expect(bareImportsOf(text).sort()).toEqual(["@scope/pkg", "next-auth", "react"]);
  });
});

describe("isExcluded", () => {
  it("精确条目与目录条目都算覆盖，方括号路径按字面匹配", () => {
    const exclude = ["src/app/api/auth/[...nextauth]/auth.ts", "src/legacy/**"];
    expect(isExcluded("src/app/api/auth/[...nextauth]/auth.ts", exclude)).toBe(true);
    expect(isExcluded("src/legacy/deep/x.ts", exclude)).toBe(true);
    expect(isExcluded("src/app/api/auth/[...nextauth]/route.ts", exclude)).toBe(false);
  });
});

describe("findUnexcludedVendorResidue（夹具）", () => {
  const base = {
    overlayPaths: new Set(["app/page.tsx"]),
    declaredDeps: new Set(["react", "next"]),
    tsconfigExclude: ["node_modules", ".next*/**"],
  };

  it("vendor-only 文件 import 已移除依赖且未登记 → 命中（修复前形态）", () => {
    const hits = findUnexcludedVendorResidue({
      ...base,
      mirrorFiles: new Map([
        ["app/api/auth/[...nextauth]/auth.ts", `import NextAuth from "next-auth"`],
        ["app/page.tsx", `import NextAuth from "next-auth"`], // overlay 自有：不归本守卫
        ["components/ok.tsx", `import React from "react"`],
      ]),
    });
    expect(hits).toEqual([{ path: "app/api/auth/[...nextauth]/auth.ts", missing: ["next-auth"] }]);
  });

  it("登记进 tsconfig exclude 后 → 不命中（修复后形态）", () => {
    const hits = findUnexcludedVendorResidue({
      ...base,
      tsconfigExclude: [...base.tsconfigExclude, "src/app/api/auth/[...nextauth]/auth.ts"],
      mirrorFiles: new Map([["app/api/auth/[...nextauth]/auth.ts", `import NextAuth from "next-auth"`]]),
    });
    expect(hits).toEqual([]);
  });
});

describe("真实树（R7 回放：修复前红、修复后绿）", () => {
  it("镜像树无未登记的 vendor 残留", () => {
    const webSrc = join(ROOT, "apps/web/src");
    const overlaySrc = join(ROOT, "apps/web-overlay/src");
    // 镜像树未装配（fresh checkout 未跑 vendor-web）时跳过：装配口径见 check-generated-all
    if (!existsSync(webSrc) || !existsSync(join(ROOT, "apps/web/package.json"))) return;
    const mirrorFiles = walk(webSrc, webSrc, new Map());
    const overlayPaths = new Set(walk(overlaySrc, overlaySrc, new Map()).keys());
    const pkg = JSON.parse(readFileSync(join(ROOT, "apps/web/package.json"), "utf8"));
    const declaredDeps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ]);
    const tsconfigRaw = readFileSync(join(ROOT, "apps/web-overlay/tsconfig.json"), "utf8");
    // tsconfig 是 JSONC：剥行注释后 JSON.parse（正则截取会被路径里的 ] 截断，DS1204-C1 实测）
    const stripped = tsconfigRaw
      .split("\n")
      .map((line) => {
        let inStr = false;
        for (let i = 0; i < line.length - 1; i++) {
          if (line[i] === '"' && line[i - 1] !== "\\") inStr = !inStr;
          if (!inStr && line[i] === "/" && line[i + 1] === "/") return line.slice(0, i);
        }
        return line;
      })
      .join("\n")
      .replace(/,(\s*[\]}])/g, "$1");
    const tsconfigExclude: string[] = JSON.parse(stripped).exclude ?? [];
    const hits = findUnexcludedVendorResidue({ mirrorFiles, overlayPaths, declaredDeps, tsconfigExclude });
    expect(hits, `未登记 vendor 残留：${JSON.stringify(hits)}`).toEqual([]);
  });
});
