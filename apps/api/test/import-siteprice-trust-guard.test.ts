import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * 导入价格信任防伪造守卫：直写 POST /price 有 NIT 2 防伪造（无抓取凭证
 * 一律 manual、verified_at 服务端时间），但 /api/me/import 此前原样信任
 * 备份里的 sourceType/verifiedAt——可伪造 official_scrape 核验价并把
 * verifiedAt 设到未来让价格永不 stale，还能写枚举外货币与溢出金额。
 */
const SECRET = "test-secret-please-rotate";
const U = "github:u-import-price-guard";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let siteId = "";

function call(payload: unknown) {
  return app.inject({
    method: "POST",
    url: "/api/me/import",
    headers: {
      "x-navhub-user-id": U,
      "x-navhub-identity-signature": signIdentity(SECRET, U),
    },
    payload: payload as never,
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-import-price-guard-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "import-price-guard.db"),
      identitySecret: SECRET,
      identitySignatureStrict: false,
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "导入价格守卫" });
  siteId = (await ctx.repo.createSite({ url: "https://price-guard.example.com", title: "PG", categoryId: cat.id })).id;
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("导入 sitePrices 信任字段防伪造", () => {
  it("伪造 official_scrape + 未来 verifiedAt：降级 manual、钳制时间、申报忽略", async () => {
    const future = 4_102_444_800_000; // 2100 年
    const res = await call({
      schemaVersion: 2,
      sitePrices: [
        {
          siteId,
          amountMinor: 100,
          currency: "USD",
          period: "month",
          sourceType: "official_scrape",
          sourceUrl: "https://example.com/fake",
          verifiedAt: future,
          updatedAt: future,
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sitePricesImported).toBe(1);
    expect(body.ignoredFields).toContain("sitePrices.sourceType");
    const price = await ctx.repo.getSitePrice(U, siteId);
    expect(price?.sourceType).toBe("manual");
    expect(price?.verifiedAt).toBeLessThanOrEqual(Date.now());
  });

  it("枚举外货币/周期、溢出/零金额：跳过计数不落库，不拖垮整个导入", async () => {
    for (const bad of [
      { amountMinor: 100, currency: "BTC", period: "month" },
      { amountMinor: 100, currency: "USD", period: "weekly" },
      { amountMinor: 3_000_000_000, currency: "USD", period: "month" },
      { amountMinor: 0, currency: "USD", period: "month" },
    ]) {
      const res = await call({
        schemaVersion: 2,
        sitePrices: [{ siteId, ...bad, sourceType: "manual", updatedAt: Date.now() + 1000 }],
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().sitePricesSkippedInvalid).toBe(1);
      expect(res.json().sitePricesImported).toBe(0);
    }
    const price = await ctx.repo.getSitePrice(U, siteId);
    expect(price?.amountMinor).toBe(100);
    expect(price?.currency).toBe("USD");
  });
});
