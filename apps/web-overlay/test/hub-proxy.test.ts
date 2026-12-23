/**
 * /api/hub/* 反向代理的 HTTP 语义判定。
 *
 * 这几条判定都直接对应"用户能感知的错误"，且此前都踩过或迟早会踩：
 *   1. 超时上限 —— 卡死的中枢会把前端请求无限期挂住（SSE 必须豁免），且长耗时端点
 *      和普通查询不能共用一个上限：放宽到 120 秒的判据必须是路径段白名单，不能是子串；
 *   2. 缓存头透传 —— 中枢发了 cache-control/etag，代理只透传 content-type，
 *      于是浏览器既拿不到 ETag 做条件请求，也看不到 no-store，只能启发式缓存 JSON；
 *   3. 空体状态码 —— 304/204/205 带 body 构造 Response 会直接抛 TypeError；
 *   4. 二进制响应 —— 走 .text() 会按 UTF-8 解码把内容解码坏。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_UPSTREAM_TIMEOUT_MS,
  DEFAULT_RESPONSE_CACHE_CONTROL,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  FORWARD_REQUEST_HEADERS,
  MAX_FORWARDED_FOR_ENTRIES,
  UpstreamBodyTooLargeError,
  createDeadline,
  decodeBody,
  isLongRunningPath,
  isNullBodyStatus,
  isStreamingContentType,
  isTextContentType,
  limitResponseStream,
  pickResponseHeaders,
  readBodyLimited,
  sanitizeForwardedFor,
  upstreamTimeoutMs,
} from "../src/lib/hub-proxy";

const HERE = dirname(fileURLToPath(import.meta.url));
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, "..");

afterEach(() => {
  vi.useRealTimers();
});

describe("BFF 响应与请求体字节上限", () => {
  const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  });

  it("按累计字节而非字符数拒绝 chunked 请求体", async () => {
    const bytes = new TextEncoder().encode("中");
    expect(bytes.byteLength).toBe(3);
    await expect(readBodyLimited(streamOf(bytes), 2)).rejects.toBeInstanceOf(UpstreamBodyTooLargeError);
  });

  it("content-length 超限时在读取前拒绝", async () => {
    const body = new ReadableStream<Uint8Array>();
    await expect(readBodyLimited(body, 4, new Headers({ "content-length": "5" }))).rejects.toBeInstanceOf(UpstreamBodyTooLargeError);
    expect(body.locked).toBe(false);
  });

  it("普通响应有界读取并保留 UTF-8 解码", async () => {
    const bytes = await readBodyLimited(streamOf(new TextEncoder().encode("你"), new TextEncoder().encode("好")), 6);
    expect(decodeBody(bytes)).toBe("你好");
  });

  it("SSE 有界透传，超限后下游报错且上游被取消", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
      },
      cancel() { cancelled = true; },
    });
    const limited = limitResponseStream(body, 3).getReader();
    expect((await limited.read()).value).toEqual(new Uint8Array([1, 2]));
    await expect(limited.read()).rejects.toBeInstanceOf(UpstreamBodyTooLargeError);
    expect(cancelled).toBe(true);
  });

  it("两个 BFF 路由都接入请求体与响应体有界读取", () => {
    const hub = readFileSync(resolve(ROOT, "src/app/api/hub/[...path]/route.ts"), "utf8");
    const me = readFileSync(resolve(ROOT, "src/app/api/me/[[...path]]/route.ts"), "utf8");
    for (const src of [hub, me]) {
      expect(src).toContain("readBodyLimited(request.body");
      expect(src).not.toContain("request.text()");
      expect(src).not.toContain("upstream.text()");
      expect(src).not.toContain("upstream.arrayBuffer()");
    }
    expect(hub).toContain("limitResponseStream(upstream.body");
  });
});

describe("upstreamTimeoutMs", () => {
  it("falls back to the default for missing or nonsense values", () => {
    for (const raw of [undefined, "", "abc", "0", "-5", "NaN", "Infinity"]) {
      expect(upstreamTimeoutMs(raw), String(raw)).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    }
  });

  it("honours an explicit positive override", () => {
    expect(upstreamTimeoutMs("1500")).toBe(1500);
  });

  // 判据曾经是 `path.includes('ai')`：放宽错了地方，也把真正的 LLM 入口留在 30 秒里。
  it("长耗时端点按路径段精确命中，不放子串", () => {
    expect(isLongRunningPath(["copilot", "chat"])).toBe(true);
    expect(isLongRunningPath("copilot/chat")).toBe(true);
    // 问问我的收藏：只有 POST /api/ask（SSE 问答）走 120 秒 LLM 预算，留在默认 30 秒里会被代理 504 掐断；
    // GET /api/ask/status 是快接口，走默认 30 秒
    expect(isLongRunningPath(["ask"])).toBe(true);
    expect(isLongRunningPath(["ask"], "POST")).toBe(true);
    expect(isLongRunningPath(["ask"], "GET")).toBe(false);
    expect(isLongRunningPath(["ask", "status"])).toBe(false);
    expect(isLongRunningPath(["ask", "status"], "GET")).toBe(false);
    expect(isLongRunningPath(["ask", "status"], "POST")).toBe(false);
    expect(isLongRunningPath(["plugins", "web-mcp", "ai-audit"])).toBe(true);
    expect(isLongRunningPath(["plugins", "pre-audit"])).toBe(true);
    expect(isLongRunningPath(["plugins", "check-urls"])).toBe(true);
    expect(isLongRunningPath(["user", "ai", "plugin", "generate"])).toBe(true);
    expect(isLongRunningPath(["sites", "auto"])).toBe(true);
    expect(isLongRunningPath(["enrich"])).toBe(true);

    // 全库读写：实测 1 万站点恢复 7.4 秒，5 万条外推约 37 秒，超过默认 30 秒。
    // 超时的后果是「假失败」——代理 504 但中枢已提交事务。
    expect(isLongRunningPath(["backup", "restore"])).toBe(true);
    expect(isLongRunningPath(["backup", "export"])).toBe(true);
    expect(isLongRunningPath(["me", "import"])).toBe(true);
    expect(isLongRunningPath(["me", "export"])).toBe(true);
    expect(isLongRunningPath(["sites", "batch"])).toBe(true);

    // 站点 AI 透视：中枢实测 60 秒才回（大模型打不通也要等降级链路跑完），
    // 留在默认 30 秒里就是「每次必 504」——弹窗拿到的永远是超时而不是降级内容。
    expect(isLongRunningPath(["sites", "05a9866c-846d-42d1-8de9-c9da0c69f2ae", "radar"])).toBe(true);
    // 视觉生成：单次 30 秒上限，密钥池 4 把逐个重试 → 最坏 120 秒
    expect(isLongRunningPath(["sites", "05a9866c-846d-42d1-8de9-c9da0c69f2ae", "visual"])).toBe(true);
    // 同一根下的普通站点子资源不跟着放宽
    expect(isLongRunningPath(["sites", "05a9866c-846d-42d1-8de9-c9da0c69f2ae", "health-history"])).toBe(false);

    // 单词里含 "ai" 的普通端点不再被放宽（detail / validate 都是这类）
    expect(isLongRunningPath(["sites", "detail"])).toBe(false);
    expect(isLongRunningPath(["plugins", "validate"])).toBe(false);
    expect(isLongRunningPath(["plugins", "web-mcp", "audit"])).toBe(false);
    expect(isLongRunningPath(["search"])).toBe(false);
    // me 根下只有 import/export 放宽，其余仍是 30 秒
    expect(isLongRunningPath(["me", "settings"])).toBe(false);
    expect(isLongRunningPath(["me"])).toBe(false);
    expect(isLongRunningPath([])).toBe(false);
  });

  it("copilot 对话拿到大模型上限，普通查询保持 30 秒", () => {
    expect(upstreamTimeoutMs(undefined, ["copilot", "chat"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs(undefined, ["sites", "x", "radar"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs(undefined, ["sites", "detail"])).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    // 问答 POST 走 120 秒，状态接口 GET 走默认 30 秒（不传 method 时只按路径收窄）
    expect(upstreamTimeoutMs(undefined, ["ask"], "POST")).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs(undefined, ["ask"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs(undefined, ["ask", "status"], "GET")).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs(undefined, ["ask", "status"])).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    // 两档独立（hub 韧性 F1）：HUB 显式值只管默认档，不得杀死长耗时档。
    // docker-compose 曾默认注入 NAVHUB_HUB_TIMEOUT_MS=30000，
    // 旧逻辑下 copilot/backup 等 120 秒档在 docker 部署恒被 30 秒掐断。
    expect(upstreamTimeoutMs("8000", ["copilot", "chat"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs("30000", ["backup", "export"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs("8000", ["sites", "detail"])).toBe(8000);
    // 长耗时档只看 NAVHUB_AI_TIMEOUT_MS；非法值回落 120 秒默认
    const prevAi = process.env.NAVHUB_AI_TIMEOUT_MS;
    try {
      process.env.NAVHUB_AI_TIMEOUT_MS = "45000";
      expect(upstreamTimeoutMs("8000", ["copilot", "chat"])).toBe(45000);
      expect(upstreamTimeoutMs(undefined, ["sites", "detail"])).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
      process.env.NAVHUB_AI_TIMEOUT_MS = "abc";
      expect(upstreamTimeoutMs(undefined, ["copilot", "chat"])).toBe(DEFAULT_AI_UPSTREAM_TIMEOUT_MS);
    } finally {
      if (prevAi === undefined) delete process.env.NAVHUB_AI_TIMEOUT_MS;
      else process.env.NAVHUB_AI_TIMEOUT_MS = prevAi;
    }
  });

  it("代理把超时与连不上分开回报（前端据此说人话）", () => {
    const route = readFileSync(resolve(ROOT, "src/app/api/hub/[...path]/route.ts"), "utf8");
    expect(route).toContain("hub_upstream_timeout");
    expect(route).toContain("hub_upstream_unavailable");
    expect(route).toContain("retryable: true");
    // 超时要报出真实等待秒数，不能只说「无响应」
    expect(route).toMatch(/代理等待 \$\{Math\.round\(timeoutMs \/ 1000\)\} 秒/);
  });
});

describe("createDeadline", () => {
  it("aborts once the deadline passes", () => {
    vi.useFakeTimers();
    const deadline = createDeadline(1000);

    expect(deadline.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1001);
    expect(deadline.signal.aborted).toBe(true);
    deadline.clear();
  });

  it("never aborts after clear (this is what keeps SSE streams alive)", () => {
    vi.useFakeTimers();
    const deadline = createDeadline(1000);

    deadline.clear();
    vi.advanceTimersByTime(60_000);
    expect(deadline.signal.aborted).toBe(false);
  });
});

describe("isStreamingContentType", () => {
  it("detects SSE even with a charset suffix", () => {
    expect(isStreamingContentType("text/event-stream")).toBe(true);
    expect(isStreamingContentType("text/event-stream; charset=utf-8")).toBe(true);
  });

  it("does not treat plain JSON as streamable", () => {
    expect(isStreamingContentType("application/json")).toBe(false);
    expect(isStreamingContentType(null)).toBe(false);
    expect(isStreamingContentType(undefined)).toBe(false);
  });
});

describe("isTextContentType", () => {
  it("treats JSON/text/xml/script payloads as text", () => {
    for (const ct of [
      "application/json",
      "application/json; charset=utf-8",
      "text/plain",
      "text/html; charset=utf-8",
      "application/xml",
      "application/javascript",
      "application/x-www-form-urlencoded",
    ]) {
      expect(isTextContentType(ct), ct).toBe(true);
    }
  });

  it("treats images, fonts and octet streams as binary", () => {
    for (const ct of ["image/png", "font/woff2", "application/octet-stream", "application/zip"]) {
      expect(isTextContentType(ct), ct).toBe(false);
    }
    expect(isTextContentType(undefined)).toBe(false);
  });
});

describe("isNullBodyStatus", () => {
  it("flags the statuses that must not carry a body", () => {
    expect(isNullBodyStatus(304)).toBe(true);
    expect(isNullBodyStatus(204)).toBe(true);
    expect(isNullBodyStatus(205)).toBe(true);
  });

  it("keeps normal statuses body-bearing", () => {
    for (const status of [200, 201, 400, 404, 500, 502, 504]) {
      expect(isNullBodyStatus(status), String(status)).toBe(false);
    }
  });
});

describe("pickResponseHeaders", () => {
  it("forwards the cache semantics the hub declares", () => {
    const upstream = new Headers({
      "content-type": "application/json",
      "cache-control": "private, max-age=60",
      etag: 'W/"abc"',
      vary: "Accept-Encoding",
    });

    expect(pickResponseHeaders(upstream)).toEqual({
      "content-type": "application/json",
      "cache-control": "private, max-age=60",
      etag: 'W/"abc"',
      vary: "Accept-Encoding",
    });
  });

  it("defaults to no-store when the hub sends no cache policy", () => {
    const headers = pickResponseHeaders(new Headers({ "content-type": "application/json" }));
    expect(headers["cache-control"]).toBe(DEFAULT_RESPONSE_CACHE_CONTROL);
  });

  it("never leaks non-allowlisted upstream headers (e.g. cookies)", () => {
    const upstream = new Headers({
      "content-type": "application/json",
      "set-cookie": "session=secret",
      "x-internal-debug": "1",
    });

    const headers = pickResponseHeaders(upstream);
    expect(Object.keys(headers).sort()).toEqual(["cache-control", "content-type"]);
    expect(headers["set-cookie"]).toBeUndefined();
  });

  it("forwards If-None-Match so the hub can answer 304", () => {
    expect(FORWARD_REQUEST_HEADERS).toContain("if-none-match");
  });

  it("forwards terminal identity headers so header-only publish/install calls keep ownership", () => {
    for (const header of ["x-navhub-user-id", "x-user-id", "x-navhub-anon-id", "x-anon-id"]) {
      expect(FORWARD_REQUEST_HEADERS).toContain(header);
    }
  });

  // 2026-12-20 P1：中枢 429 的 Retry-After / x-ratelimit-* 与每响应的
  // x-request-id 此前被白名单丢弃——客户端拿到 429 不知道等多久，
  // 报错也拿不到能与中枢日志对账的请求 id。退避/关联/下载文件名头须透传。
  it("forwards backoff, correlation and download headers from the hub", () => {
    const upstream = new Headers({
      "content-type": "application/json",
      "retry-after": "42",
      "x-request-id": "req-abc-123",
      "x-ratelimit-limit": "60",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "42",
      "content-disposition": 'attachment; filename="navhub-export.json"',
    });

    const headers = pickResponseHeaders(upstream);
    expect(headers["retry-after"]).toBe("42");
    expect(headers["x-request-id"]).toBe("req-abc-123");
    expect(headers["x-ratelimit-limit"]).toBe("60");
    expect(headers["x-ratelimit-remaining"]).toBe("0");
    expect(headers["x-ratelimit-reset"]).toBe("42");
    expect(headers["content-disposition"]).toBe('attachment; filename="navhub-export.json"');
  });

  it("forwards client correlation headers so hub logs join the client trace", () => {
    for (const header of ["x-request-id", "traceparent"]) {
      expect(FORWARD_REQUEST_HEADERS).toContain(header);
    }
  });
});

describe("sanitizeForwardedFor", () => {
  it("keeps well-formed IPv4 / IPv4:port / bare IPv6 / unknown", () => {
    expect(sanitizeForwardedFor("1.2.3.4")).toBe("1.2.3.4");
    expect(sanitizeForwardedFor("1.2.3.4, 5.6.7.8")).toBe("1.2.3.4, 5.6.7.8");
    expect(sanitizeForwardedFor("1.2.3.4:5678")).toBe("1.2.3.4");
    expect(sanitizeForwardedFor("2001:db8::1")).toBe("2001:db8::1");
    expect(sanitizeForwardedFor("unknown")).toBe("unknown");
  });

  it("drops junk entries but keeps valid ones (no log garbage / header bloat)", () => {
    expect(sanitizeForwardedFor("1.2.3.4, evil, <script>x</script>, 5.6.7.8")).toBe(
      "1.2.3.4, 5.6.7.8",
    );
    expect(sanitizeForwardedFor("evil")).toBeNull();
    expect(sanitizeForwardedFor("[2001:db8::1]:443")).toBeNull();
    expect(sanitizeForwardedFor("")).toBeNull();
    expect(sanitizeForwardedFor(null)).toBeNull();
    expect(sanitizeForwardedFor(undefined)).toBeNull();
  });

  it("caps the entry count", () => {
    const raw = Array.from({ length: 50 }, (_, i) => `10.0.0.${i}`).join(", ");
    const out = sanitizeForwardedFor(raw) ?? "";
    expect(out.split(", ")).toHaveLength(MAX_FORWARDED_FOR_ENTRIES);
  });

  it("is honest about the limit: a forged-but-valid address still passes", () => {
    // 这是**已知边界**：格式过滤挡不住伪造。防伪造要靠前置反代覆写该头，
    // 并在中枢按跳数配置 NAVHUB_TRUST_PROXY（见 docs/security-notes.md）。
    expect(sanitizeForwardedFor("9.9.9.9")).toBe("9.9.9.9");
  });

  it("the proxy route actually uses it (not a raw passthrough)", () => {
    const src = readFileSync(resolve(ROOT, "src/app/api/hub/[...path]/route.ts"), "utf8");
    expect(src).toContain("sanitizeForwardedFor(request.headers.get('x-forwarded-for'))");
  });
});
