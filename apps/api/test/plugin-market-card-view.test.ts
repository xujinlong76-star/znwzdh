import Fastify from "fastify";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { pluginRoutesPart1 } from "../src/routes/plugins/p1-market-browse.ts";

vi.mock("../src/seed-plugins.ts", () => ({ seedPluginDefs: [] }));
vi.mock("../src/plugins-search.ts", () => ({ searchPluginsSemantic: vi.fn() }));
vi.mock("../src/routes/plugins/plugin-job-status.ts", () => ({
  getPluginSyncJobStatus: vi.fn(), jobsRunnerEnabled: vi.fn(), runPluginSyncJobInline: vi.fn(),
}));
vi.mock("../src/jobs/tasks/plugin-seed-sync.task.ts", () => ({ handlePluginSeedSync: vi.fn() }));
vi.mock("@navhub/core", () => ({
  summarizePluginManifest: (manifest: { kind: string }) => ({ kind: manifest.kind }),
  comparePluginVersions: vi.fn(),
}));
vi.mock("@navhub/store", () => ({ pluginOwnerKey: vi.fn() }));
vi.mock("../src/routes/plugin-presentation.ts", () => ({
  extractPluginIdentity: vi.fn(),
  pluginIdentity: (_ctx: unknown, req: { headers: Record<string, string> }) => req.headers["x-navhub-anon-id"],
  publicPlugin: (plugin: Record<string, unknown>) => ({ ...plugin }),
}));
vi.mock("../src/routes/shared.ts", () => ({
  safeDecodeParam: vi.fn(), badRequest: vi.fn(), identityTrusted: vi.fn(),
  notFound: vi.fn(), requestIdentityOf: vi.fn(), unauthorized: vi.fn(),
}));

const kinds = ["site-pack", "workspace-preset", "theme", "search-pack", "bundle"];
const rows = kinds.map((kind) => ({ id: kind, slug: kind, kind, manifest: { kind, payload: { fixture: kind } } }));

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
    await pluginRoutesPart1(app, { ctx: { repo } } as unknown as Parameters<typeof pluginRoutesPart1>[1]);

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
      summary: { kind: "theme" }, installed: true, installedVersion: "1.0.0", starred: true,
    });
    expect(repo.listPlugins).toHaveBeenLastCalledWith(expect.objectContaining({ status: "published", limit: 24 }));
  });
});

// Drop cross-module mocks and their cached imports after this suite.
afterAll(() => {
  vi.doUnmock("../src/seed-plugins.ts");
  vi.doUnmock("../src/plugins-search.ts");
  vi.doUnmock("../src/routes/plugins/plugin-job-status.ts");
  vi.doUnmock("../src/jobs/tasks/plugin-seed-sync.task.ts");
  vi.doUnmock("@navhub/core");
  vi.doUnmock("@navhub/store");
  vi.doUnmock("../src/routes/plugin-presentation.ts");
  vi.doUnmock("../src/routes/shared.ts");
  vi.resetModules();
});
