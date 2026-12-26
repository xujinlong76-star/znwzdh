/**
 * auth 四页 SSR 空壳守卫（2026-12-26）。
 *
 * 背景：signin/signup/reset-password/verify-email 曾用 useSearchParams
 * 读 query，Next 构建期 CSR bailout 把整页表单推迟到客户端水合后才渲染，
 * SSR 首帧只有转圈/null 空壳（signin「加载登录页面...」、其余三页空白）。
 * 修复口径：query 改挂载后 window.location.search 读入 state，SSR 首帧
 * 即完整表单；forgot-password 是无 query 的完整表单对照组，一并纳入防回退。
 *
 * 盲区（诚实标注）：经第三方模块 re-export 别名再 import useSearchParams
 * 抓不到；import 行匹配只覆盖直引与 `as` 别名形。断言前剥除块/行注释，
 * 防注释里的字样假红（页面注释仍须与新机制一致，不留假文档）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();

/** 剥除块注释与行注释后再断言（防注释字样假红）。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(?<!:)\/\/.*$/gm, "");
}

function pageSource(page: string): string {
  const full = join(ROOT, "src", "app", "auth", page, "page.tsx");
  expect(existsSync(full), `auth/${page}/page.tsx 必须存在`).toBe(true);
  return stripComments(readFileSync(full, "utf8"));
}

const FOUR_PAGES = ["signin", "signup", "reset-password", "verify-email"] as const;
const FIVE_PAGES = [...FOUR_PAGES, "forgot-password"] as const;

/** 每页必须在挂载后读的 query 键（防「删 bailout 顺手删 query 消费」假修复）。 */
const QUERY_KEYS: Record<(typeof FOUR_PAGES)[number], string[]> = {
  signin: ["callbackUrl", "error", "registered", "email"],
  signup: ["callbackUrl"],
  "reset-password": ["token"],
  "verify-email": ["token"],
};

describe("G1/G2：auth 五页无 useSearchParams CSR bailout、无 Suspense 空壳", () => {
  for (const page of FIVE_PAGES) {
    it(`auth/${page} 不含 useSearchParams 标识符（直引与 as 别名形）`, () => {
      const src = pageSource(page);
      expect(/\buseSearchParams\b/.test(src), `auth/${page} 仍引用 useSearchParams`).toBe(false);
      const navImports = src.match(/import[^;]*from\s*['"]next\/navigation['"]/g) ?? [];
      for (const line of navImports) {
        expect(line.includes("useSearchParams"), `auth/${page} 的 next/navigation import 含 useSearchParams`).toBe(false);
      }
    });

    it(`auth/${page} 不含 <Suspense JSX 与 fallback={ 空壳`, () => {
      const src = pageSource(page);
      expect(src.includes("<Suspense"), `auth/${page} 仍有 <Suspense 包裹`).toBe(false);
      expect(src.includes("fallback={"), `auth/${page} 仍有 fallback={ 空壳`).toBe(false);
    });
  }

  it("G3：signin 不含「加载登录页面」转圈文案", () => {
    expect(pageSource("signin").includes("加载登录页面")).toBe(false);
  });
});

describe("G4/G5：四页挂载后读 query 且不绕过 callback 白名单", () => {
  for (const page of FOUR_PAGES) {
    it(`auth/${page} 含 window.location.search 且读本页 query 键`, () => {
      const src = pageSource(page);
      expect(src.includes("window.location.search"), `auth/${page} 未挂载后读 window.location.search`).toBe(true);
      for (const key of QUERY_KEYS[page]) {
        const keyRe = new RegExp(`\\.get\\(\\s*['"]${key}['"]\\s*\\)`);
        expect(keyRe.test(src), `auth/${page} 未读 query 键 ${key}`).toBe(true);
      }
    });
  }

  for (const page of ["signin", "signup"] as const) {
    it(`auth/${page} 仍调用 normalizeCallbackUrl（白名单不许绕过）`, () => {
      expect(/\bnormalizeCallbackUrl\s*\(/.test(pageSource(page))).toBe(true);
    });
  }
});

describe("G6：route-state-coverage 四条 auth loading 豁免理由写实况机制", () => {
  it("四条理由各含「挂载后读」与「无 useSearchParams」（forgot 不要求）", () => {
    const full = join(ROOT, "test", "route-state-coverage.test.ts");
    const src = readFileSync(full, "utf8");
    for (const page of FOUR_PAGES) {
      const m = src.match(new RegExp(`"auth/${page}":\\s*\\{[^}]*?loading:\\s*"([^"]*)"`));
      expect(m, `route-state 缺 auth/${page} loading 理由`).not.toBeNull();
      const reason = m?.[1] ?? "";
      expect(reason.includes("挂载后读"), `auth/${page} loading 理由未写「挂载后读」：${reason}`).toBe(true);
      expect(reason.includes("无 useSearchParams"), `auth/${page} loading 理由未写「无 useSearchParams」：${reason}`).toBe(true);
    }
  });
});
