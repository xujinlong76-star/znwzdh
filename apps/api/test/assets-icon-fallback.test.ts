/**
 * 图标代理（`GET /api/assets/icon`）的兜底与内存缓存测试。
 *
 * 这个路由是浏览器控制台那一串 favicon 404 的服务端一侧：前端取的是
 * `/api/hub/assets/icon?url=…`，最终落到这里。锁三件事：
 *  1. 远端探不到图标时返回**确定性 SVG 兜底**而不是 404——404 就意味着前端
 *     `<img>` 报错，这条路径必须是 200；
 *  2. 兜底结果进内存缓存：同一主机第二次请求不再解析域名、也不再出站探测
 *     （桩计数是唯一硬证据），否则每个站点的头像都要重走一遍探测；
 *  3. ETag 协商：带 If-None-Match 命中就回 304，不重复传图。
 * DNS 与网络全部由桩接管，测试不出门。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { ICON_CACHE_TTL_MS, ICON_FALLBACK_TTL_MS, isFreshIconCache } from "../src/routes/assets.ts";

// hoisted：mock 工厂比本文件正文先求值，计数器必须先于 import 图存在
const probeLog = vi.hoisted(() => ({ dns: [] as string[], outbound: [] as string[] }));

// 域名解析桩固定返回一个公网地址，让流程走到「解析成功但图标探不到」那条分支：
// 解析失败或命中私网时路由直接回兜底 SVG 且不写内存缓存，就测不到本次要锁的路径。
vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...actual,
    lookup: async (hostname: string) => {
      probeLog.dns.push(hostname);
      return [{ address: "93.184.216.34", family: 4 }];
    },
  };
});

/**
 * 出站收口到 safeFetch 后，它走 node:http/https 的连接级 IP 钉扎
 * （实测 Node 的 fetch 静默忽略 connect.lookup，那层"钉扎"是假的），
 * 因此不再经过本文件 stub 的全局 fetch：真实网络会被打出去，桩计数为空。
 * 本测试只锁图标路由的兜底 / 缓存 / ETag 业务语义，SSRF 五道防线由
 * ssrf-* 系列测试单独覆盖，所以在测试边界把 safeFetch 桥接回全局 fetch 桩，
 * 保持「DNS 与网络全部由桩接管，测试不出门」。
 */
vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    safeFetch: async (
      rawUrl: string,
      options: { headers?: Record<string, string>; maxBytes?: number; truncateOnLimit?: boolean } = {},
    ) => {
      const res = await fetch(rawUrl, { headers: options.headers });
      let body = new Uint8Array(await res.arrayBuffer());
      // 复刻生产 safeFetch 的体积语义（packages/ai/src/ssrf.ts）：超 maxBytes
      // 默认抛 body_too_large，只有 truncateOnLimit:true 才返回截断体。
      // 桩此前忽略这两项，#1362 首页抓取漏传 truncateOnLimit 在测试里假绿、
      // 生产首页 HTML >256KB 时二阶段声明解析整段被吞（107 站零修复）。
      if (options.maxBytes !== undefined && body.byteLength > options.maxBytes) {
        if (!options.truncateOnLimit) throw new Error("body_too_large");
        body = body.slice(0, options.maxBytes);
      }
      return {
        ok: res.ok,
        status: res.status,
        headers: res.headers,
        body,
        finalUrl: rawUrl,
        pinnedIp: null,
        redirects: [],
      };
    },
  };
});

