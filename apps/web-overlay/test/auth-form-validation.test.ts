import { describe, expect, it } from "vitest";
import { validateSignInForm, validateSignUpForm } from "../src/lib/auth-form-validation";

/**
 * 登录/注册客户端校验守卫（2026-12-12 手机端实测：空提交无可见提示）。
 * 空字段必须在发请求前拦下并明说缺什么。
 */
describe("validateSignInForm", () => {
  it("空账号/纯空格账号先报账号", () => {
    expect(validateSignInForm("", "secret123")).toBe("请输入邮箱或用户名");
    expect(validateSignInForm("   ", "secret123")).toBe("请输入邮箱或用户名");
  });

  it("有邮箱空密码报密码", () => {
    expect(validateSignInForm("a@example.com", "")).toBe("请输入密码");
  });

  it.each(["a@example.com", "abc", "访客Alice", "admin"])("%s 可用作登录标识", (identifier) => {
    expect(validateSignInForm(identifier, "secret123")).toBeNull();
    expect(validateSignInForm(identifier, "")).toBe("请输入密码");
  });

  it.each(["a b", "a\tb", " guest", "guest ", "name@", "@example.com", "a@b", "a@@b.com"])("拒绝 %s", (identifier) => {
    expect(validateSignInForm(identifier, "secret123")).toBeTruthy();
  });
});

describe("validateSignUpForm", () => {
  it("逐项拦空字段与短密码", () => {
    expect(validateSignUpForm("", "a@example.com", "secret123")).toBe("请输入用户名");
    expect(validateSignUpForm("zhangsan", "  ", "secret123")).toBe("请输入邮箱");
    expect(validateSignUpForm("zhangsan", "a@example.com", "short")).toBe("密码至少 8 个字符");
  });

  it("齐全时通过（8 字符整好达标）", () => {
    expect(validateSignUpForm("zhangsan", "a@example.com", "12345678")).toBeNull();
  });
});

describe("邮箱格式校验（2026-12-12 填 abc 无行内提示）", () => {
  it("登录含 @ 时和注册邮箱一样检查格式", () => {
    expect(validateSignInForm("a@b", "secret123")).toBe("邮箱格式不正确");
    expect(validateSignUpForm("zhangsan", "abc", "secret123")).toBe("邮箱格式不正确");
    expect(validateSignUpForm("zhangsan", "a@b", "secret123")).toBe("邮箱格式不正确");
  });
});
