/**
 * 单40 插件市场安全全链路守卫（后端与仓储层）：
 * 1. installPlugin 批量写 site-pack 与 plugin_installs 同一原子事务（中途抛错零孤儿站点）；
 * 2. uninstallPlugin 软删站点/分类与 removed_at/install_count 同一原子事务（中途抛错全回滚）；
 * 3. rollbackPlugin 前置 checkPluginCompat 预检且删差集 + 安装旧版同一原子事务（失败不丢新版站点）；
 * 4. POST /api/user/ai/plugin/generate 拒绝非对象/数组 manifest，不把 javascript:/data: 改写成 https://；
 * 5. install / rollback 路由在落库后调用 indexSitesBatch 抛错时不谎报 HTTP 400。
 */
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "@navhub/store";
import { Repository } from "@navhub/store";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const P4_SRC = readFileSync(resolve(HERE, "../src/routes/plugins/p4-publish-and-engage.ts"), "utf8");

describe("单40 仓储层批量写入强制事务原子回滚", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("installPlugin：写 plugin_installs 失败时 site-pack 已插入站点必须全部回滚", async () => {
    const plugin = await repo.createPlugin({
      slug: "s40-atomic-install",
      author: "tester",
      ownerIdentity: "u-s40-1",
      source: "user",
      status: "published",
      manifest: {
        manifestVersion: 1,
        kind: "site-pack",
        name: "事务安装测试包",
        description: "desc",
        version: "1.0.0",
        payload: {
          sites: [
            { title: "Site A", url: "https://s40-a.example.com/" },
            { title: "Site B", url: "https://s40-b.example.com/" },
          ],
        },
      },
    });
    const origRun = repo.run.bind(repo);
    repo.run = (async (sql: string, params?: unknown[]) => {
      if (sql.includes("INSERT INTO plugin_installs")) {
        throw new Error("SIMULATED_INSTALL_ROW_FAIL");
      }
      return origRun(sql, params);
    }) as typeof repo.run;
    try {
      await expect(repo.installPlugin(plugin.slug, "u-s40-1")).rejects.toThrow("SIMULATED_INSTALL_ROW_FAIL");
    } finally {
      repo.run = origRun;
    }
    const orphanSites = await repo.raw("SELECT id FROM sites WHERE source = ?", [`plugin:${plugin.slug}`]);
    expect(orphanSites).toHaveLength(0);
    const refreshed = await repo.getPluginBySlug(plugin.slug);
    expect(refreshed?.installCount).toBe(0);
  });

  it("uninstallPlugin：更新 removed_at 失败时已软删的站点必须全部回滚", async () => {
    const slug = "s40-atomic-uninstall";
    const plugin = await repo.createPlugin({
      slug,
      author: "tester",
      ownerIdentity: "u-s40-2",
      source: "user",
      status: "published",
      manifest: {
        manifestVersion: 1,
        kind: "site-pack",
        name: "事务卸载测试包",
        description: "desc",
        version: "1.0.0",
        payload: {
          sites: [
            { title: "Uni A", url: "https://s40-uni-a.example.com/" },
            { title: "Uni B", url: "https://s40-uni-b.example.com/" },
          ],
        },
      },
    });
    await repo.installPlugin(slug, "u-s40-2");
    const origRun = repo.run.bind(repo);
    repo.run = (async (sql: string, params?: unknown[]) => {
      if (sql.includes("UPDATE plugin_installs SET removed_at")) {
        throw new Error("SIMULATED_UNINSTALL_MARK_FAIL");
      }
      return origRun(sql, params);
    }) as typeof repo.run;
    try {
      await expect(repo.uninstallPlugin(slug, "u-s40-2", { removeSites: true })).rejects.toThrow(
        "SIMULATED_UNINSTALL_MARK_FAIL",
      );
    } finally {
      repo.run = origRun;
    }
    const alive = await repo.raw("SELECT id FROM sites WHERE source = ? AND deleted_at IS NULL", [`plugin:${slug}`]);
    expect(alive).toHaveLength(2);
    const install = await repo.getPluginInstall(plugin.id, "u-s40-2");
    expect(install?.removedAt).toBeNull();
  });

  it("rollbackPlugin：目标版本不兼容（compat.minAppVersion）时预检拒绝，绝不先删新版站点", async () => {
    const slug = "s40-rollback-compat";
    const v1Manifest = {
      manifestVersion: 1 as const,
      kind: "site-pack" as const,
      name: "回滚预检测试包",
      description: "desc",
      version: "1.0.0",
      compat: { minAppVersion: "99.0.0" },
      payload: {
        sites: [{ title: "V1 Site", url: "https://s40-rb-v1.example.com/" }],
      },
    };
    const v2Manifest = {
      manifestVersion: 1 as const,
      kind: "site-pack" as const,
      name: "回滚预检测试包",
      description: "desc",
      version: "2.0.0",
      payload: {
        sites: [
          { title: "V1 Site", url: "https://s40-rb-v1.example.com/" },
          { title: "V2 Only", url: "https://s40-rb-v2.example.com/" },
        ],
      },
    };
    const plugin = await repo.createPlugin({
      slug,
      author: "tester",
      ownerIdentity: "u-s40-3",
      source: "user",
      status: "published",
      manifest: v2Manifest,
    });
    const nowTs = Date.now();
    await repo.run(
      "INSERT INTO plugin_versions (id, plugin_id, version, manifest, changelog, checksum, published_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["ver-s40-compat-1", plugin.id, "1.0.0", JSON.stringify(v1Manifest), "v1", "s40-c1", nowTs, nowTs],
    );
    await repo.installPlugin(slug, "u-s40-3");

    await expect(repo.rollbackPlugin(slug, "u-s40-3", "1.0.0")).rejects.toThrow();
    const alive = await repo.raw("SELECT url FROM sites WHERE source = ? AND deleted_at IS NULL", [`plugin:${slug}`]);
    expect(alive).toHaveLength(2);
  });

  it("rollbackPlugin：目标安装中途抛错时已软删的新版独有站点必须回滚保留", async () => {
    const slug = "s40-rollback-tx";
    const v1Manifest = {
      manifestVersion: 1 as const,
      kind: "site-pack" as const,
      name: "回滚原子测试包",
      description: "desc",
      version: "1.0.0",
      payload: {
        sites: [{ title: "V1 Site", url: "https://s40-rbtx-v1.example.com/" }],
      },
    };
    const v2Manifest = {
      manifestVersion: 1 as const,
      kind: "site-pack" as const,
      name: "回滚原子测试包",
      description: "desc",
      version: "2.0.0",
      payload: {
        sites: [
          { title: "V1 Site", url: "https://s40-rbtx-v1.example.com/" },
          { title: "V2 Only", url: "https://s40-rbtx-v2.example.com/" },
        ],
      },
    };
    const plugin = await repo.createPlugin({
      slug,
      author: "tester",
      ownerIdentity: "u-s40-4",
      source: "user",
      status: "published",
      manifest: v2Manifest,
    });
    const nowTs = Date.now();
    await repo.run(
      "INSERT INTO plugin_versions (id, plugin_id, version, manifest, changelog, checksum, published_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["ver-s40-tx-1", plugin.id, "1.0.0", JSON.stringify(v1Manifest), "v1", "s40-t1", nowTs, nowTs],
    );
    await repo.installPlugin(slug, "u-s40-4");

    const origRun = repo.run.bind(repo);
    repo.run = (async (sql: string, params?: unknown[]) => {
      if (sql.includes("UPDATE plugin_installs SET version = ?")) {
        throw new Error("SIMULATED_ROLLBACK_INSTALL_FAIL");
      }
      return origRun(sql, params);
    }) as typeof repo.run;
    try {
      await expect(repo.rollbackPlugin(slug, "u-s40-4", "1.0.0")).rejects.toThrow(
        "SIMULATED_ROLLBACK_INSTALL_FAIL",
      );
    } finally {
      repo.run = origRun;
    }
    const alive = await repo.raw("SELECT url FROM sites WHERE source = ? AND deleted_at IS NULL", [`plugin:${slug}`]);
    expect(alive).toHaveLength(2);
    const install = await repo.getPluginInstall(plugin.id, "u-s40-4");
    expect(install?.version).toBe("2.0.0");
  });
});

