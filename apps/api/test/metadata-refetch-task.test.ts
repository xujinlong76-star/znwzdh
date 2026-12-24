/**
 * refetch_metadata 后台任务行为守卫（此前 never-imported）。
 *
 * 桩掉 enrichUrl / sanitizeIconUrl / indexSite / 额度与网关，造真 site 对象，
 * 断言：缺 siteId 与站点不存在抛错、按缺失字段补 description/title/iconKey、
 * 不覆盖已有字段、陈旧站点刷新 description、无补丁时不写库不索引、
 * recordEvent 抛错被 :79 catch 吞掉。改坏任意门控行都会让对应用例变红。
 */
import { afterAll, describe, expect, it, vi } from "vitest";

type Site = {
  id: string;
  url: string;
  title: string | null;
  description: string | null;
  iconKey: string | null;
  updatedAt: number;
};

const hoisted = vi.hoisted(() => ({
  site: null as Site | null,
  enriched: {
    title: "新标题",
    description: "新描述文本足够长用于守卫断言",
    iconUrl: "https://cdn.example/icon.png",
    provenance: "heuristic" as "heuristic" | "llm",
  },
  sanitizedIcon: "/icons/safe.png",
  updates: [] as Array<{ id: string; patch: Record<string, unknown> }>,
  indexed: [] as Array<{ id: string; title: string; description: string | null }>,
  events: [] as Array<{ kind: string; payload: unknown }>,
  eventThrows: false,
  indexThrows: false,
  quotaOk: false,
}));

vi.mock("@navhub/ai", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return { ...mod, enrichUrl: async () => hoisted.enriched };
});
vi.mock("@navhub/core", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return { ...mod, sanitizeIconUrl: () => hoisted.sanitizedIcon };
});
vi.mock("../src/index-site.ts", () => ({
  indexSite: async (_ctx: unknown, id: string, title: string, description: string | null) => {
    hoisted.indexed.push({ id, title, description });
    if (hoisted.indexThrows) throw new Error("index down");
  },
}));
vi.mock("../src/llm-quota.ts", () => ({
  reserveLlmQuota: async () => (hoisted.quotaOk ? { ok: true, hold: { id: "h" } } : { ok: false, reason: "quota" }),
  settleLlmQuota: async () => undefined,
}));
vi.mock("../src/llm-config.ts", () => ({
  resolveLlm: async () => null,
  enrichLlmOf: () => ({}),
}));
vi.mock("../src/llm-usage.ts", () => ({
  callLlm: async () => ({}),
  createEnrichLlmCall: () => async () => ({}),
}));

const { handleRefetchMetadata } = await import("../src/jobs/tasks/metadata-refetch.task.ts");

function fakeCtx(): Parameters<typeof handleRefetchMetadata>[0] {
  const repo = {
    getSite: async () => hoisted.site,
    updateSite: async (id: string, patch: Record<string, unknown>) => {
      hoisted.updates.push({ id, patch });
      if (hoisted.site) Object.assign(hoisted.site, patch);
      return hoisted.site;
    },
    recordEvent: async (kind: string, payload: unknown) => {
      hoisted.events.push({ kind, payload });
      if (hoisted.eventThrows) throw new Error("audit DB down");
    },
  };
  return { repo, config: { fetch: {} } } as unknown as Parameters<typeof handleRefetchMetadata>[0];
}

function reset(site: Site) {
  hoisted.site = { ...site };
  hoisted.updates.length = 0;
  hoisted.indexed.length = 0;
  hoisted.events.length = 0;
  hoisted.eventThrows = false;
  hoisted.indexThrows = false;
  hoisted.quotaOk = false;
  hoisted.enriched = {
    title: "新标题",
    description: "新描述文本足够长用于守卫断言",
    iconUrl: "https://cdn.example/icon.png",
    provenance: "heuristic",
  };
  hoisted.sanitizedIcon = "/icons/safe.png";
}

const baseSite = (): Site => ({
  id: "site-1",
  url: "https://example.com",
  title: null,
  description: null,
  iconKey: null,
  updatedAt: Date.now(),
});

describe("handleRefetchMetadata 行为守卫", () => {
  afterAll(() => {
    vi.resetModules();
  });

  it("缺 siteId 抛错，站点不存在抛错", async () => {
    reset(baseSite());
    const ctx = fakeCtx();
    await expect(handleRefetchMetadata(ctx, {})).rejects.toThrow("siteId");
    hoisted.site = null;
    await expect(handleRefetchMetadata(ctx, { siteId: "missing" })).rejects.toThrow("站点不存在");
  });

  it("缺失字段被补齐：description/title/iconKey 用富化结果与 sanitize 后的图标，触发 updateSite + indexSite", async () => {
    reset(baseSite());
    const ctx = fakeCtx();
    await handleRefetchMetadata(ctx, { siteId: "site-1" });
    expect(hoisted.updates).toHaveLength(1);
    expect(hoisted.updates[0]!.id).toBe("site-1");
    expect(hoisted.updates[0]!.patch.description).toBe(hoisted.enriched.description);
    expect(hoisted.updates[0]!.patch.title).toBe("新标题");
    expect(hoisted.updates[0]!.patch.iconKey).toBe("/icons/safe.png");
    expect(hoisted.indexed).toHaveLength(1);
    expect(hoisted.indexed[0]!.title).toBe("新标题");
  });

  it("已有字段不被覆盖（存在即跳过补丁门控）", async () => {
    reset({ ...baseSite(), title: "原标题", description: "原描述", iconKey: "/icons/old.png" });
    await handleRefetchMetadata(fakeCtx(), { siteId: "site-1" });
    expect(hoisted.updates).toHaveLength(0);
    expect(hoisted.indexed).toHaveLength(0);
  });

  it("陈旧站点（updatedAt 超过 30 天）即使有 description 也刷新 description", async () => {
    reset({ ...baseSite(), title: "标题", iconKey: "/icons/old.png", description: "旧描述", updatedAt: Date.now() - 31 * 86_400_000 });
    await handleRefetchMetadata(fakeCtx(), { siteId: "site-1" });
    expect(hoisted.updates).toHaveLength(1);
    expect(hoisted.updates[0]!.patch.description).toBe(hoisted.enriched.description);
  });

  it("recordEvent 抛错被 :79 catch 吞掉；refetch 事件带 provenance 与 aiSkipped", async () => {
    reset(baseSite());
    hoisted.eventThrows = true;
    await expect(handleRefetchMetadata(fakeCtx(), { siteId: "site-1" })).resolves.toBeUndefined();
    expect(hoisted.events).toHaveLength(1);
    expect(hoisted.events[0]!.kind).toBe("refetch");
    const meta = (hoisted.events[0]!.payload as { meta: { provenance: string; aiSkipped: string | null } }).meta;
    expect(meta.provenance).toBe("heuristic");
    expect(meta.aiSkipped).toBeNull(); // llm 未开启时无 quota 跳过标记
  });
});
