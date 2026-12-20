import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mcpHttpOptionsFromEnv } from "../src/http-server.ts";
import type { AppContext } from "@navhub/api";

/**
 * P2（2026-12-20）：MCP 的 NAVHUB_MCP_ALLOWED_ORIGINS 与 API 的
 * NAVHUB_CORS_ORIGINS 是两套 env、两个默认值（MCP 空 = 拒绝一切带 Origin
 * 的浏览器请求；API 未配 = 本地前端两源），默认值刻意不统一——统一的是
 * 解析口径：同一 cors-origins 解析器（尾斜杠/路径归一化、非法丢弃、去重）。
 * `*` 在 MCP 侧仍只是字面条目，不获得 API 侧的通配语义（放行范围不变）。
 */
describe("MCP allowedOrigins 与 API CORS 同一解析口径", () => {
  const original = process.env.NAVHUB_MCP_ALLOWED_ORIGINS;
  const ctx = {} as AppContext;

  afterEach(() => {
    vi.resetModules();
    if (original === undefined) delete process.env.NAVHUB_MCP_ALLOWED_ORIGINS;
    else process.env.NAVHUB_MCP_ALLOWED_ORIGINS = original;
  });

  afterAll(() => {
    if (original === undefined) delete process.env.NAVHUB_MCP_ALLOWED_ORIGINS;
    else process.env.NAVHUB_MCP_ALLOWED_ORIGINS = original;
    vi.resetModules();
  });

  it("未配 → 空列表（拒绝浏览器跨站，默认值不变）", () => {
    delete process.env.NAVHUB_MCP_ALLOWED_ORIGINS;
    expect(mcpHttpOptionsFromEnv(ctx).allowedOrigins).toEqual([]);
  });

  it("尾斜杠/路径归一化、非法丢弃、去重，与 API 侧一致", () => {
    process.env.NAVHUB_MCP_ALLOWED_ORIGINS =
      "https://Nav.Example.com/, not-a-url, https://nav.example.com";
    expect(mcpHttpOptionsFromEnv(ctx).allowedOrigins).toEqual([
      "https://nav.example.com",
    ]);
  });
});
