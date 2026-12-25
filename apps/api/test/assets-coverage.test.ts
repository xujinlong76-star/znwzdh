/**
 * 图标代理（`GET /api/assets/icon`）覆盖率补测：磁盘缓存 / DNS 防线 / 成功抓取 / 格式矩阵。
 *
 * 背景：覆盖率门禁 run 47723867390（2026-12-07）报 assets.ts 仅 lines 58.87%
 * （floor 73%）、functions 60%（floor 85.71%）。既有 assets-icon-fallback.test.ts
 * 只锁了兜底 SVG / 内存缓存 / 400 三条路径；本文件补其余分支：磁盘命中与
 * 协商缓存、DNS 拦截/失败、成功抓取落盘、全部 magic bytes 格式、MIME 白名单
 * 拒绝、3xx、SsrfBlockedError、并发上限。DNS 与出站全部由桩接管，不出门。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

type DnsMode = "public" | "blocked" | "throw";
type FetchMode =
  | "not-found"
  | "png"
  | "jpeg"
  | "webp"
  | "gif"
  | "avif"
  | "x-icon"
  | "svg-mime"
  | "html-mime"
  | "redirect"
  | "throw-ssrf"
  | "slow";

// hoisted：mock 工厂比正文先求值，控制对象必须先于 import 图存在
const dnsControl = vi.hoisted(() => ({ mode: "public" as DnsMode, calls: [] as string[] }));
const fetchControl = vi.hoisted(() => ({
  mode: "not-found" as FetchMode,
  calls: [] as string[],
  gate: null as Promise<void> | null,
}));

vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...actual,
    lookup: async (hostname: string) => {
      dnsControl.calls.push(hostname);
      if (dnsControl.mode === "throw") throw new Error("getaddrinfo ENOTFOUND");
      if (dnsControl.mode === "blocked") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
  };
});

const FORMAT_BYTES: Record<string, { mime: string; bytes: number[] }> = {
  png: { mime: "image/png", bytes: [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0] },
  jpeg: { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46] },
  webp: { mime: "image/webp", bytes: [...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")] },
  gif: { mime: "image/gif", bytes: [...Buffer.from("GIF89a"), 0, 0, 0, 0] },
  avif: { mime: "image/avif", bytes: [0, 0, 0, 0, ...Buffer.from("ftyp"), ...Buffer.from("avif")] },
  "x-icon": { mime: "image/x-icon", bytes: [0, 0, 1, 0, 1, 0, 0, 0] },
};

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    safeFetch: async (rawUrl: string) => {
      fetchControl.calls.push(rawUrl);
      const mode = fetchControl.mode;
      if (mode === "slow" && fetchControl.gate) await fetchControl.gate;
      if (mode === "throw-ssrf") throw new actual.SsrfBlockedError("blocked", "blocked-ip");
      if (mode === "redirect") {
        return { ok: false, status: 302, headers: new Headers({ location: "https://elsewhere.example/" }), body: new Uint8Array(), finalUrl: rawUrl, pinnedIp: null, redirects: [] };
      }
      if (mode === "svg-mime" || mode === "html-mime") {
        const mime = mode === "svg-mime" ? "image/svg+xml" : "text/html";
        return { ok: true, status: 200, headers: new Headers({ "content-type": mime }), body: new Uint8Array(Buffer.from("<svg></svg>")), finalUrl: rawUrl, pinnedIp: null, redirects: [] };
      }
      const spec = FORMAT_BYTES[mode];
      if (spec) {
        return { ok: true, status: 200, headers: new Headers({ "content-type": spec.mime }), body: new Uint8Array(spec.bytes), finalUrl: rawUrl, pinnedIp: null, redirects: [] };
      }
      return { ok: false, status: 404, headers: new Headers(), body: new Uint8Array(), finalUrl: rawUrl, pinnedIp: null, redirects: [] };
    },
  };
});

const dir = mkdtempSync(join(tmpdir(), "navhub-icon-coverage-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
// 本轮写过磁盘缓存的主机哈希（清理用）
const seededHashes: string[] = [];

function hostHash(hostname: string): string {
  return createHash("md5").update(hostname).digest("hex").slice(0, 16);
}

// 与路由源码完全相同的 CACHE_DIR 口径（assets.ts）
function cacheDir(): string {
  return existsSync(join(process.cwd(), "package.json")) &&
    existsSync(join(process.cwd(), "..", "..", "package.json"))
    ? resolve(process.cwd(), "..", "..", ".cache", "icons")
    : resolve(process.cwd(), ".cache", "icons");
}

function uniqueHost(tag: string): string {
  return `${tag}-${Math.random().toString(36).slice(2, 8)}.example.com`;
}

function icon(target: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url: `/api/assets/icon?url=${encodeURIComponent(target)}`, headers });
}

function seedDiskCache(hostname: string, contentType: string, body: Buffer, etag: string): void {
  const hash = hostHash(hostname);
  const d = cacheDir();
  mkdirSync(d, { recursive: true });
  // updatedAt 必填：无时刻的历史 meta 按过期处理（isFreshIconCache），种子须是新鲜条目
  writeFileSync(join(d, `${hash}.json`), JSON.stringify({ contentType, etag, updatedAt: Date.now() }));
  writeFileSync(join(d, `${hash}.bin`), body);
  seededHashes.push(hash);
}

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://icon-stub.test/v1", apiKey: "test-key", model: "icon-test-model", timeoutMs: 3000 },
      fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
      sqlitePath: join(dir, "icon.db"),
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  vi.resetModules();
  await app.close();
  await ctx.close();
  for (const hash of seededHashes) {
    for (const ext of ["json", "bin"]) {
      try { unlinkSync(join(cacheDir(), `${hash}.${ext}`)); } catch { /* 已不存在或从未落盘 */ }
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/assets/icon 覆盖率补测：DNS 防线", () => {
  it("解析到内网地址时直接回 SVG 兜底，不出站探测", async () => {
    dnsControl.mode = "blocked";
    fetchControl.mode = "not-found";
    const before = fetchControl.calls.length;
    const host = uniqueHost("blocked");
    const res = await icon(`https://${host}`);
    dnsControl.mode = "public";
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    // 2026-12-12 深审后：handler 显式 Cache-Control 不再被 onSend 钩子
    // 覆盖（此前断言 no-store 锁定的是覆盖缺陷本身）；内网拦截兜底 1 天。
    expect(res.headers["cache-control"]).toBe("public, max-age=86400");
    expect(fetchControl.calls).toHaveLength(before);
  });

  it("DNS 解析失败时回 SVG 兜底，不出站探测", async () => {
    dnsControl.mode = "throw";
    fetchControl.mode = "not-found";
    const before = fetchControl.calls.length;
    const host = uniqueHost("dnsfail");
    const res = await icon(`https://${host}`);
    dnsControl.mode = "public";
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    expect(fetchControl.calls).toHaveLength(before);
  });

  it("domain 参数与 title 首字母：monogram 取 title 首字", async () => {
    dnsControl.mode = "throw";
    const host = uniqueHost("titletest");
    const res = await app.inject({ method: "GET", url: `/api/assets/icon?domain=${encodeURIComponent(host)}&title=Zebra` });
    dnsControl.mode = "public";
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(">Z</text>");
  });
});

