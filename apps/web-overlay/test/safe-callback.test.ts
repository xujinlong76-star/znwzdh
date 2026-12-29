import { describe, expect, it } from "vitest";
import { DEFAULT_CALLBACK_URL, normalizeCallbackUrl } from "@/lib/safe-callback";

const ORIGIN = "https://navhub.example";

describe("normalizeCallbackUrl：登录回跳只允许同源路径", () => {
  it("默认回跳进入普通用户中心，不把普通 OAuth 用户送进管理员后台", () => {
    expect(DEFAULT_CALLBACK_URL).toBe("/me");
    expect(normalizeCallbackUrl(undefined, ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("", ORIGIN)).toBe("/me");
  });

  it("显式请求管理员后台仍保留目标，由后台原有白名单守卫决定是否放行", () => {
    expect(normalizeCallbackUrl("/admin", ORIGIN)).toBe("/admin");
    expect(normalizeCallbackUrl("/admin/sites?tab=1#top", ORIGIN)).toBe("/admin/sites?tab=1#top");
  });

  it("相对路径正常保留 path/search/hash", () => {
    expect(normalizeCallbackUrl("/me/settings?tab=1#security", ORIGIN)).toBe("/me/settings?tab=1#security");
    expect(normalizeCallbackUrl("/", ORIGIN)).toBe("/");
  });

  it("同源绝对 URL 收敛为路径", () => {
    expect(normalizeCallbackUrl("https://navhub.example/admin?x=1#y", ORIGIN)).toBe("/admin?x=1#y");
  });

  it("站外、协议相对、反斜杠与 javascript: 一律回退到用户中心", () => {
    expect(normalizeCallbackUrl("https://evil.example/admin", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("//evil.example/admin", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("/\\evil.example/admin", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("javascript:alert(1)", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("data:text/html,<script>alert(1)</script>", ORIGIN)).toBe("/me");
  });

  it("同源绝对 URL 内嵌双斜杠路径不得收敛出协议相对外链", () => {
    expect(normalizeCallbackUrl("https://navhub.example//evil.example/phish", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("//navhub.example//evil.example/phish", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("https://navhub.example/\\evil.example/phish", ORIGIN)).toBe("/me");
  });

  it("畸形 URL 回退，且支持显式自定义 fallback", () => {
    expect(normalizeCallbackUrl("http://[", ORIGIN)).toBe("/me");
    expect(normalizeCallbackUrl("https://evil.example", ORIGIN, "/")).toBe("/");
  });
});
