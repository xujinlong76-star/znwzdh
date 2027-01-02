import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkSearchRunbook } from "./lib/search-429-runbook.mjs";

const docUrl = new URL("../docs/ops/SEARCH-429-RUNBOOK.md", import.meta.url);
const read = (url: URL) => readFileSync(url, "utf8");

// Test the instructions operators actually receive. Never read a deployed configuration.
describe("M1-1 search 429 runbook", () => {
  it("ships the procedure together with the guard", () => {
    expect(existsSync(docUrl), "search runbook absent").toBe(true);
  });

  it("resolves the operator evidence links from docs/ops", () => {
    const ops = new URL("../docs/ops/SEARCH-429-RUNBOOK.md", import.meta.url);
    expect(existsSync(ops), "missing ops document").toBe(true);
    const links = [...read(ops).matchAll(/\]\((\.\.?\/[^)]+)\)/g)].map((m) => new URL(m[1], ops));
    const targets = new Set(links.map((link) => link.href));
    for (const path of [
      "apps/api/src/routes/search.ts", "apps/api/src/config.ts", "apps/api/src/server.ts",
      "apps/web-overlay/src/app/api/search/route.ts", "apps/web-overlay/src/lib/server/search.ts",
      "apps/api/src/jobs/tasks/crawl-fetch.task.ts", "apps/api/src/crawl/crawl-rate-limit.ts",
    ]) {
      expect(targets.has(new URL("../" + path, import.meta.url).href), path).toBe(true);
    }
    expect(links.every((link) => existsSync(link)), "missing local links").toBe(true);
  });

  it("tracks the live route definitions for both verbs instead of the global limit", () => {
    const source = read(new URL("../apps/api/src/routes/search.ts", import.meta.url));
    const text = read(docUrl);
    expect(checkSearchRunbook(text)).toEqual([]);
    for (const method of ["get", "post"]) {
      const route = source.match(new RegExp('app[.]' + method + String.raw`\s*\(\s*["']/api/search["']\s*,\s*\{[^;]*?rateLimit\s*:\s*\{([^}]+)\}`));
      if (!route) throw new Error("missing search route: " + method);
      const max = route[1].match(/\bmax\s*:\s*([0-9_]+)/)?.[1].replaceAll("_", "");
      expect(max).toBeDefined();
      expect(route[1]).toMatch(/timeWindow\s*:\s*["']1 minute["']/);
      const row = text.split(/\r?\n/).find((line) => line.includes(method.toUpperCase() + " /api/search") && line.startsWith("|"));
      expect(row?.split("|").slice(2, 4).map((cell) => cell.trim())).toEqual([max, "60"]);
    }
  });

  it.each([
    ["GET /api/search | 600 | 60", "GET /api/search | 300 | 60", "limits"],
    ["www.shanyanghu.com | 200 | 200", "www.shanyanghu.com | 200 | 429", "verification"],
    ["NAVHUB_TRUST_PROXY=<TRUSTED_PROXY_CIDRS>", "NAVHUB_TRUST_PROXY=1", "proxy"],
    ["https://www.shanyanghu.com", "https://www.58q8.com", "origins"],
    ["Retry-After", "removed-wait-header", "backoff"],
    ["loopback", "missing-alias", "topology"],
    ["upstream_status", "missing-status", "attribution"],
    ["HostRateLimiter", "removed-host-limiter", "crawler"],
    ["P95", "removed-percentile", "monitoring"],
    ["<PREVIOUS_REVISION>", "missing-revision", "rollback"],
  ])("rejects drift of %s without changing repository files", (from, to, reason) => {
    const text = read(docUrl);
    expect(text).toContain(from);
    expect(checkSearchRunbook(text.replaceAll(from, to))).toContain(reason);
  });
});
