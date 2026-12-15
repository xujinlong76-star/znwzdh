/**
 * SSRF 出口解码/超时分支补测（覆盖率 W5 criticalFiles：ssrf.ts functions
 * 91.26% < floor 92.39%）。目标函数：decodeContentBody 的解码错误回调与
 * 超限分支、rawStreamRequest 的建连超时回调、setOutboundObserver 观测回调。
 * 全部打本机桩服务器（allowPrivateNetworks 显式放行 + allowedPorts null），
 * 不出网。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import {
  safeFetch,
  safeFetchStream,
  guardedFetch,
  setOutboundObserver,
  isTlsHandshakeReset,
  TlsHandshakeResetError,
  SsrfBlockedError,
  type OutboundObservation,
} from "../src/ssrf.ts";

let server: Server;
let base = "";

const opts = { allowPrivateNetworks: true, allowedPorts: null as null, timeoutMs: 5000, maxBytes: 1024 * 1024 };

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/corrupt-gzip") {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(Buffer.from("this is not gzip data at all, just plain bytes"));
      return;
    }
    if (url === "/gzip-bomb") {
      const big = gzipSync(Buffer.from("x".repeat(200_000)));
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(big);
      return;
    }
    if (url === "/gzip3" || url === "/gzip4") {
      const layers = url === "/gzip3" ? 3 : 4;
      let body = Buffer.from("layered hello");
      for (let i = 0; i < layers; i++) body = gzipSync(body);
      res.writeHead(200, {
        "content-type": "text/plain",
        "content-encoding": Array(layers).fill("gzip").join(", "),
      });
      res.end(body);
      return;
    }
    if (url === "/gzip-ok") {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(gzipSync(Buffer.from("hello ssrf decode")));
      return;
    }
    if (url === "/slow") {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("slow");
      }, 400);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("plain ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  setOutboundObserver(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("safeFetch 内容解码分支", () => {
  it("合法 gzip 解码成功", async () => {
    const res = await safeFetch(`${base}/gzip-ok`, opts);
    expect(res.status).toBe(200);
    expect(Buffer.from(res.body).toString()).toBe("hello ssrf decode");
  });

  it("损坏的 gzip 体 → 解码失败错误（不静默回原始字节）", async () => {
    await expect(safeFetch(`${base}/corrupt-gzip`, opts)).rejects.toThrow(/解码失败/);
  });

  it("解压后超上限且不截断 → body_too_large 拦截", async () => {
    const err = await safeFetch(`${base}/gzip-bomb`, { ...opts, maxBytes: 4096 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SsrfBlockedError);
    expect((err as SsrfBlockedError).reason).toBe("body_too_large");
  });

  it("解压后超上限且截断模式 → 返回截断结果", async () => {
    const res = await safeFetch(`${base}/gzip-bomb`, { ...opts, maxBytes: 4096, truncateOnLimit: true });
    expect(res.truncated).toBe(true);
    expect(res.body.byteLength).toBeLessThanOrEqual(4096);
  });
});

describe("safeFetchStream 超时与观测", () => {
  it("响应头超时 → SsrfBlockedError(timeout)", async () => {
    const err = await safeFetchStream(`${base}/slow`, { ...opts, timeoutMs: 60 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SsrfBlockedError);
    expect((err as SsrfBlockedError).reason).toBe("timeout");
  });

  it("流式正常响应可读", async () => {
    const res = await safeFetchStream(`${base}/`, { ...opts, timeoutMs: 5000 });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("plain ok");
  });

  it("出站观测回调收到成功观测，清除后不再回调", async () => {
    const seen: OutboundObservation[] = [];
    setOutboundObserver((o) => seen.push(o));
    try {
      const res = await guardedFetch(`${base}/`, { allowPrivateNetworks: true, timeoutMs: 5000, maxBytes: 1024 * 1024 });
      expect(res.status).toBe(200);
    } finally {
      setOutboundObserver(null);
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]?.outcome).toBe("ok");
  });
});

describe("TLS 握手重置判定", () => {
  it("TlsHandshakeResetError 被识别，普通错误不误判", () => {
    const err = new TlsHandshakeResetError("handshake reset", "ECONNRESET");
    expect(err.code).toBe("ECONNRESET");
    expect(isTlsHandshakeReset(err)).toBe(true);
    expect(isTlsHandshakeReset(new Error("boom"))).toBe(false);
    expect(isTlsHandshakeReset(null)).toBe(false);
  });
});


describe("Content-Encoding 链层数上限（A2-2）", () => {
  it("3 层 gzip 正常逐层解码并去掉 content-encoding 头", async () => {
    const res = await safeFetch(`${base}/gzip3`, opts);
    expect(res.status).toBe(200);
    expect(Buffer.from(res.body).toString()).toBe("layered hello");
    expect(res.headers.get("content-encoding")).toBeNull();
  });

  it("4 层 gzip 超限：按未知编码保留原始字节与响应头，不建解码链", async () => {
    let expected = Buffer.from("layered hello");
    for (let i = 0; i < 4; i++) expected = gzipSync(expected);
    const res = await safeFetch(`${base}/gzip4`, opts);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip, gzip, gzip, gzip");
    // gzip 头含 mtime，逐字节比对不可靠；断言仍是 gzip 魔数且未被解成明文
    expect(res.body[0]).toBe(0x1f);
    expect(res.body[1]).toBe(0x8b);
    expect(Buffer.from(res.body).toString()).not.toContain("layered hello");
    expect(res.body.byteLength).toBeGreaterThan(expected.byteLength / 2);
  });

  it("流式版同样超限不解码：保留原始字节与 content-encoding 头", async () => {
    const res = await safeFetchStream(`${base}/gzip4`, { ...opts, timeoutMs: 5000 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBe("gzip, gzip, gzip, gzip");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body[0]).toBe(0x1f);
    expect(body[1]).toBe(0x8b);
  });
});
