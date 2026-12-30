/**
 * /api/weather/search 的行为测试（服务端代理 Open-Meteo geocoding）。
 *
 * 安全面与 /api/weather 相同：前端只传关键词，坐标只由服务端在注册候选时决定；
 * 搜索结果里的经纬度只是展示信息，回传给天气接口的只能是不透明 id。
 *
 * DNS 被桩成公网 IP：SSRF 防护的三层校验照跑，但不依赖测试机的解析结果。
 *
 * 路由通过 guardedFetch 走 node:http/https，不经过 globalThis.fetch；
 * 因此在测试边界替换 guardedFetch 打桩，真实 SSRF 校验逻辑照跑。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedFetch } from '@/lib/ssrf-guard';

vi.mock('@/lib/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ssrf-guard')>();
  return { ...actual, guardedFetch: vi.fn() };
});

vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async () => [{ address: "93.184.216.34" }]),
}));

type FetchCall = { url: string };

const calls: FetchCall[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubUpstream(handler: (url: string) => Response | Error): void {
  vi.mocked(guardedFetch).mockImplementation(async (url) => {
    calls.push({ url });
    const out = handler(url);
    if (out instanceof Error) throw out;
    return { response: out, finalUrl: url };
  });
}

const NANJING_GEO = {
  results: [
    {
      id: 1799962,
      name: "南京",
      latitude: 32.0603,
      longitude: 118.7969,
      country: "中国",
      admin1: "江苏",
      timezone: "Asia/Shanghai",
    },
    {
      id: 1799963,
      name: "南京市",
      latitude: 32.0617,
      longitude: 118.7778,
      country: "中国",
      admin1: "江苏",
      timezone: "Asia/Shanghai",
    },
  ],
};

const FORECAST_OK = {
  current: { time: "2026-10-23T20:15", temperature_2m: 18.7, weather_code: 0 },
  hourly: { time: [], temperature_2m: [], weather_code: [], precipitation_probability: [], precipitation: [] },
  daily: {
    time: ["2026-10-23"],
    weather_code: [0],
    temperature_2m_max: [19.2],
    temperature_2m_min: [12.4],
    precipitation_probability_max: [10],
    precipitation_sum: [0],
  },
};

const AIR_OK = { current: { us_aqi: 42 } };

async function getSearch(query: string, headers?: Record<string, string>) {
  const route = await import("../src/app/api/weather/search/route");
  const request = new Request(`http://localhost/api/weather/search${query}`, { headers });
  const res = await route.GET(request);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeEach(() => {
  calls.length = 0;
});

describe("/api/weather/search：关键词进，候选出", () => {
  it("空关键词直接 400，不打上游", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    const { status, body } = await getSearch("?q=%20%20");
    expect(status).toBe(400);
    expect(body.reason).toBe("bad_query");
    expect(calls).toHaveLength(0);
  });

  it("中文「南京」返回真实候选，id 是不透明注册 id 且能在天气接口取数", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    const { status, body } = await getSearch("?q=南京");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.results.length).toBeGreaterThan(0);
    const nanjing = body.results.find((r: any) => r.name === "南京");
    expect(nanjing).toBeDefined();
    expect(nanjing.latitude).toBe(32.0603);
    expect(nanjing.longitude).toBe(118.7969);
    expect(nanjing.timezone).toBe("Asia/Shanghai");
    expect(typeof nanjing.id).toBe("string");
    expect(nanjing.id).toMatch(/^geo-/);
    // 拿这个 id 去天气接口：应取到南京的天气，而不是 400
    stubUpstream((url) => (url.includes("air-quality") ? jsonResponse(AIR_OK) : jsonResponse(FORECAST_OK)));
    const weather = await import("../src/app/api/weather/route");
    const wres = await weather.GET(new Request(`http://localhost/api/weather?city=${encodeURIComponent(nanjing.id)}`));
    const wbody = (await wres.json()) as Record<string, any>;
    expect(wres.status).toBe(200);
    expect(wbody.cityName).toBe("南京");
  });

  it("拼音 nanjing 同样能搜到南京（上游按 ASCII 名匹配）", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    const { body } = await getSearch("?q=nanjing");
    expect(body.results.some((r: any) => r.name === "南京")).toBe(true);
  });

  it("内置城市优先：搜「上海」第一条就是内置上海（id 即 key），候选不超 10 条", async () => {
    stubUpstream(() => jsonResponse({ results: [] }));
    const { body } = await getSearch("?q=上海");
    expect(body.results.length).toBeLessThanOrEqual(10);
    expect(body.results[0]).toMatchObject({ id: "shanghai", name: "上海", builtin: true });
  });

  it("拼音也能命中内置城市：shanghai 首条即上海", async () => {
    stubUpstream(() => jsonResponse({ results: [] }));
    const { body } = await getSearch("?q=shanghai");
    expect(body.results[0]).toMatchObject({ id: "shanghai", name: "上海" });
  });

  it("上游挂了但有内置匹配：仍 200 返回内置结果并附注，不编候选", async () => {
    stubUpstream(() => new Response("boom", { status: 503 }));
    const { status, body } = await getSearch("?q=北京");
    expect(status).toBe(200);
    expect(body.results[0]).toMatchObject({ id: "beijing" });
    expect(typeof body.note).toBe("string");
    expect(body.note).toContain("仅显示内置城市");
  });

  it("上游挂了且无内置匹配：502 明示，不返回假候选", async () => {
    stubUpstream(() => new Response("boom", { status: 503 }));
    const { status, body } = await getSearch("?q=武汉");
    expect(status).toBe(502);
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("upstream_status");
  });

  it("24 小时内重复搜索走缓存，不再打上游", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    await getSearch("?q=南京市");
    const before = calls.length;
    const again = await getSearch("?q=南京市");
    expect(again.body.cached).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("搜索限流：同一 IP 1 分钟超 20 次返回 429 rate_limited", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    const headers = { "x-forwarded-for": "203.0.113.77" };
    let limited: Record<string, any> | null = null;
    for (let i = 0; i < 25; i++) {
      const { body } = await getSearch(`?q=南京${i}`, headers);
      if (body.reason === "rate_limited") {
        limited = body;
        break;
      }
    }
    expect(limited).not.toBeNull();
    expect(limited!.ok).toBe(false);
    expect(limited!.message).toContain("过于频繁");
  });

  it("地理编码只打固定域名，不接受调用方控制的域名或坐标", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    await getSearch("?q=西安");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => new URL(c.url).host === "geocoding-api.open-meteo.com")).toBe(true);
    expect(calls.every((c) => c.url.includes("name="))).toBe(true);
  });

  it("最右 XFF 提取：轮换伪造最左 IP 仍共享同一末段限流桶并触发 429", async () => {
    stubUpstream(() => jsonResponse(NANJING_GEO));
    let limitedStatus = 0;
    let limitedBody: Record<string, any> | null = null;
    for (let i = 0; i < 25; i++) {
      const res = await getSearch(`?q=苏州${i}`, {
        "x-forwarded-for": `198.51.100.${i}, 203.0.113.88`,
      });
      if (res.body.reason === "rate_limited") {
        limitedStatus = res.status;
        limitedBody = res.body;
        break;
      }
    }
    expect(limitedStatus).toBe(429);
    expect(limitedBody?.reason).toBe("rate_limited");
  });

  it("上游降级结果不入 24h 缓存：上游恢复后重试再打上游", async () => {
    stubUpstream(() => new Response("boom", { status: 503 }));
    const degraded = await getSearch("?q=广州");
    expect(degraded.status).toBe(200);
    expect(typeof degraded.body.note).toBe("string");
    stubUpstream(() => jsonResponse({ results: [] }));
    const before = calls.length;
    const retry = await getSearch("?q=广州");
    expect(retry.body.cached).toBe(false);
    expect(retry.body.note).toBeUndefined();
    expect(calls.length).toBe(before + 1);
  });

  it("进程级全局兜底预算：轮换伪造 X-Real-IP 与 XFF 仍触发 429", async () => {
    try {
      process.env.NAVHUB_WEATHER_SEARCH_GLOBAL_MAX_PER_MIN = "5";
      vi.resetModules();
      const ssrfMod = await import("@/lib/ssrf-guard");
      vi.mocked(ssrfMod.guardedFetch).mockImplementation(async (url) => {
        calls.push({ url });
        return { response: jsonResponse(NANJING_GEO), finalUrl: url };
      });
      const freshRoute = await import("../src/app/api/weather/search/route");
      const statuses: number[] = [];
      let blockedReason: unknown;
      for (let i = 0; i < 6; i++) {
        const req = new Request(`http://localhost/api/weather/search?q=杭州${i}`, {
          headers: {
            "x-real-ip": `198.51.102.${i + 1}`,
            "x-forwarded-for": `203.0.115.${i + 1}`,
          },
        });
        const res = await freshRoute.GET(req);
        statuses.push(res.status);
        if (res.status === 429) {
          blockedReason = ((await res.json()) as Record<string, unknown>).reason;
        }
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
      expect(blockedReason).toBe("rate_limited");
    } finally {
      delete process.env.NAVHUB_WEATHER_SEARCH_GLOBAL_MAX_PER_MIN;
    }
  });
});

// mock 卫生（D2）：清除本文件的模块 mock 缓存，避免驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules();
});
