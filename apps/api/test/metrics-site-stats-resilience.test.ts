import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { recordHttpMetric } from "../src/metrics.ts";
import { buildServer } from "../src/server.ts";

const counts = { sites: 7, broken: 2, pending: 3, trashed: 1, categories: 4, tags: 5 };
const adminToken = "metrics-regression-local-only";
let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-metrics-sample-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    authRequired: true,
    adminToken,
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  }));
  app = await buildServer(ctx);
  await app.ready();
  recordHttpMetric("/metrics-fixture", "GET", 429, 1);
  recordHttpMetric("/metrics-fixture", "GET", 503, 2);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

function scrape() {
  return app.inject({
    method: "GET", url: "/api/metrics", headers: { authorization: "Bearer " + adminToken },
  });
}

function expectProcessCounters(text: string) {
  expect(text).toContain("navhub_up 1\n");
  expect(text).toMatch(/navhub_http_requests_total\{method="GET",route="\/metrics-fixture",status="429"\} [1-9]/);
  expect(text).toMatch(/navhub_http_requests_total\{method="GET",route="\/metrics-fixture",status="503"\} [1-9]/);
}

describe("Prometheus site statistics failure isolation", () => {
  it.each(["version", "counts"] as const)("cold %s failure keeps HTTP metrics without fabricated counts", async (path) => {
    if (path === "version") {
      vi.spyOn(ctx.repo, "readNavDataVersion").mockRejectedValue(new Error("fixture failed version read"));
    } else {
      vi.spyOn(ctx.repo, "stats").mockRejectedValue(new Error("fixture failed counts read"));
    }
    const response = await scrape();
    expect(response.statusCode).toBe(200);
    expect(String(response.headers["content-type"])).toMatch(/^text\/plain/);
    expectProcessCounters(response.body);
    expect(response.body).toContain("navhub_site_stats_readable 0\n");
    expect(response.body).not.toContain("navhub_sites{");
    expect(response.body).not.toMatch(/^navhub_(categories|tags)_total /m);
  });

  it.each(["version", "counts"] as const)("warm %s failure labels the old snapshot and then recovers", async (path) => {
    const version = vi.spyOn(ctx.repo, "readNavDataVersion").mockResolvedValue(1);
    const stats = vi.spyOn(ctx.repo, "stats").mockResolvedValue(counts);
    const initial = await scrape();
    expect(initial.statusCode).toBe(200);
    expect(initial.body).toContain('navhub_sites{status="active"} 7\n');
    if (path === "version") {
      version.mockRejectedValue(new Error("fixture failed version read"));
    } else {
      version.mockResolvedValue(2);
      stats.mockRejectedValue(new Error("fixture failed counts read"));
    }
    const degraded = await scrape();
    expect(degraded.statusCode).toBe(200);
    expectProcessCounters(degraded.body);
    expect(degraded.body).toContain("navhub_site_stats_readable 0\n");
    expect(degraded.body).toContain('navhub_sites{status="active"} 7\n');
    expect(degraded.body).toContain("navhub_categories_total 4\n");

    const clock = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(clock + 6_000);
    version.mockResolvedValue(3);
    stats.mockResolvedValue({ ...counts, sites: 0 });
    const recovered = await scrape();
    expect(recovered.body).toContain("navhub_site_stats_readable 1\n");
    expect(recovered.body).toContain('navhub_sites{status="active"} 0\n');
  });

  it("two scrapes share one pending site read without waiting on it indefinitely", async () => {
    let release!: (version: number) => void;
    let entered!: () => void;
    const pending = new Promise<number>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const version = vi.spyOn(ctx.repo, "readNavDataVersion").mockImplementation(() => {
      entered();
      return pending;
    });
    const finished: Awaited<ReturnType<typeof scrape>>[] = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = scrape().then((response) => { finished.push(response); });
    await started;
    const second = scrape().then((response) => { finished.push(response); });
    let beforeRelease: typeof finished;
    let callsBeforeRelease: number;
    try {
      await vi.advanceTimersByTimeAsync(1_000);
      beforeRelease = finished.slice();
      callsBeforeRelease = version.mock.calls.length;
    } finally {
      release(1);
      await Promise.all([first, second]);
    }
    expect(beforeRelease).toHaveLength(2);
    expect(callsBeforeRelease).toBe(1);
    for (const response of beforeRelease) {
      expect(response.statusCode).toBe(200);
      expectProcessCounters(response.body);
      expect(response.body).toContain("navhub_site_stats_readable 0\n");
    }
  });

  it("preserves 401 for anonymous scraping and keeps readiness independent", async () => {
    vi.spyOn(ctx.repo, "raw").mockRejectedValue(new Error("fixture DB disconnected"));
    const anonymous = await app.inject({ method: "GET", url: "/api/metrics" });
    expect(anonymous.statusCode).toBe(401);
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toMatchObject({ ok: false, db: { ok: false } });
  });
});
