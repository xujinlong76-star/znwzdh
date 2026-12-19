/**
 * GitHub 账号链接守卫（2026-12-18）。
 *
 * 真实缺陷：同邮箱本地账号未验证时，better-auth 默认
 * `accountLinking.requireLocalEmailVerified=true` 且 github 不在
 * trustedProviders，OAuth 回调拒绝隐式链接并 302 到
 * `/?error=account_not_linked`，首页不读 error，用户只看到「点了没反应」。
 *
 * 三条路径的取舍（证据见 verify-logs/github-login-1218/CODE-FIX.md）：
 *  - A trustedProviders=['github']：不修本缺陷（本地未验证门是独立的 OR
 *    条件），且会绕过 provider 侧邮箱验证——GitHub 邮箱可未验证
 *    （provider 按 /user/emails 的 verified 标志如实上报），绕过即允许
 *    把受害者邮箱以未验证状态挂到攻击者 GitHub 后链接进受害者账号。拒绝。
 *  - B requireLocalEmailVerified=false：能修，但上游已 deprecated、
 *    下一 minor 移除且门变无条件；且正是上游文档点名的预注册抢注
 *    takeover（攻击者先以受害者邮箱注册未验证本地账号，受害者 OAuth
 *    登录把身份链进攻击者行并翻转 emailVerified，攻击者口令随即可用）。
 *    拒绝。
 *  - C 保守组合（本守卫钉住）：显式写死安全默认
 *    （enabled + requireLocalEmailVerified=true，不设 trustedProviders），
 *    错误经 errorCallbackURL 落登录页并给中文引导（先验证邮箱再绑定）。
 *
 * 本测试是源码守卫：配置缺失正是缺陷成因（默认行为不可见），
 * 把「显式且安全」钉成可失败的断言，防后人顺手改成 A/B。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "..", "src", "auth-better.ts"), "utf8");

describe("better-auth accountLinking 显式安全默认", () => {
  it("显式配置 account.accountLinking（不再靠不可见的默认值）", () => {
    expect(SRC).toContain("accountLinking");
  });

  it("本地邮箱未验证时拒绝隐式链接（requireLocalEmailVerified=true）", () => {
    expect(SRC).toMatch(/requireLocalEmailVerified:\s*true/);
    expect(SRC).not.toMatch(/requireLocalEmailVerified:\s*false/);
  });

  it("不把 github 设为 trustedProvider（不绕过 provider 侧邮箱验证）", () => {
    expect(SRC).not.toMatch(/trustedProviders\s*:/);
  });

  it("账号链接本身保持开启（验证邮箱后可正常绑定 GitHub）", () => {
    expect(SRC).toMatch(/accountLinking:\s*\{[^}]*enabled:\s*true/s);
  });
});