describe("单40 AI 生成插件异常 JSON 与伪协议兜底", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  const H_USER = { "x-navhub-user-id": "s40-ai-user" };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-s40-ai-"));
    ctx = await createContext(
      loadConfig({
        mode: "lite",
        sqlitePath: join(dir, "api.db"),
        llm: {
          name: "测试模型",
          baseUrl: "http://93.184.216.34/v1",
          apiKey: "sk-test-key",
          model: "test-model",
          timeoutMs: 3000,
          allowPrivateNetwork: true,
        },
        corsOrigins: ["*"],
      }),
    );
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("模型返回 manifest 为数组时返回 400（不污染数组对象或 500）", async () => {
    const orig = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          model: "test-model",
          choices: [{ message: { role: "assistant", content: JSON.stringify({ manifest: ["bad"] }) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/user/ai/plugin/generate",
        headers: H_USER,
        payload: { prompt: "生成测试插件", kind: "site-pack" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().ok).toBe(false);
    } finally {
      ctx.config.llm.fetchImpl = orig;
    }
  });

  it("模型返回 javascript: 伪协议时拒绝 400，不得静默改写成 https://javascript:...", async () => {
    const orig = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          model: "test-model",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  manifest: {
                    manifestVersion: 1,
                    kind: "site-pack",
                    name: "伪协议包",
                    description: "desc",
                    version: "1.0.0",
                    payload: { sites: [{ title: "Bad", url: "javascript:123" }] },
                  },
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/user/ai/plugin/generate",
        headers: H_USER,
        payload: { prompt: "生成测试插件", kind: "site-pack" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().ok).toBe(false);
      expect(JSON.stringify(res.json())).not.toContain("https://javascript:123");
    } finally {
      ctx.config.llm.fetchImpl = orig;
    }
  });
});

describe("单40 安装/回滚路由 indexSitesBatch 异常隔离", () => {
  it("install 与 rollback 的两处 indexSitesBatch 均须被 try/catch 包裹（防落库成功后误回 400）", () => {
    const matches = [...P4_SRC.matchAll(/await indexSitesBatch\(ctx, sites\);/g)];
    expect(matches).toHaveLength(2);
    for (const m of matches) {
      const around = P4_SRC.slice(Math.max(0, (m.index ?? 0) - 600), (m.index ?? 0) + 180);
      expect(around).toContain("try {");
      expect(around).toContain("catch (");
    }
  });
});
