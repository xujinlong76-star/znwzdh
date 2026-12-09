import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { parseSoduanjuSubject } from "../src/drama/soduanju.ts";
import { DRAMA_TRUSTED_HOSTS } from "../src/drama/trusted-hosts.ts";
import { refreshHotlistSource, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { HOTLIST_TRUSTED_HOSTS, hotlistSourceById } from "../src/hotlist/sources.ts";

const here = dirname(fileURLToPath(import.meta.url));
function fixtureBody(name: string): string {
  return readFileSync(join(here, "fixtures", "hotlist", name), "utf8");
}

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-drama-hotlist-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("短剧白名单隔离与详情解析容错", () => {
  it("DRAMA_TRUSTED_HOSTS 覆盖短剧双源且不污染 HOTLIST_TRUSTED_HOSTS", () => {
    expect(DRAMA_TRUSTED_HOSTS.has("www.soduanju.com")).toBe(true);
    expect(DRAMA_TRUSTED_HOSTS.has("www.zongyimi.com")).toBe(true);
    expect(HOTLIST_TRUSTED_HOSTS.has("www.soduanju.com")).toBe(false);
    expect(HOTLIST_TRUSTED_HOSTS.has("www.zongyimi.com")).toBe(false);
  });

  it("parseSoduanjuSubject 在源站更换 Tailwind 类名后仍能识别已完结与集数", () => {
    const html = `
      <div class="meta">
        <span class="badge-refactored">已完结</span>
        <span>红果短剧</span><span>全 80 集</span><span>·</span><span>2026-11-18</span>
      </div>`;
    const parsed = parseSoduanjuSubject(html);
    expect(parsed).toEqual({
      episodes: 80,
      finished: true,
      releasedAt: "2026-11-18",
    });
  });

  it("parseSoduanjuSubject 遇到空壳页或集数冲突时诚实返回 null", () => {
    expect(parseSoduanjuSubject("<span>已完结</span>")).toBeNull();
    expect(parseSoduanjuSubject("<span>全 60 集</span><span>全 80 集</span>")).toBeNull();
  });
});

describe("热榜刷新层：未配置标记与瞬态 503 重试恢复", () => {
  it("知乎缺密钥时返回 unconfigured: true 且不发起请求", async () => {
    const prev = process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
    delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
    try {
      const def = hotlistSourceById("zhihu")!;
      let calls = 0;
      const fetchImpl: HotlistFetch = async () => {
        calls++;
        return { status: 200, body: fixtureBody("zhihu.json") };
      };
      const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now());
      expect(entry.ok).toBe(false);
      expect(entry.unconfigured).toBe(true);
      expect(calls).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
      else process.env.NAVHUB_ZHIHU_ACCESS_SECRET = prev;
    }
  });

  it("开启 retries: 1 时，首跳 HTTP 503 自动退避重试并在第二跳恢复成功", async () => {
    const prev = process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
    process.env.NAVHUB_ZHIHU_ACCESS_SECRET = "unit-test-retry-secret";
    try {
      const def = hotlistSourceById("zhihu")!;
      let calls = 0;
      const fetchImpl: HotlistFetch = async () => {
        calls++;
        if (calls === 1) return { status: 503, body: "Service Unavailable" };
        return { status: 200, body: fixtureBody("zhihu.json") };
      };
      const entry = await refreshHotlistSource(ctx, def, fetchImpl, Date.now(), { retries: 1 });
      expect(calls).toBe(2);
      expect(entry.ok).toBe(true);
      expect(entry.items).toBe(30);
    } finally {
      if (prev === undefined) delete process.env.NAVHUB_ZHIHU_ACCESS_SECRET;
      else process.env.NAVHUB_ZHIHU_ACCESS_SECRET = prev;
    }
  });
});
