/**
 * AI 生成场景包的持久化（与 migration scene_generated 对齐）。
 *
 * 存的是「步骤 + 检索词」而不是站点快照：打开分享链接时按存下的词重新召回，
 * 站点过期/下架会自动消失，不会把旧链接永久钉在页面上。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "@navhub/store";
import type { GeneratedPlan } from "./scene-generate.ts";

type SqliteLike = {
  prepare: (sql: string) => { run: (...args: unknown[]) => unknown; all: (...args: unknown[]) => unknown[] };
};

// 取仓库的 SQLite 句柄；非 SQLite 方言返回 null
function sqliteOf(repo: Repository): SqliteLike | null {
  const db = repo.db as unknown as { dialect?: string; sqlite?: SqliteLike };
  return db.dialect === "sqlite" && db.sqlite ? db.sqlite : null;
}

/** 生成 id：gen- 前缀 + 12 位 uuid，可分享、可读；与编辑场景 id 不冲突 */
function newGeneratedId(): string {
  return `gen-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export interface StoredGeneratedScene {
  id: string;
  query: string;
  title: string;
  description: string;
  plan: GeneratedPlan;
  mode: "ai" | "local";
  createdAt: number;
}

/**
 * 保存 AI 生成的场景包：只存步骤与检索词，不存站点快照。
 * @param repo 仓库
 * @param input 查询、计划、模式与创建者
 * @returns 新场景 id
 */
export async function saveGeneratedScene(
  repo: Repository,
  input: { query: string; plan: GeneratedPlan; mode: "ai" | "local"; createdBy?: string | null },
): Promise<string> {
  const id = newGeneratedId();
  const now = Date.now();
  const stepsJson = JSON.stringify(input.plan.steps);
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    sqlite
      .prepare(
        `INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.query, input.plan.title, input.plan.description, stepsJson, input.mode, input.createdBy ?? null, now);
    return id;
  }
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  };
  if (db.dialect === "pg" && db.pg) {
    await db.pg.query(
      `INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, input.query, input.plan.title, input.plan.description, stepsJson, input.mode, input.createdBy ?? null, now],
    );
  }
  return id;
}

// 解析存下的步骤 JSON：非法或空步骤返回 null
function parsePlan(raw: Record<string, unknown>): GeneratedPlan | null {
  try {
    const steps = JSON.parse(String(raw.steps ?? "[]")) as unknown;
    if (!Array.isArray(steps)) return null;
    const clean = steps
      .filter((s): s is { label: string; queries: string[] } =>
        Boolean(s) && typeof s === "object" && Array.isArray((s as { queries?: unknown }).queries),
      )
      .map((s) => ({
        label: String((s as { label?: unknown }).label ?? "").slice(0, 24),
        queries: (s.queries as unknown[]).filter((q): q is string => typeof q === "string").slice(0, 2),
      }))
      .filter((s) => s.label && s.queries.length > 0);
    if (clean.length === 0) return null;
    return {
      title: String(raw.title ?? "").slice(0, 20),
      description: String(raw.description ?? "").slice(0, 120),
      steps: clean,
    };
  } catch {
    return null;
  }
}

/**
 * 按 id 取已保存的生成场景：行不存在或计划非法返回 null。
 * @param repo 仓库
 * @param id 场景 id
 * @returns 已保存场景或 null
 */
export async function getGeneratedScene(repo: Repository, id: string): Promise<StoredGeneratedScene | null> {
  let row: Record<string, unknown> | undefined;
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    row = sqlite.prepare("SELECT * FROM scene_generated WHERE id = ?").all(id)[0] as Record<string, unknown> | undefined;
  } else {
    const db = repo.db as unknown as {
      dialect?: string;
      pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
    };
    if (db.dialect === "pg" && db.pg) {
      const res = await db.pg.query("SELECT * FROM scene_generated WHERE id = $1", [id]);
      row = res.rows[0];
    }
  }
  if (!row) return null;
  const plan = parsePlan(row);
  if (!plan) return null;
  return {
    id: String(row.id),
    query: String(row.query ?? ""),
    title: String(row.title ?? ""),
    description: String(row.description ?? ""),
    plan,
    mode: String(row.mode ?? "local") === "ai" ? "ai" : "local",
    createdAt: Number(row.created_at ?? 0),
  };
}
