/**
 * 口令不 trim 守卫（R88）。
 *
 * 为什么用源码守卫而不是行为测试：trim 发生在浏览器里的登录页（signin/page.tsx
 * 的 signInWithPassword 调用处），vitest 跑在 node 环境、登录页组件无法真正
 * 执行；服务端行为（注册含空格口令后原样登录）由 apps/api 的
 * auth-security-r2-w1.test.ts 覆盖。这里锁「三处提交口令的形态」：
 * 登录 / 注册 / 重置三处一律不 trim 口令（用户名/邮箱 trim 不变），
 * 以后登录页再出现 `password.trim()` 即红灯。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, "..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

const SIGNIN = read("src/app/auth/signin/page.tsx");
const SIGNUP = read("src/app/auth/signup/page.tsx");
const RESET = read("src/app/auth/reset-password/page.tsx");

describe("R88：登录/注册/重置三处一律不 trim 口令", () => {
  it("三处源码均不含 password.trim()", () => {
    for (const [name, src] of [
      ["signin", SIGNIN],
      ["signup", SIGNUP],
      ["reset-password", RESET],
    ] as const) {
      expect(src, `${name} 不得 trim 口令`).not.toContain("password.trim()");
    }
  });

  it("登录页把口令原样交给 signInWithPassword", () => {
    expect(SIGNIN).toContain("password,");
    expect(SIGNIN).not.toMatch(/password:\s*password\.trim\(\)/);
  });

  it("注册/重置页把口令原样放进请求体", () => {
    // 注册：JSON.stringify({ username, email, password })，password 是简写原样
    expect(SIGNUP).toMatch(/password,/);
    // 重置：JSON.stringify({ token, password })，password 是简写原样
    expect(RESET).toMatch(/password \}/);
  });

  it("用户名/邮箱仍可 trim（只锁口令，不扩大口径）", () => {
    expect(SIGNIN).toContain("username.trim()");
    expect(SIGNUP).toContain("username.trim()");
    expect(SIGNUP).toContain("email.trim()");
  });
});
