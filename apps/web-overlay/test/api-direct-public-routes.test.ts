import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hubUrl } from "../src/lib/navhub-api/core";

/**
 * 直连公开 API 归一（方案 A，2026-12-18）：
 * web 层没有 /api/tags、/api/rank/trending 的直连路由，裸请求落
 * app/api/[[...path]]/route.ts 的 404 兜底；浏览器必须经 hubUrl() 归一到
 * /api/hub/* 代理。这里钉死 hubUrl 的输出形状（产出 /api/hub/ 前缀、
 * 无 /api/hub/api 双前缀），并锁住实现里的归一化正则结构。
 *
 * 非空性：把 core.ts 的 `path.replace(/^\/api(\/hub)?(?=\/)/, '')` 改成
 * 直接 `return BASE + path`（或删掉 replace），本组 behavior 用例立刻红；
 * 把 BASE 改成别的前缀，structure 用例立刻红。
 */
const CORE = resolve(process.cwd(), "apps/web-overlay/src/lib/navhub-api/core.ts");

describe("hubUrl 归一：直连公开 API 一律走 /api/hub/*，无双前缀", () => {
  it("裸 /api 路径归一为 /api/hub/ 开头，且不产生 /api/hub/api 双前缀", () => {
    const cases = [
      "/api/tags",
      "/api/tags?minCount=1&view=cloud",
      "/api/rank/trending?limit=30",
      "/api/tags/resolve?q=ai",
      "/api/sites?limit=3",
    ];
    for (const path of cases) {
      const out = hubUrl(path);
      expect(out, path).toMatch(/^\/api\/hub\//);
      expect(out, path).not.toContain("/api/hub/api/");
      expect(out, path).not.toMatch(/\/api\/hub\/hub\//);
    }
  });

  it("三种等价写法归一到同一个 hub 路径", () => {
    expect(hubUrl("/api/tags")).toBe("/api/hub/tags");
    expect(hubUrl("/tags")).toBe("/api/hub/tags");
    expect(hubUrl("/api/hub/tags")).toBe("/api/hub/tags");
    expect(hubUrl("/api/rank/trending?limit=6")).toBe("/api/hub/rank/trending?limit=6");
    expect(hubUrl("/rank/trending?limit=6")).toBe("/api/hub/rank/trending?limit=6");
  });

  it("/api/hub 双前缀输入不会变成 /api/hub/hub 或 /api/hub/api", () => {
    const out = hubUrl("/api/hub/tags/resolve?q=x");
    expect(out).toBe("/api/hub/tags/resolve?q=x");
    expect(out).not.toContain("/api/hub/api/");
    expect(out).not.toContain("/api/hub/hub/");
  });

  it("实现仍在 core.ts 里以 BASE='/api/hub' + 去 /api 前缀 regex 归一（结构锚点）", () => {
    const src = readFileSync(CORE, "utf8");
    const fn = src.slice(src.indexOf("export function hubUrl"));
    expect(fn).toContain("BASE + normalized");
    expect(fn).toMatch(/replace\(\/\^\\\/api\(\\\/hub\)\?\(\?=\\\/\)\//);
    expect(src).toContain("const BASE = '/api/hub'");
  });
});
