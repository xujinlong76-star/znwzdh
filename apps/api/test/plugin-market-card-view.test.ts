import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginRoutesPart1 } from "../src/routes/plugins/p1-market-browse.ts";

// The real route, serializer, manifest summarizer and request identity logic
// are shared with neighboring suites; stub only the injected repository.
const payloads = {
  "site-pack": { sites: [{ url: "https://example.test/" }], categories: [] },
  "workspace-preset": { boards: [{ widgets: [] }] },
  theme: { tokens: { "--primary": "262 83% 58%" } },
  "search-pack": { engines: [] },
  bundle: { items: [] },
};
const kinds = Object.keys(payloads) as (keyof typeof payloads)[];
const rows = kinds.map((kind) => ({ id: kind, slug: kind, kind, manifest: { kind, payload: payloads[kind] } }));

describe("marketplace card list view", () => {
  const app = Fastify();
  const repo = {
    listPlugins: vi.fn(async () => ({ items: rows, total: rows.length })),
    resolveIdentity: vi.fn(async () => "canonical-user"),
    listPluginInstallsByIdentity: vi.fn(async () => [{ plugin: rows[2], install: { version: "1.0.0" } }]),
    listStarredPluginIdsByIdentity: vi.fn(async () => ["theme"]),
  };
  afterEach(async () => { await app.close(); });

  it("omits every manifest only for the opt-in view while preserving list metadata and identity state", async () => {
    await pluginRoutesPart1(app, {
      ctx: { config: { authRequired: false }, repo },
    } as unknown as Parameters<typeof pluginRoutesPart1>[1]);

    const normal = await app.inject({ method: "GET", url: "/api/plugins" });
    expect(normal.statusCode).toBe(200);
    expect(normal.json().items[0]).not.toHaveProperty("manifest");
    expect(normal.json().items.slice(1).every((row: Record<string, unknown>) => row.manifest)).toBe(true);
    const exportList = await app.inject({ method: "GET", url: "/api/plugins?manifest=1" });
    expect(exportList.json().items.every((row: Record<string, unknown>) => row.manifest)).toBe(true);

    const list = await app.inject({
      method: "GET",
      url: "/api/plugins?view=card&manifest=1&limit=24",
      headers: { "x-navhub-anon-id": "identity-a" },
    });
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body).toMatchObject({ limit: 24, offset: 0, total: 5 });
    expect(body.items.map((item: { kind: string }) => item.kind)).toEqual(kinds);
    expect(body.items.every((item: Record<string, unknown>) => !("manifest" in item))).toBe(true);
    expect(body.items[2]).toMatchObject({
      summary: { kind: "theme", themeTokenCount: 1 }, installed: true, installedVersion: "1.0.0", starred: true,
    });
    expect(repo.listPlugins).toHaveBeenLastCalledWith(expect.objectContaining({ status: "published", limit: 24 }));
  });
});
