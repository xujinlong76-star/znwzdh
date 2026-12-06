/**
 * 站点截图采集登记（U-5）仓储测试。
 *
 * 硬约束：
 *  - 失败只登记、绝不写 sites.screenshot_key（无图站保持真实占位）；
 *  - 已有真图时刷新失败保留旧图（status 保持 ok、key 不动）；
 *  - 到期口径：从未采过立即到期；失败按 6h×2^(n-1) 退避（上限 14 天）；
 *    成功截图 90 天后到期刷新；
 *  - purgeSite 物理删除站点时连带删登记行（不留孤儿）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  SCREENSHOT_BACKOFF_BASE_MS,
  SCREENSHOT_BACKOFF_MAX_MS,
  SCREENSHOT_TTL_MS,
  screenshotBackoffMs,
} from "../src/repository/screenshots.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3600 * 1000;

let dir: string;
let db: Db;
let repo: Repository;

async function seedSite(id: string, patch: { screenshotKey?: string | null; status?: string } = {}): Promise<void> {
  await repo.createSiteWithId({
    id,
    url: `https://${id}.example.com/`,
    title: `站点 ${id}`,
    categoryId: "cat-1",
    status: (patch.status as never) ?? "active",
  });
  if (patch.screenshotKey !== undefined) {
    await repo.updateSite(id, { screenshotKey: patch.screenshotKey });
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-screenshots-"));
  db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "test.db") });
  repo = new Repository(db);
  await repo.createCategory({ id: "cat-1", title: "测试分类" });
});

afterAll(async () => {
  await db.close?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("screenshotBackoffMs", () => {
  it("0 次失败不退避；之后 6h 起指数增长并封顶 14 天", () => {
    expect(screenshotBackoffMs(0)).toBe(0);
    expect(screenshotBackoffMs(1)).toBe(SCREENSHOT_BACKOFF_BASE_MS);
    expect(screenshotBackoffMs(2)).toBe(SCREENSHOT_BACKOFF_BASE_MS * 2);
    expect(screenshotBackoffMs(30)).toBe(SCREENSHOT_BACKOFF_MAX_MS);
  });
});

describe("截图采集登记", () => {
  it("成功登记后 updateSite 写 key 可回读；失败登记不写 key", async () => {
    await seedSite("ok-site");
    await repo.recordScreenshotSuccess("ok-site", {
      assetKey: "/api/hub/assets/screenshots/ok-site-abc12345.jpg",
      bytes: 42_000,
      width: 640,
      height: 400,
      now: NOW,
    });
    await repo.updateSite("ok-site", { screenshotKey: "/api/hub/assets/screenshots/ok-site-abc12345.jpg" });
    const ok = await repo.getSite("ok-site");
    expect(ok?.screenshotKey).toBe("/api/hub/assets/screenshots/ok-site-abc12345.jpg");
    const rec = await repo.getScreenshotCapture("ok-site");
    expect(rec?.status).toBe("ok");
    expect(rec?.failures).toBe(0);
    expect(rec?.capturedAt).toBe(NOW);

    await seedSite("fail-site");
    await repo.recordScreenshotFailure("fail-site", { error: "navigate timeout", now: NOW });
    const fail = await repo.getSite("fail-site");
    expect(fail?.screenshotKey ?? null).toBeNull();
    const frec = await repo.getScreenshotCapture("fail-site");
    expect(frec?.status).toBe("failed");
    expect(frec?.failures).toBe(1);
    expect(frec?.error).toContain("navigate timeout");
  });

  it("已有真图时刷新失败：key 保留、status 保持 ok、连续失败累加", async () => {
    await repo.recordScreenshotFailure("ok-site", { error: "refresh: connection reset", now: NOW + HOUR });
    const site = await repo.getSite("ok-site");
    expect(site?.screenshotKey).toBe("/api/hub/assets/screenshots/ok-site-abc12345.jpg");
    const rec = await repo.getScreenshotCapture("ok-site");
    expect(rec?.status).toBe("ok");
    expect(rec?.failures).toBe(1);
    expect(rec?.capturedAt).toBe(NOW);
    expect(rec?.attempts).toBe(2);
  });
});

describe("到期口径 listScreenshotDueSites", () => {
  it("从未采过立即到期；失败未过退避不到期；过期截图到期刷新；非 active 不到期", async () => {
    await seedSite("fresh-site");
    await seedSite("broken-site", { status: "broken" });
    // fail-site 在 NOW 失败 1 次：NOW+1h 时退避（6h）未过
    let due = await repo.listScreenshotDueSites({ limit: 50, now: NOW + HOUR });
    const ids = due.map((d) => d.id);
    expect(ids).toContain("fresh-site");
    expect(ids).not.toContain("fail-site");
    expect(ids).not.toContain("broken-site");
    expect(ids).not.toContain("ok-site");

    // NOW+7h：退避已过，fail-site 到期
    due = await repo.listScreenshotDueSites({ limit: 50, now: NOW + 7 * HOUR });
    expect(due.map((d) => d.id)).toContain("fail-site");

    // ok-site 截图在 NOW 采的：NOW+TTL+1h 到期刷新（其刷新失败退避 6h 早已过）
    due = await repo.listScreenshotDueSites({ limit: 50, now: NOW + SCREENSHOT_TTL_MS + HOUR });
    const okDue = due.find((d) => d.id === "ok-site");
    expect(okDue?.refresh).toBe(true);
  });

  it("stats 口径：active 总数 / 有图数 / 登记 ok 与 failed / 到期数", async () => {
    const stats = await repo.screenshotStats({ now: NOW + HOUR });
    expect(stats.activeSites).toBe(3); // ok-site / fail-site / fresh-site（broken 不算）
    expect(stats.withScreenshot).toBe(1);
    expect(stats.captureOk).toBe(1);
    expect(stats.captureFailed).toBe(1);
    expect(stats.dueNow).toBe(1); // 只有 fresh-site
  });
});

describe("purgeSite 连带清理", () => {
  it("物理删除站点后截图登记行一并删除", async () => {
    await repo.purgeSite("fail-site");
    expect(await repo.getScreenshotCapture("fail-site")).toBeNull();
    expect(await repo.getSite("fail-site")).toBeNull();
  });
});
