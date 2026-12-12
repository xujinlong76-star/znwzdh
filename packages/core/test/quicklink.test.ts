import { describe, expect, it } from "vitest";
import {
  normalizeQuicklinkPair,
  validateQuicklinkPair,
} from "../src/quicklink.ts";

/**
 * Quicklinks 服务端校验（与前端 validateQuicklink 同口径）：
 * 前缀归一后 1–15 个 [a-z0-9_-]；模板恰好一个 {q}、不在 origin、
 * 探针替换后必须是无 userinfo 的 http(s) 绝对 URL；成对出现、成对清除。
 */
describe("quicklink 服务端校验", () => {
  it("合法对通过并归一前缀（去 !、小写、trim）", () => {
    const r = validateQuicklinkPair({ quickPrefix: " !GH ", templateUrl: " https://github.com/search?q={q} " });
    expect(r).toEqual({ ok: true, quickPrefix: "gh", templateUrl: "https://github.com/search?q={q}" });
  });

  it("双空 = 合法清除", () => {
    expect(validateQuicklinkPair({ quickPrefix: null, templateUrl: null })).toEqual({
      ok: true,
      quickPrefix: null,
      templateUrl: null,
    });
    expect(validateQuicklinkPair({ quickPrefix: "  ", templateUrl: "" })).toEqual({
      ok: true,
      quickPrefix: null,
      templateUrl: null,
    });
  });

  it("半对（只有前缀或只有模板）拒绝", () => {
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: null }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: null, templateUrl: "https://x.example/?q={q}" }).ok).toBe(false);
  });

  it("坏前缀拒绝（空格/中文/超长）", () => {
    expect(validateQuicklinkPair({ quickPrefix: "g h", templateUrl: "https://x.example/?q={q}" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "搜索", templateUrl: "https://x.example/?q={q}" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "a".repeat(16), templateUrl: "https://x.example/?q={q}" }).ok).toBe(false);
  });

  it("占位符缺失/多余/在域名里拒绝", () => {
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "https://github.com/search" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "https://github.com/search?q={q}&x={q}" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "https://{q}.example.com/" }).ok).toBe(false);
  });

  it("不安全模板拒绝（javascript:/userinfo/相对路径/控制字符）", () => {
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "javascript:alert({q})" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "https://user@github.com/search?q={q}" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "/search?q={q}" }).ok).toBe(false);
    expect(validateQuicklinkPair({ quickPrefix: "gh", templateUrl: "https://github.com/search?q={q}\u0007" }).ok).toBe(false);
  });

  it("normalizeQuicklinkPair：非法收敛为双 null（同步批不因一条脏数据整批失败）", () => {
    expect(normalizeQuicklinkPair("gh", "https://github.com/search?q={q}")).toEqual({
      quickPrefix: "gh",
      templateUrl: "https://github.com/search?q={q}",
    });
    expect(normalizeQuicklinkPair("gh", "https://{q}.example.com/")).toEqual({ quickPrefix: null, templateUrl: null });
    expect(normalizeQuicklinkPair(null, null)).toEqual({ quickPrefix: null, templateUrl: null });
  });
});
