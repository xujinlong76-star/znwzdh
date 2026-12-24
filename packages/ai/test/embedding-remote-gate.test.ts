/**
 * embedding 远程下载门控（2026-12-14，A2-7）：
 * 默认 allowRemote=false；开启时 https + 主机白名单 + 模型名形状；
 * fetch 守卫拒非 https / localhost / 私网 IP 字面量。
 */
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EMBEDDING_CONFIG,
  assertEmbeddingRemoteAllowed,
  createEmbeddingFetchGuard,
} from "../src/embedding.ts";

const base = { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com" };

describe("assertEmbeddingRemoteAllowed", () => {
  it("默认配置不远程下载", () => {
    expect(DEFAULT_EMBEDDING_CONFIG.allowRemote).toBe(false);
  });

  it("allowRemote=false 时不校验 endpoint（只用本地缓存）", () => {
    expect(() =>
      assertEmbeddingRemoteAllowed({ ...base, endpoint: "http://127.0.0.1:9", allowRemote: false }),
    ).not.toThrow();
  });

  it("allowRemote=true + 白名单主机放行", () => {
    expect(() => assertEmbeddingRemoteAllowed({ ...base, allowRemote: true })).not.toThrow();
    expect(() =>
      assertEmbeddingRemoteAllowed({ ...base, endpoint: "https://huggingface.co", allowRemote: true }),
    ).not.toThrow();
  });

  it("allowRemote=true 拒绝非白名单/http/userinfo/私网", () => {
    for (const endpoint of [
      "https://evil.example.com",
      "http://hf-mirror.com",
      "https://user@hf-mirror.com",
      "https://127.0.0.1:8443",
      "https://169.254.169.254",
      "not-a-url",
    ]) {
      expect(() => assertEmbeddingRemoteAllowed({ ...base, endpoint, allowRemote: true }), endpoint).toThrow();
    }
  });

  it("自建镜像须显式白名单放行", () => {
    expect(() =>
      assertEmbeddingRemoteAllowed({
        ...base,
        endpoint: "https://mirror.corp.example",
        allowRemote: true,
        allowedRemoteHosts: ["mirror.corp.example"],
      }),
    ).not.toThrow();
  });

  it("模型名形状校验（防路径穿越）", () => {
    for (const model of ["../etc/passwd", "a/b/c", "/abs", "a//b", ""]) {
      expect(() => assertEmbeddingRemoteAllowed({ ...base, model, allowRemote: false }), model).toThrow();
    }
  });
});

describe("createEmbeddingFetchGuard", () => {
  it("https 公网放行并透传", async () => {
    const inner = vi.fn(async () => new Response("ok"));
    const guarded = createEmbeddingFetchGuard(inner as never);
    const res = await guarded("https://cdn-lfs.huggingface.co/model.onnx");
    expect(res.status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("拒 http/localhost/私网 IP 字面量", async () => {
    const inner = vi.fn(async () => new Response("ok"));
    const guarded = createEmbeddingFetchGuard(inner as never);
    for (const url of [
      "http://hf-mirror.com/model.onnx",
      "https://localhost/model.onnx",
      "https://127.0.0.1/model.onnx",
      "https://10.0.0.5/model.onnx",
      "https://192.168.1.1/model.onnx",
      "https://[::1]/model.onnx",
      "https://[::]/model.onnx",
      "https://[::ffff:7f00:1]/model.onnx",
      "https://metadata.internal/latest/meta-data",
      "https://169.254.169.254/latest/meta-data",
    ]) {
      await expect(guarded(url), url).rejects.toThrow("embedding 下载被守卫拦截");
    }
    expect(inner).not.toHaveBeenCalled();
  });

  it("不自动跟随重定向：私网落点在发出第二个请求前被拦截", async () => {
    const inner = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data" } }));
    const guarded = createEmbeddingFetchGuard(inner as never);
    await expect(guarded("https://hf-mirror.com/model.onnx")).rejects.toThrow("embedding 下载被守卫拦截");
    expect(inner).toHaveBeenCalledTimes(1);
    expect(inner.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("允许安全的 HTTPS CDN 重定向，并逐跳验证", async () => {
    const inner = vi.fn(async (_input: string | URL, _init?: RequestInit) => new Response("ok"))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://cdn-lfs.huggingface.co/model.onnx" } }))
      .mockResolvedValueOnce(new Response("ok"));
    const guarded = createEmbeddingFetchGuard(inner as never);
    const res = await guarded("https://hf-mirror.com/model.onnx");
    expect(res.status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(2);
    expect(inner.mock.calls.every((call) => call[1]?.redirect === "manual")).toBe(true);
  });
});
