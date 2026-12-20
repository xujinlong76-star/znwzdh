/**
 * 场景包 UGC 投稿（P2 增长项，2026-12-04）。
 *
 * 只做最小闭环：落库 + 计经验（+200/条），不做审核状态机流转（status 固定
 * pending，等编辑复核）。SQL 走中枢既有 Db 双方言，不引入 ORM 层：
 * 这张表只有「插入」和「按身份计数/列表」两条路径，用 Drizzle 反而多一层
 * 需要双方言对齐的样板。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "@navhub/store";

export const XP_PER_SCENE_SUBMISSION = 200;
const MAX_STEPS = 8;
const MAX_STEP_LEN = 24;

export interface SceneSubmissionRow {
  id: string;
  identity: string;
  title: string;
  description: string | null;
  steps: string[];
  sceneId: string | null;
  status: string;
  xpAwarded: number;
  createdAt: number;
}

export interface SceneSubmissionResult {
  submission: SceneSubmissionRow;
  xp: { awarded: number; total: number };
}

/** 经验口径：每条投稿 +200，按累计条数算（服务端计数，不相信前端传入） */
export function xpForSubmissions(count: number): number {
  const n = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return n * XP_PER_SCENE_SUBMISSION;
}

/** 步骤名清洗：去空白、截断、去空行、最多 8 步（顺序保留） */
export function normalizeSubmissionSteps(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const step = raw.replace(/\s+/g, " ").trim().slice(0, MAX_STEP_LEN);
    if (step) out.push(step);
    if (out.length >= MAX_STEPS) break;
  }
  return out;
}

// 取仓库的 SQLite 句柄；非 SQLite 方言返回 null
function sqliteOf(repo: Repository): { prepare: (sql: string) => { run: (...args: unknown[]) => unknown; all: (...args: unknown[]) => unknown[] } } | null {
  const db = repo.db as unknown as { dialect?: string; sqlite?: { prepare: (sql: string) => { run: (...args: unknown[]) => unknown; all: (...args: unknown[]) => unknown[] } } };
  return db.dialect === "sqlite" && db.sqlite ? db.sqlite : null;
}

// 统计某身份的投稿总数
async function countByIdentity(repo: Repository, identity: string): Promise<number> {
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  };
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    const row = sqlite.prepare("SELECT COUNT(*) AS n FROM scene_submissions WHERE identity = ?").all(identity)[0] as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }
  if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query("SELECT COUNT(*) AS n FROM scene_submissions WHERE identity = $1", [identity]);
    return Number(res.rows[0]?.n ?? 0);
  }
  return 0;
}

// 数据库行转投稿记录：steps JSON 解析失败时为空数组
function rowOf(raw: Record<string, unknown>): SceneSubmissionRow {
  let steps: string[] = [];
  try {
    const parsed = JSON.parse(String(raw.steps ?? "[]")) as unknown;
    steps = normalizeSubmissionSteps(parsed);
  } catch {
    steps = [];
  }
  return {
    id: String(raw.id),
    identity: String(raw.identity),
    title: String(raw.title ?? ""),
    description: raw.description == null ? null : String(raw.description),
    steps,
    sceneId: raw.scene_id == null ? null : String(raw.scene_id),
    status: String(raw.status ?? "pending"),
    xpAwarded: Number(raw.xp_awarded ?? 0),
    createdAt: Number(raw.created_at ?? 0),
  };
}

/**
 * 创建场景投稿：标题 / 描述 / 步骤截断清洗，状态 pending，赠送固定经验。
 * @param repo 仓库
 * @param input 投稿内容
 * @returns 投稿记录与经验奖励
 */
