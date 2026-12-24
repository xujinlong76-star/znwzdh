/**
 * 响应压缩（gzip）回归。
 *
 * 背景：插件市场列表单次响应 1.16MB（每行带完整 manifest），
 * 而默认部署没有反向代理压缩。`registerCompression` 在 onSend 阶段按
 * content-type + 体积 + Accept-Encoding 决定是否 gzip。
 *
 * 这里覆盖四类边界，它们各自对应一个曾经很容易写错的点：
 *  1. 大 JSON：真的压了，且解压后与原始体完全一致（不能被二次编码搞坏）
 *  2. 小响应：不压（压完更大）
 *  3. SSE：绝不能压（压缩窗口会缓冲事件，实时性没了）
 *  4. 未声明 gzip 的客户端：保持原样
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { gunzipSync } from "node:zlib";
import { registerCompression } from "../src/http-compression.ts";

const BIG = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, title: "站点标题-" + i, description: "描述".repeat(20) })) };

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.get("/big", async (_req, reply) => {
    // 共享缓存声明（#946 s-maxage 口径）：gzip/identity 两变体必须同
    // Cache-Control 且都 Vary: accept-encoding，否则共享缓存先存到
    // identity（无 Vary）就会把未压缩体复用给所有编码的请求。
    reply.header("cache-control", "public, max-age=60, s-maxage=60, stale-while-revalidate=300");
    return BIG;
  });
  app.get("/small", async () => ({ ok: true }));
  app.get("/big-no-transform", async (_req, reply) => {
    reply.header("cache-control", "public, max-age=60, no-transform");
    return BIG;
  });
  app.get("/big-partial", async (_req, reply) => {
    reply.code(206).header("content-range", "bytes 0-999/2000");
    return BIG;
  });
  app.get("/not-modified", async (_req, reply) => {
    // 与 server.ts 缓存钩子 304 同形：无 content-type/content-length，
    // 保留 Cache-Control/ETag/Vary。304 必须带 200 会带的 Vary。
    return reply
      .code(304)
      .header("cache-control", "public, max-age=60, s-maxage=60")
      .header("etag", 'W/"probe"')
      .header("vary", "origin")
      .send();
  });
  app.get("/sse", async (_req, reply) => {
    reply.header("content-type", "text/event-stream");
    reply.raw.write("data: hello\n\n");
    reply.raw.end();
    return reply;
  });
  registerCompression(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("http-compression", () => {
  it("大 JSON：gzip 压缩且可无损解压", async () => {
    const res = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip" } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(String(res.headers["vary"])).toContain("accept-encoding");
    const decoded = JSON.parse(gunzipSync(res.rawPayload).toString("utf8"));
    expect(decoded).toEqual(BIG);
    // 压缩必须真的带来收益，否则这个特性就没有意义
    expect(res.rawPayload.length).toBeLessThan(JSON.stringify(BIG).length / 2);
  });

  it("小于 1KB 的响应不压缩", async () => {
    const res = await app.inject({ method: "GET", url: "/small", headers: { "accept-encoding": "gzip" } });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.json()).toEqual({ ok: true });
  });

  it("SSE 不压缩（事件必须即时到达）", async () => {
    const res = await app.inject({ method: "GET", url: "/sse", headers: { "accept-encoding": "gzip" } });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toContain("data: hello");
  });

  it("客户端未声明 gzip 时原样返回", async () => {
    const res = await app.inject({ method: "GET", url: "/big" });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.json()).toEqual(BIG);
  });

  it("ac-encoding: gzip;q=0 视为拒绝", async () => {
    const res = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip;q=0" } });
    expect(res.headers["content-encoding"]).toBeUndefined();
  });

  it("显式 gzip 优先于通配符（*;q=0, gzip 仍应压缩）", async () => {
    const res = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "*;q=0, gzip" } });
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(gunzipSync(res.rawPayload).toString("utf8"))).toEqual(BIG);
  });

  it("显式拒绝 gzip 优先于通配符（gzip;q=0, * 不应压缩）", async () => {
    const res = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip;q=0, *" } });
    expect(res.headers["content-encoding"]).toBeUndefined();
  });

  /**
   * 缓存声明一致性（2026-12-20 P2）：同一 URL 的表示随 Accept-Encoding
   * 变化，Vary 声明就必须出现在**每个**变体上，而不是只出现在压缩
   * 变体上。此前 identity/小体/q=0/HEAD/304 全不带 Vary：共享缓存
   * （#946 起 s-maxage 公开聚合端点）先存到 identity 变体时无从分键，
   * 会把未压缩体复用给 gzip 客户端（甚至 identity;q=0 的客户端），
   * 且两变体的 Cache-Control/Vary 声明互相矛盾。
   * 非空性：把压缩钩子的 Vary 累加挪回「压缩成功后才写」，本组全红。
   */
  it("identity 变体与 gzip 变体同 Cache-Control 且都 Vary: accept-encoding", async () => {
    const identity = await app.inject({ method: "GET", url: "/big" });
    const gz = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip" } });
    expect(identity.headers["content-encoding"]).toBeUndefined();
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(identity.headers["cache-control"]).toBe(gz.headers["cache-control"]);
    expect(String(identity.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
    expect(String(gz.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
  });

  it("小体与 gzip;q=0 的未压缩变体同样声明 Vary: accept-encoding", async () => {
    const small = await app.inject({ method: "GET", url: "/small", headers: { "accept-encoding": "gzip" } });
    expect(small.headers["content-encoding"]).toBeUndefined();
    expect(String(small.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
    const refused = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip;q=0" } });
    expect(refused.headers["content-encoding"]).toBeUndefined();
    expect(String(refused.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
  });

  it("HEAD 与 GET 同声明：不压缩但带 Vary: accept-encoding", async () => {
    const head = await app.inject({ method: "HEAD", url: "/big", headers: { "accept-encoding": "gzip" } });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-encoding"]).toBeUndefined();
    expect(String(head.headers["vary"] ?? "").toLowerCase()).toContain("accept-encoding");
  });

  it("304 带 200 会带的 Vary（累加 accept-encoding，不覆盖 origin）", async () => {
    const res = await app.inject({ method: "GET", url: "/not-modified", headers: { "accept-encoding": "gzip" } });
    expect(res.statusCode).toBe(304);
    const vary = String(res.headers["vary"] ?? "").toLowerCase();
    expect(vary).toContain("origin");
    expect(vary).toContain("accept-encoding");
  });

  it("Cache-Control: no-transform 的响应绝不 gzip（声明禁止变换）", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/big-no-transform",
      headers: { "accept-encoding": "gzip" },
    });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.json()).toEqual(BIG);
  });

  it("206 部分内容绝不 gzip（Content-Range 按 identity 字节计）", async () => {
    const res = await app.inject({ method: "GET", url: "/big-partial", headers: { "accept-encoding": "gzip" } });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["content-range"]).toBe("bytes 0-999/2000");
  });
});
