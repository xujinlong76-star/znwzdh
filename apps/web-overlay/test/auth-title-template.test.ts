/**
 * auth 父层不许定义字符串 title（#844）。
 *
 * 根 layout 的 `title.template`（'%s - 站点名'）会向孙级传递，但中间层
 * 一旦定义字符串 title，传递即被截断（tags/layout.tsx 头注释有
 * 2026-10-21 实测）。auth/layout.tsx 曾经的 `title: '账户'` 让五张
 * auth 页（登录/注册账号/找回密码/重置密码/邮箱验证）的 <title>
 * 只剩光杆页面名，拿不到子层注释承诺的品牌后缀；且 auth/ 下没有
 * page.tsx，父层 title 本身永不渲染，纯属截断源。
 *
 * 这里守住：
 *   1. auth 父层 metadata 不含 title（description/robots 兜底保留）；
 *   2. 五个子层各自有字符串 title 与 noindex（删父层后不出现无标题路由）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find(
    (p) => (p.replace(/\\/g, "/").includes("/web-overlay/") || p.endsWith("/web-overlay")) && existsSync(p),
  );
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

function appFile(rel: string): string {
  return readFileSync(join(overlayRoot(), "src", "app", ...rel.split("/")), "utf8");
}

const SUBROUTES = ["signin", "signup", "forgot-password", "reset-password", "verify-email"];

describe("auth 父层不截断根 layout 的 title.template", () => {
  it("父层 metadata 不定义 title，只留 description 与 noindex 兜底", () => {
    const src = appFile("auth/layout.tsx");
    const block = src.slice(src.indexOf("export const metadata"));
    expect(block).not.toMatch(/^\s*title\s*:/m);
    expect(block).toContain("robots: { index: false, follow: true }");
  });

  it("五个子层各自有字符串 title 与 noindex", () => {
    for (const sub of SUBROUTES) {
      const src = appFile(`auth/${sub}/layout.tsx`);
      // 两种等价形态：return 内 title: 'x' 字面量，或 const title = 'x'
      // 抽取后简写（分享卡工厂同源）；无标题仍红。
      expect(src, `auth/${sub}/layout.tsx 应有字符串 title`).toMatch(
        /(title:\s*'[^']+'|const title = '[^']+')/,
      );
      expect(src, `auth/${sub}/layout.tsx 应保持 noindex`).toContain(
        "robots: { index: false, follow: true }",
      );
    }
  });
});
