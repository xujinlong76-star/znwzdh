/**
 * UGC 投稿：经验口径与步骤清洗的守卫。
 *
 * 经验只按「累计投稿条数 × 200」算，服务端计数；不信任任何前端传入的 xp 值。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildServer } from "../src/server";
import { createContext, type AppContext } from "../src/context";
import { loadConfig } from "../src/config";
import {
  createSceneSubmission,
  normalizeSubmissionSteps,
  reviewSubmission,
  xpForSubmissions,
  XP_PER_SCENE_SUBMISSION,
} from "../src/scene-submissions";
import type { Repository } from "@navhub/store";

describe("scene submissions xp", () => {
  it("每条 200，按条数累计", () => {
    expect(XP_PER_SCENE_SUBMISSION).toBe(200);
    expect(xpForSubmissions(1)).toBe(200);
    expect(xpForSubmissions(3)).toBe(600);
    expect(xpForSubmissions(0)).toBe(0);
  });

  it("非法/负数计数不产生经验", () => {
    expect(xpForSubmissions(-1)).toBe(0);
    expect(xpForSubmissions(Number.NaN)).toBe(0);
  });
});

describe("normalizeSubmissionSteps", () => {
  it("去空白、保留顺序、最多 8 步", () => {
    const steps = normalizeSubmissionSteps(["  找模板 ", "", "做图", 3, " 打印 "]);
    expect(steps).toEqual(["找模板", "做图", "打印"]);
    const many = Array.from({ length: 12 }, (_, i) => `第${i + 1}步`);
    expect(normalizeSubmissionSteps(many)).toHaveLength(8);
  });

  it("非数组输入返回空", () => {
    expect(normalizeSubmissionSteps("找模板")).toEqual([]);
    expect(normalizeSubmissionSteps(null)).toEqual([]);
  });
});


describe("scene submission review", () => {
  it("only transitions pending submissions and writes an attributed audit row", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const row = {
      id: "submission-1", identity: "owner-1", title: "test", description: null,
      steps: [], sceneId: null, status: "approved", xpAwarded: 200, createdAt: 1,
    };
    const repo = {
      db: {
        dialect: "sqlite",
        sqlite: {
          prepare: (sql: string) => ({
            all: (...params: unknown[]) => {
              calls.push({ sql, params });
              return [row];
            },
            run: (...params: unknown[]) => {
              calls.push({ sql, params });
              return { changes: 1 };
            },
          }),
        },
      },
      withTransaction: async (work: () => Promise<unknown>) => work(),
      runCount: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return 1;
      },
      run: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
      },
    } as unknown as Repository;

    const result = await reviewSubmission(repo, "submission-1", "approved", {
      actor: "admin-1", actorKind: "session", ip: "127.0.0.1",
    });

    expect(result.status).toBe("updated");
    expect(calls[0]?.sql).toContain("WHERE id = ? AND status = 'pending'");
    const audit = calls.find((call) => call.sql.includes("INSERT INTO audit_logs"));
    expect(audit?.params).toEqual([
      "admin-1", "session", "scene.submission.review", "submission-1",
      JSON.stringify({ decision: "approved", from: "pending", to: "approved" }),
      "127.0.0.1", expect.any(Number),
    ]);
  });

  it("does not write an audit row when the conditional transition loses a race", async () => {
    const calls: string[] = [];
    const repo = {
      db: {
        dialect: "sqlite",
        sqlite: { prepare: () => ({ all: () => [{
          id: "submission-1", identity: "owner-1", title: "test", description: null,
          steps: "[]", scene_id: null, status: "approved", xp_awarded: 200, created_at: 1,
        }] }) },
      },
      withTransaction: async (work: () => Promise<unknown>) => work(),
      runCount: async (sql: string) => { calls.push(sql); return 0; },
      run: async (sql: string) => { calls.push(sql); },
    } as unknown as Repository;

    const result = await reviewSubmission(repo, "submission-1", "rejected", {
      actor: "admin-2", actorKind: "static",
    });

    expect(result.status).toBe("conflict");
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("INSERT INTO audit_logs");
  });
});


describe("scene review HTTP routes", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-scene-review-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "scene-review.db"),
      auth: { required: false },
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { timeoutMs: 2000 },
      fetch: {
        timeoutMs: 2000,
        maxBytes: 262144,
        maxRedirects: 2,
        allowPrivateNetworks: false,
        userAgent: "NavHubSceneReviewTest/0.1",
      },
      corsOrigins: ["*"],
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("covers review list filters and invalid, missing, updated, and conflicting transitions", async () => {
    const created = await createSceneSubmission(ctx.repo, {
      identity: "scene-review-owner",
      title: "场景审核测试",
      description: "用于验证管理端审核路由",
      steps: ["第一步", "第二步"],
    });

    const list = await app.inject({
      method: "GET",
      url: "/api/admin/scene-submissions?status=not-a-status&limit=not-a-number",
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().status).toBe("pending");
    expect(list.json().items).toHaveLength(1);

    const invalid = await app.inject({
      method: "PATCH",
      url: `/api/admin/scene-submissions/${created.submission.id}`,
      payload: { decision: "publish" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toBe("INVALID_REQUEST");

    const missing = await app.inject({
      method: "PATCH",
      url: "/api/admin/scene-submissions/missing-submission",
      payload: { decision: "approved" },
    });
    expect(missing.statusCode).toBe(404);

    const updated = await app.inject({
      method: "PATCH",
      url: `/api/admin/scene-submissions/${created.submission.id}`,
      payload: { decision: "approved" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().submission.status).toBe("approved");

    const conflict = await app.inject({
      method: "PATCH",
      url: `/api/admin/scene-submissions/${created.submission.id}`,
      payload: { decision: "rejected" },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("REVIEW_STATE_CONFLICT");

    const approved = await app.inject({
      method: "GET",
      url: "/api/admin/scene-submissions?status=approved&limit=10",
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().items).toHaveLength(1);
  });
});