const dir = mkdtempSync(join(tmpdir(), "navhub-icon-cache-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function icon(target: string, headers?: Record<string, string>) {
  return app.inject({
    method: "GET",
    url: `/api/assets/icon?url=${encodeURIComponent(target)}`,
    headers,
  });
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

  // 所有探测都失败 → 走确定性 SVG 兜底
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL) => {
      probeLog.outbound.push(String(input));
      // R60：magic 与声明不符的上游响应（PNG 字节却声明 image/jpeg）——
      // 路由必须丢弃并走 SVG 兜底，不得把上游字节原样缓存/回显。
      if (String(input).includes("mismatch.test")) {
        return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]), {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      const url = new URL(String(input));
      const png = () =>
        new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]), {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      const makeIco16 = () => {
        // 最小合法 ICO 头：reserved=0, type=1, count=1, entry(w=16, h=16)
        const b = new Uint8Array(22);
        b[2] = 1;
        b[4] = 1;
        b[6] = 16;
        b[7] = 16;
        return new Response(b, { status: 200, headers: { "content-type": "image/x-icon" } });
      };
      // 并发突发队列测试（12 个不同主机 > 上限 8）：微延迟模拟慢站，全部应拿到真 PNG 而非第 9..12 落字母 SVG
      if (url.hostname.includes("burst-")) {
        await new Promise((r) => setTimeout(r, 40));
        if (url.pathname === "/favicon.png") return png();
        return new Response("not found", { status: 404 });
      }
      // 同域 singleflight：5 个并发请求共享一次上游探测
      if (url.hostname.includes("singleflight-")) {
        await new Promise((r) => setTimeout(r, 40));
        if (url.pathname === "/favicon.png") return png();
        return new Response("not found", { status: 404 });
      }
      // 17173 形态：/favicon.ico 仅 16x16，/apple-touch-icon.png 是高清 PNG -> 优先升高清
      if (url.hostname.includes("tiny-hd-")) {
        if (url.pathname === "/favicon.ico") return makeIco16();
        if (url.pathname === "/apple-touch-icon.png") return png();
        return new Response("not found", { status: 404 });
      }
      // 仅 16x16 ICO 且无高清候选 -> 保留真实 16x16 ICO，绝不掉回字母 SVG
      if (url.hostname.includes("tiny-only-")) {
        if (url.pathname === "/favicon.ico") return makeIco16();
        return new Response("not found", { status: 404 });
      }
      // apex 全 404 但 www. 主机有真实图标（剥 www 导致误丢）
      if (url.hostname.includes("www-only-")) {
        if (url.hostname.startsWith("www.") && url.pathname === "/favicon.png") return png();
        return new Response("not found", { status: 404 });
      }
      // 大首页站：根候选全 404，声明图标在 <head>，但首页 HTML >256KB。
      if (url.hostname.includes("big-home")) {
        if (url.pathname === "/declared.png") return png();
        if (url.pathname === "/") {
          const html = `<html><head><link rel="apple-touch-icon" href="/declared.png"></head><body>${"x".repeat(300 * 1024)}</body></html>`;
          return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
        }
        return new Response("not found", { status: 404 });
      }
      // 软 404 首候选站：声明列表第一个回 200 text/html，第二个才是真 PNG。
      if (url.hostname.includes("soft-first")) {
        if (url.pathname === "/real.png") return png();
        if (url.pathname === "/soft.png") {
          return new Response("<html>soft 404</html>", { status: 200, headers: { "content-type": "text/html" } });
        }
        if (url.pathname === "/") {
          const html = `<html><head><link rel="icon" href="/soft.png"><link rel="icon" href="/real.png"></head></html>`;
          return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
        }
        return new Response("not found", { status: 404 });
      }
      return new Response("not found", { status: 404 });
    },
  );
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

// 跨模块 mock 的兜底：isolate:false 下同 worker 的后续文件会拿到这个假 dns/promises
afterAll(() => {
  vi.resetModules();
});

