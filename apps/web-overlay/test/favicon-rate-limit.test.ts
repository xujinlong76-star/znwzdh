import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFaviconRateLimiter, faviconClientKey } from "@/lib/favicon-rate-limit";

/**
 * favicon 代取端点限流守卫（2026-12-31）。
 *
 * 背景：/api/favicon 与 /api/favicon-im 公开无鉴权、无服务端缓存，
 * 每请求真打上游（8s/2MB），换子域名即可无限放大。锁的不变量：
 *   1. 单 IP 超限被拦、窗口过期恢复、不同 IP 互不影响；
 *   2. 全局超限被拦（防多 IP 分散打满源站）；
 *   3. 客户端标识优先 x-real-ip，XFF 取末段防伪造；
 *   4. 两路由都在打上游前检查限流、超限回 429 不打上游。
 */

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  return readFileSync(resolve(HERE, "..", rel), "utf8");
}

describe("favicon 限流器", () => {
  it("单 IP 超限被拦，窗口过期恢复", () => {
    const limiter = createFaviconRateLimiter({ perIpMax: 3, globalMax: 100, windowMs: 60_000 });
    expect(limiter.check("1.1.1.1", 0)).toBe(false);
    expect(limiter.check("1.1.1.1", 1)).toBe(false);
    expect(limiter.check("1.1.1.1", 2)).toBe(false);
    expect(limiter.check("1.1.1.1", 3)).toBe(true);
    expect(limiter.check("1.1.1.1", 60_000)).toBe(false);
  });

  it("不同 IP 互不影响，全局超限被拦", () => {
    const limiter = createFaviconRateLimiter({ perIpMax: 100, globalMax: 3, windowMs: 60_000 });
    expect(limiter.check("1.1.1.1", 0)).toBe(false);
    expect(limiter.check("2.2.2.2", 1)).toBe(false);
    expect(limiter.check("3.3.3.3", 2)).toBe(false);
    expect(limiter.check("4.4.4.4", 3)).toBe(true);
  });

  it("客户端标识优先 x-real-ip，XFF 取末段", () => {
    const h1 = new Headers({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1, 2.2.2.2" });
    expect(faviconClientKey(h1)).toBe("9.9.9.9");
    const h2 = new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" });
    expect(faviconClientKey(h2)).toBe("2.2.2.2");
    expect(faviconClientKey(new Headers())).toBe("unknown");
  });

  it("两路由打上游前检查限流且超限回 429", () => {
    for (const rel of ["src/app/api/favicon/route.ts", "src/app/api/favicon-im/route.ts"]) {
      const src = overlayFile(rel);
      const checkAt = src.indexOf("faviconRateLimited(req.headers)");
      const fetchAt = src.indexOf("guardedFetch(");
      expect(checkAt, rel).toBeGreaterThan(-1);
      expect(fetchAt, rel).toBeGreaterThan(checkAt);
      expect(src, rel).toContain("status: 429");
    }
  });
});
