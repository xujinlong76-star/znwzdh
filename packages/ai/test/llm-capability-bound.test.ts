/**
 * A2-8（2026-12-14 安全残留）：LLM 能力记忆 Set 无界 + 媒体超时无钳制。
 * - 三个能力 Set 上界 512，超限淘汰最旧；
 * - clampTimeoutMs 与 timeoutSignal 内联钳制同口径（媒体端点共用）。
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  BoundedCapabilitySet,
  MAX_CAPABILITY_CACHE_ENTRIES,
  MAX_REQUEST_TIMEOUT_MS,
  clampTimeoutMs,
  jsonModeUnsupported,
  resetLlmCapabilityCache,
  streamUsageUnsupported,
  thinkingParamUnsupported,
} from "../src/llm/http.ts";

afterEach(() => resetLlmCapabilityCache());

describe("能力记忆 Set 上界", () => {
  it("超限淘汰最旧、保留最新，size 永不超上界", () => {
    const set = new BoundedCapabilitySet();
    for (let i = 0; i < MAX_CAPABILITY_CACHE_ENTRIES + 88; i++) set.add(`https://e${i}.example|m`);
    expect(set.size).toBe(MAX_CAPABILITY_CACHE_ENTRIES);
    expect(set.has("https://e0.example|m")).toBe(false);
    expect(set.has(`https://e${MAX_CAPABILITY_CACHE_ENTRIES + 87}.example|m`)).toBe(true);
  });

  it("重复 add 不淘汰他人", () => {
    const set = new BoundedCapabilitySet();
    for (let i = 0; i < MAX_CAPABILITY_CACHE_ENTRIES; i++) set.add(`k${i}`);
    set.add("k0");
    expect(set.size).toBe(MAX_CAPABILITY_CACHE_ENTRIES);
    expect(set.has("k0")).toBe(true);
    expect(set.has("k1")).toBe(true);
  });

  it("三个进程级能力记忆都是有界 Set", () => {
    for (const set of [jsonModeUnsupported, thinkingParamUnsupported, streamUsageUnsupported]) {
      expect(set).toBeInstanceOf(BoundedCapabilitySet);
    }
  });
});

describe("clampTimeoutMs", () => {
  it("正常值原样（向下取整）", () => {
    expect(clampTimeoutMs(30_000)).toBe(30_000);
    expect(clampTimeoutMs(1_500.9)).toBe(1_500);
  });
  it("天文数字钳到上限", () => {
    expect(clampTimeoutMs(Number.MAX_SAFE_INTEGER)).toBe(MAX_REQUEST_TIMEOUT_MS);
    expect(clampTimeoutMs(MAX_REQUEST_TIMEOUT_MS + 1)).toBe(MAX_REQUEST_TIMEOUT_MS);
  });
  it("非有限/负数按 0（立即超时）", () => {
    expect(clampTimeoutMs(Number.NaN)).toBe(0);
    expect(clampTimeoutMs(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampTimeoutMs(-5)).toBe(0);
  });
});