describe("GET /api/assets/icon 覆盖率补测：成功抓取与格式矩阵", () => {
  it.each([
    ["png", "image/png"],
    ["jpeg", "image/jpeg"],
    ["webp", "image/webp"],
    ["gif", "image/gif"],
    ["avif", "image/avif"],
    ["x-icon", "image/x-icon"],
  ])("上游返回 %s 且 magic bytes 一致时 200 回显位图", async (format, mime) => {
    fetchControl.mode = format as FetchMode;
    const host = uniqueHost(`fmt-${format}`);
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain(mime);
    expect(String(res.headers["etag"])).toMatch(/^W\/"/);
    // 抓到的位图进了内存缓存：第二次不再出站
    const callsAfterFirst = fetchControl.calls.length;
    const second = await icon(`https://${host}`);
    expect(second.statusCode).toBe(200);
    expect(fetchControl.calls).toHaveLength(callsAfterFirst);
  });

  it("上游 MIME 不在白名单（svg/html）时丢弃并走 SVG 兜底", async () => {
    for (const mode of ["svg-mime", "html-mime"] as const) {
      fetchControl.mode = mode;
      const host = uniqueHost(`badmime-${mode}`);
      const res = await icon(`https://${host}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("image/svg+xml");
      expect(String(res.headers["etag"])).toMatch(/^W\/"svg_/);
    }
  });

  it("上游 3xx 时不跟随本站逻辑、直接走 SVG 兜底", async () => {
    fetchControl.mode = "redirect";
    const host = uniqueHost("redirect");
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
  });

  it("safeFetch 抛 SsrfBlockedError 时换候选、最终走 SVG 兜底", async () => {
    fetchControl.mode = "throw-ssrf";
    const before = fetchControl.calls.length;
    const host = uniqueHost("ssrfblock");
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    // https/http 两个候选都走了防线（第二个在第一个抛错后 break，实际为 1 次）
    expect(fetchControl.calls.length - before).toBeGreaterThanOrEqual(1);
  });

  it("并发上限：8 路在途抓取时第 9 路排队超时回极短缓存 SVG 兜底（不污染内存 1 小时）", async () => {
    fetchControl.mode = "slow";
    let release!: () => void;
    fetchControl.gate = new Promise<void>((r) => { release = r; });
    const hosts = Array.from({ length: 8 }, (_, i) => uniqueHost(`slow-${i}`));
    const pending = hosts.map((h) => icon(`https://${h}`));
    try {
      // 给 8 路时间走完 DNS 与磁盘 miss、卡在 safeFetch 门上
      await new Promise((r) => setTimeout(r, 200));
      const ninth = await icon(`https://${uniqueHost("ninth")}`);
      expect(ninth.statusCode).toBe(200);
      expect(ninth.headers["content-type"]).toContain("image/svg+xml");
      // 并发队列超时削峰只给 60s 短缓存（不写内存 1h，避免突发流量把可抓站锁成字母）
      expect(ninth.headers["cache-control"]).toBe("public, max-age=60");
    } finally {
      release();
      const results = await Promise.all(pending);
      expect(results.every((r) => r.statusCode === 200)).toBe(true);
      fetchControl.gate = null;
      fetchControl.mode = "not-found";
    }
  }, 15000);
});

describe("GET /api/assets/icon 覆盖率补测：磁盘缓存", () => {
  it("磁盘命中时直接回显位图且不再出站，If-None-Match 命中回 304", async () => {
    const host = uniqueHost("diskhit");
    const png = Buffer.from(FORMAT_BYTES.png!.bytes);
    seedDiskCache(host, "image/png", png, 'W/"seed-disk-hit"');
    fetchControl.mode = "not-found";
    const before = fetchControl.calls.length;
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
    expect(res.headers["etag"]).toBe('W/"seed-disk-hit"');
    expect(fetchControl.calls).toHaveLength(before);
    const negotiated = await icon(`https://${host}`, { "if-none-match": 'W/"seed-disk-hit"' });
    expect(negotiated.statusCode).toBe(304);
  });

  it("磁盘缓存 MIME 不在白名单时当未命中，继续走抓取", async () => {
    const host = uniqueHost("diskbadmime");
    seedDiskCache(host, "image/svg+xml", Buffer.from("<svg></svg>"), 'W/"seed-svg"');
    fetchControl.mode = "not-found";
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    // 非法磁盘条目绝不被原样回显：回的是兜底 SVG（etag 为 svg_ 前缀），不是种子 etag。
    // 不断言 safeFetch 调用次数：vitest isolate:false 下模块 mock 跨文件泄漏，
    // 调用计数在 CI 分片里不可靠（见 ssrf-dns-resolver.test.ts 头注释）。
    expect(res.headers["etag"]).not.toBe('W/"seed-svg"');
  });

  it("磁盘缓存 magic bytes 与声明不符时当未命中，继续走抓取", async () => {
    const host = uniqueHost("diskmismatch");
    // 声明 image/png，实际是 JPEG 字节
    seedDiskCache(host, "image/png", Buffer.from(FORMAT_BYTES.jpeg!.bytes), 'W/"seed-mismatch"');
    fetchControl.mode = "not-found";
    const res = await icon(`https://${host}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    // magic 不符的磁盘条目同样绝不被回显（不是种子 etag）；调用次数不断言，原因同上。
    expect(res.headers["etag"]).not.toBe('W/"seed-mismatch"');
  });
});