describe("GET /api/assets/icon 兜底路径", () => {
  it("探测不到图标时返回 200 的 SVG 兜底，且第二次直接命中内存缓存", async () => {
    // 独占一个主机：内存缓存活在整个进程里，共用的话后一个用例会读到前一个的条目
    const host = `icon-fallback-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const first = await icon(`https://${host}`);

    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["content-type"]).toContain("image/svg+xml");
    // 兜底字母图只许缓存 1 小时：7 天强缓存会挡住站点后补的真实 favicon
    expect(first.headers["cache-control"]).toContain("max-age=3600");
    expect(first.headers["content-security-policy"]).toContain("sandbox");
    expect(first.headers["x-content-type-options"]).toBe("nosniff");
    expect(first.body.trim()).toMatch(/^<svg/);
    // 出站收口到 safeFetch 后，前置 dns.lookup 之外每个探测 URL 还会各走一次
    // 权威层的 resolveAndCheck（连接级 IP 钉扎），解析次数不再是 1。这里只锁
    // 「所有解析都指向目标主机、没被重定向带到别处」，次数交给基线比较。
    expect(probeLog.dns.length).toBeGreaterThanOrEqual(1);
    expect(new Set(probeLog.dns)).toEqual(new Set([host]));
    // 根路径候选 + 首页声明图标探测（2026-12-23 补 107 字母站）
    expect(probeLog.outbound).toEqual([
      `https://${host}/favicon.ico`,
      `https://${host}/apple-touch-icon.png`,
      `https://${host}/favicon.png`,
      `http://${host}/favicon.ico`,
      `https://${host}/`,
    ]);

    const etag = String(first.headers["etag"]);
    expect(etag).toMatch(/^W\/"svg_/);

    // 首轮计数器基线：缓存命中判据与具体解析次数解耦（迁移后次数会变）
    const dnsAfterFirst = probeLog.dns.length;
    const outboundAfterFirst = probeLog.outbound.length;

    const second = await icon(`https://${host}`);
    expect(second.statusCode).toBe(200);
    expect(second.headers["etag"]).toBe(etag);
    // 命中内存缓存的硬证据：两个计数器一个都没再涨
    expect(probeLog.dns).toHaveLength(dnsAfterFirst);
    expect(probeLog.outbound).toHaveLength(outboundAfterFirst);

    const negotiated = await icon(`https://${host}`, { "if-none-match": etag });
    expect(negotiated.statusCode).toBe(304);
  });

  it("R60：上游 Content-Type 与 magic bytes 不符时丢弃字节、走 SVG 兜底", async () => {
    // 独占主机，避免内存缓存把别的用例条目带进来
    const host = `mismatch-${Math.random().toString(36).slice(2, 8)}.test`;
    const res = await icon(`https://${host}/favicon.ico`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    expect(res.body.trim()).toMatch(/^<svg/);
    // 关键：回显的是本地生成的 SVG，不是上游那串 PNG 字节
    expect(res.body).not.toContain("PNG");
  });

  it("二阶段：首页 HTML >256KB 时截断解析声明图标，不整段吞掉（#1362 生产零修复根因）", async () => {
    const host = `big-home-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const res = await icon(`https://${host}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });

  it("二阶段：声明首候选软 404（200 text/html）时继续试下一个候选", async () => {
    const host = `soft-first-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const res = await icon(`https://${host}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });

  it("缺少 url/domain 参数时拒绝，不落到兜底 SVG", async () => {
    const res = await app.inject({ method: "GET", url: "/api/assets/icon" });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("url");
  });

  it("目标地址不合法时 400，而不是白跑一次探测", async () => {
    const before = probeLog.outbound.length;
    const res = await icon("http://");
    expect(res.statusCode).toBe(400);
    expect(probeLog.outbound).toHaveLength(before);
  });

  it("并发突发 >8（12 个未缓存主机）排队等候槽位，全部返回真位图而非掉字母 SVG", async () => {
    const stamp = Math.random().toString(36).slice(2, 7);
    const hosts = Array.from({ length: 12 }, (_, i) => `burst-${stamp}-${i}.example.com`);
    const results = await Promise.all(hosts.map((h) => icon(`https://${h}/`)));
    const svgs = results.filter((r) => String(r.headers["content-type"]).includes("svg"));
    expect(svgs).toHaveLength(0);
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toContain("image/png");
    }
  });

  it("同域并发 singleflight：5 次并发只做 1 轮上游探测", async () => {
    const host = `singleflight-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const before = probeLog.outbound.length;
    const results = await Promise.all(Array.from({ length: 5 }, () => icon(`https://${host}/`)));
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toContain("image/png");
    }
    const callsForHost = probeLog.outbound.slice(before).filter((u) => u.includes(host));
    expect(callsForHost).toEqual([
      `https://${host}/favicon.ico`,
      `https://${host}/apple-touch-icon.png`,
      `https://${host}/favicon.png`,
    ]);
  });

  it("16x16 低清 /favicon.ico 继续探高清 /apple-touch-icon.png，命中则升级高清 PNG（17173 形态）", async () => {
    const host = `tiny-hd-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const res = await icon(`https://${host}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });

  it("仅有 16x16 /favicon.ico 且无高清候选时保留真实 ICO，不掉回字母 SVG", async () => {
    const host = `tiny-only-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const res = await icon(`https://${host}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/x-icon");
  });

  it("请求带 www. 且剥掉后的 apex 全 404 时，回退探测 www. 主机", async () => {
    const host = `www-only-${Math.random().toString(36).slice(2, 8)}.example.com`;
    const res = await icon(`https://www.${host}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/png");
  });
});

describe("图标缓存新鲜期（2026-12-12 深审：此前 updatedAt 只写不读、永不过期）", () => {
  const now = 1_800_000_000_000;
  it("真实图标 7 天内新鲜、过期失效", () => {
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now - ICON_CACHE_TTL_MS + 1 }, now)).toBe(true);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: now - ICON_CACHE_TTL_MS }, now)).toBe(false);
  });
  it("字母 SVG 兜底只新鲜 1 小时，过期必须重新探测", () => {
    expect(isFreshIconCache({ contentType: "image/svg+xml", updatedAt: now - ICON_FALLBACK_TTL_MS + 1 }, now)).toBe(true);
    expect(isFreshIconCache({ contentType: "image/svg+xml", updatedAt: now - ICON_FALLBACK_TTL_MS }, now)).toBe(false);
  });
  it("历史磁盘 meta 无 updatedAt 一律按过期（重新抓取后迁移）", () => {
    expect(isFreshIconCache({ contentType: "image/png" }, now)).toBe(false);
    expect(isFreshIconCache({ contentType: "image/png", updatedAt: "x" }, now)).toBe(false);
  });
});