export async function createSceneSubmission(
  repo: Repository,
  input: { identity: string; title: string; description?: string | null; steps?: unknown; sceneId?: string | null },
): Promise<SceneSubmissionResult> {
  const now = Date.now();
  const id = randomUUID();
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 20);
  const description = input.description ? input.description.replace(/\s+/g, " ").trim().slice(0, 120) : null;
  const steps = normalizeSubmissionSteps(input.steps);
  const sceneId = input.sceneId ? input.sceneId.trim().slice(0, 64) : null;
  const stepsJson = JSON.stringify(steps);

  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  };
  const sqlite = sqliteOf(repo);
  if (sqlite) {
    sqlite
      .prepare(
        `INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, input.identity, title, description, stepsJson, sceneId, XP_PER_SCENE_SUBMISSION, now);
  } else if (db.dialect === "pg" && db.pg) {
    await db.pg.query(
      `INSERT INTO scene_submissions (id, identity, title, description, steps, scene_id, status, xp_awarded, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)`,
      [id, input.identity, title, description, stepsJson, sceneId, XP_PER_SCENE_SUBMISSION, now],
    );
  } else {
    throw new Error("scene_submissions: 无可用数据库连接");
  }

  const count = await countByIdentity(repo, input.identity);
  return {
    submission: {
      id,
      identity: input.identity,
      title,
      description,
      steps,
      sceneId,
      status: "pending",
      xpAwarded: XP_PER_SCENE_SUBMISSION,
      createdAt: now,
    },
    xp: { awarded: XP_PER_SCENE_SUBMISSION, total: xpForSubmissions(count) },
  };
}

/**
 * 列出某身份的投稿：按提交时间倒序，上限 50 条。
 * @param repo 仓库
 * @param identity 用户身份
 * @param limit 条数，默认 20
 * @returns 投稿列表与经验总计
 */
export async function listSceneSubmissions(
  repo: Repository,
  identity: string,
  limit = 20,
): Promise<{ items: SceneSubmissionRow[]; xpTotal: number }> {
  const capped = Math.min(Math.max(1, Math.floor(limit)), 50);
  const sqlite = sqliteOf(repo);
  let rows: Array<Record<string, unknown>> = [];
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  };
  if (sqlite) {
    rows = sqlite
      .prepare("SELECT * FROM scene_submissions WHERE identity = ? ORDER BY created_at DESC LIMIT ?")
      .all(identity, capped) as Array<Record<string, unknown>>;
  } else if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query(
      "SELECT * FROM scene_submissions WHERE identity = $1 ORDER BY created_at DESC LIMIT $2",
      [identity, capped],
    );
    rows = res.rows;
  }
  const count = await countByIdentity(repo, identity);
  return { items: rows.map(rowOf), xpTotal: xpForSubmissions(count) };
}

/**
 * 编辑复核队列：按状态列出投稿（默认 pending，按提交时间正序）。
 * 只给 admin scope 用；返回全部字段供人工判断，不自动上线。
 */
export async function listReviews(
  repo: Repository,
  status: "pending" | "approved" | "rejected" = "pending",
  limit = 50,
): Promise<SceneSubmissionRow[]> {
  const capped = Math.min(Math.max(1, Math.floor(limit)), 200);
  const sqlite = sqliteOf(repo);
  let rows: Array<Record<string, unknown>> = [];
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  };
  if (sqlite) {
    rows = sqlite
      .prepare("SELECT * FROM scene_submissions WHERE status = ? ORDER BY created_at ASC LIMIT ?")
      .all(status, capped) as Array<Record<string, unknown>>;
  } else if (db.dialect === "pg" && db.pg) {
    const res = await db.pg.query(
      "SELECT * FROM scene_submissions WHERE status = $1 ORDER BY created_at ASC LIMIT $2",
      [status, capped],
    );
    rows = res.rows;
  }
  return rows.map(rowOf);
}

/** 复核动作：仅允许 pending -> approved/rejected，并将状态变更与审计写入同一事务。 */
export type ReviewSubmissionResult =
  | { status: "updated"; submission: SceneSubmissionRow }
  | { status: "not_found" }
  | { status: "conflict"; submission: SceneSubmissionRow };

export async function reviewSubmission(
  repo: Repository,
  id: string,
  decision: "approved" | "rejected",
  audit: { actor: string; actorKind: string; ip?: string },
): Promise<ReviewSubmissionResult> {
  return repo.withTransaction(async () => {
    const changed = await repo.runCount(
      "UPDATE scene_submissions SET status = ? WHERE id = ? AND status = 'pending'",
      [decision, id],
    );
    if (changed === 0) {
      const current = await getSubmission(repo, id);
      return current
        ? { status: "conflict", submission: current }
        : { status: "not_found" };
    }

    // 不调用 best-effort repo.audit：审核状态与审计必须原子提交。
    await repo.run(
      "INSERT INTO audit_logs (actor, actor_kind, action, target, diff, ip, created_at) VALUES (?,?,?,?,?,?,?)",
      [
        audit.actor,
        audit.actorKind,
        "scene.submission.review",
        id,
        JSON.stringify({ decision, from: "pending", to: decision }),
        audit.ip ?? null,
        Date.now(),
      ],
    );
    const submission = await getSubmission(repo, id);
    if (!submission) throw new Error("scene submission disappeared after review");
    return { status: "updated", submission };
  });
}

/**
 * 按 id 取单条投稿：不存在返回 null。
 * @param repo 仓库
 * @param id 投稿 id
 * @returns 投稿记录或 null
 */
export async function getSubmission(repo: Repository, id: string): Promise<SceneSubmissionRow | null> {
  const sqlite = sqliteOf(repo);
  const db = repo.db as unknown as {
    dialect?: string;
    pg?: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  };
  let row: Record<string, unknown> | undefined;
  if (sqlite) {
    row = sqlite.prepare("SELECT * FROM scene_submissions WHERE id = ?").all(id)[0] as Record<string, unknown> | undefined;
  } else if (db.dialect === "pg" && db.pg) {
    row = (await db.pg.query("SELECT * FROM scene_submissions WHERE id = $1", [id])).rows[0];
  }
  return row ? rowOf(row) : null;
}
