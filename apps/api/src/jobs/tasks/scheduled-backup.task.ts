/**
 * 应用内定时全量备份（scheduled_backup）。
 *
 * 背景（深度研究 P1-2）：旧备份端点只导出导航 JSON（categories+sites），
 * 用户数据（收藏/金库/账号/插件状态）不在包内，且无定时任务、无 checksum。
 * 本任务补物理层：整库一致性快照 + sha256 清单 + 完整性校验 + 保留轮换。
 * 导航 JSON 冷备保留为可移植格式，两者并存、互不替代。
 *
 * 口径（真实性红线）：
 * - SQLite：VACUUM INTO 一致性快照 → 只读重开跑 integrity_check 全量 +
 *   表计数 → sha256 → 原子登记 manifest。任一步失败 = 任务失败（抛错进
 *   任务失败链与告警），绝不登记一份没验过的备份冒充成功。
 * - PG：pg_dump 自定义格式导出；pg_restore --list 可用时做结构校验并如实
 *   记 "pg_restore-list-ok"，不可用记 "unverified"（不谎报 ok）。
 *   pg_dump 缺失/失败直接抛错——PG 备份不可用必须可见，不能静默跳过。
 * - 保留策略：最新 keepDaily 份 + 每周最新 1 份共 keepWeekly 周。
 *   删除前逐份校验 manifest：sha256 与文件实算不符、或 manifest 不可解析
 *   的备份**绝不删除**（它可能是唯一副本），只记 warning 交人工处理。
 *   无 manifest 的 .db/.dump 文件同样永不自动删除。
 * - 登记介质是备份目录内的 manifest 文件而非库内表：登记必须能在主库
 *   丢失时仍然可读，否则「恢复时先要恢复登记表」是死循环。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AppContext } from "../../context.ts";

export interface ScheduledBackupPayload {
  /** 备份目录覆盖（缺省走 config.backup.dir → 库文件同目录 backups/） */
  dir?: string;
  keepDaily?: number;
  keepWeekly?: number;
}

export interface BackupManifest {
  version: 1;
  /** 备份文件名（相对备份目录） */
  file: string;
  dialect: "sqlite" | "pg";
  createdAt: number;
  sizeBytes: number;
  sha256: string;
  /**
   * sqlite: integrity_check 全量结果（"ok" 才登记）；
   * pg: "pg_restore-list-ok"（结构校验通过）或 "unverified"（无 pg_restore）。
   */
  integrity: string;
  tableCounts?: Record<string, number>;
  sites?: number;
  tookMs?: number;
}

export interface BackupRunSummary {
  file: string;
  manifestPath: string;
  dialect: "sqlite" | "pg";
  sizeBytes: number;
  sha256: string;
  integrity: string;
  sites?: number;
  /** 本轮按保留策略删除的备份文件名 */
  pruned: string[];
  /** 保留策略执行后目录内有效备份份数 */
  kept: number;
  warnings: string[];
  tookMs: number;
}

export interface ScheduledBackupDeps {
  /** PG 导出执行体（测试注入点）；缺省 spawn pg_dump。抛错 = 真实失败。 */
  execPgDump?: (args: { databaseUrl: string; targetPath: string }) => Promise<void>;
  /** PG 结构校验执行体；返回 false 表示校验工具不可用（记 unverified）。 */
  execPgRestoreList?: (args: { filePath: string }) => Promise<boolean>;
  now?: () => number;
}

const MANIFEST_SUFFIX = ".manifest.json";
/** 残留 .tmp 超过此时长才清理（给并发/崩溃恢复留窗口） */
const STALE_TMP_MS = 24 * 3600_000;

export function resolveBackupDir(ctx: AppContext, payload: ScheduledBackupPayload = {}): string {
  if (payload.dir) return payload.dir;
  if (ctx.config.backup.dir) return ctx.config.backup.dir;
  if (ctx.db.dialect === "sqlite") return join(dirname(ctx.config.sqlitePath), "backups");
  return join("data", "backups");
}

function backupFileName(now: number, dialect: "sqlite" | "pg"): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return dialect === "sqlite" ? `navhub-${stamp}.db` : `navhub-${stamp}.dump`;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk as Buffer));
    stream.on("end", resolve);
    stream.on("error", reject);
  });
  return hash.digest("hex");
}

/** ISO 周键（UTC）：同一周的备份归一组，周备只留组内最新一份。 */
function isoWeekKey(ts: number): string {
  const d = new Date(ts);
  const utc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const day = (d.getUTCDay() + 6) % 7; // 周一=0
  const thursday = new Date(utc + (3 - day) * 86_400_000);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / (7 * 86_400_000)) + 1;
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * 保留策略（纯函数）：最新 keepDaily 份全留（日备）；其余按 ISO 周分组，
 * 每组留最新 1 份、最多 keepWeekly 组（周备，与日备叠加）；剩下进 prune。
 */
export function planRetention(
  manifests: BackupManifest[],
  keepDaily: number,
  keepWeekly: number,
): { keep: BackupManifest[]; prune: BackupManifest[] } {
  const sorted = [...manifests].sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set<BackupManifest>();
  for (const m of sorted.slice(0, Math.max(0, keepDaily))) keep.add(m);
  if (keepWeekly > 0) {
    const weeklyWeeks = new Set<string>();
    for (const m of sorted) {
      if (keep.has(m)) continue;
      const wk = isoWeekKey(m.createdAt);
      if (weeklyWeeks.has(wk)) continue;
      if (weeklyWeeks.size >= keepWeekly) break;
      weeklyWeeks.add(wk);
      keep.add(m);
    }
  }
  return {
    keep: sorted.filter((m) => keep.has(m)),
    prune: sorted.filter((m) => !keep.has(m)),
  };
}

/** 读备份目录全部 manifest；不可解析的记 warning 且不进清单（其文件永不自动删）。 */
export async function listBackupManifests(
  dir: string,
): Promise<{ manifests: BackupManifest[]; warnings: string[] }> {
  const warnings: string[] = [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { manifests: [], warnings };
  }
  const manifests: BackupManifest[] = [];
  for (const name of names.filter((n) => n.endsWith(MANIFEST_SUFFIX)).sort()) {
    try {
      const raw = await readFile(join(dir, name), "utf8");
      const parsed = JSON.parse(raw) as BackupManifest;
      if (parsed?.version !== 1 || typeof parsed.file !== "string" || typeof parsed.sha256 !== "string") {
        warnings.push(`manifest 形状不合法，已跳过（文件保留不删）：${name}`);
        continue;
      }
      manifests.push(parsed);
    } catch {
      warnings.push(`manifest 不可解析，已跳过（文件保留不删）：${name}`);
    }
  }
  manifests.sort((a, b) => b.createdAt - a.createdAt);
  return { manifests, warnings };
}

/** 校验一份备份文件与 manifest 是否一致（存在性 + sha256 实算）。 */
export async function verifyBackupFile(
  dir: string,
  manifest: BackupManifest,
): Promise<{ ok: boolean; reason?: string; sha256?: string }> {
  const path = join(dir, manifest.file);
  try {
    await stat(path);
  } catch {
    return { ok: false, reason: "备份文件不存在" };
  }
  const actual = await sha256File(path);
  if (actual !== manifest.sha256) {
    return { ok: false, reason: `sha256 不符（清单 ${manifest.sha256.slice(0, 12)}… ≠ 实算 ${actual.slice(0, 12)}…）`, sha256: actual };
  }
  return { ok: true, sha256: actual };
}

function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
  });
}

/** 从连接串拆 PG* 环境变量：密码不进进程参数（ps 可见），只进子进程 env。 */
function pgEnvFromUrl(databaseUrl: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  try {
    const u = new URL(databaseUrl);
    if (u.hostname) env.PGHOST = u.hostname;
    if (u.port) env.PGPORT = u.port;
    if (u.username) env.PGUSER = decodeURIComponent(u.username);
    if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
    const db = u.pathname.replace(/^\//, "");
    if (db) env.PGDATABASE = decodeURIComponent(db);
    const sslmode = u.searchParams.get("sslmode");
    if (sslmode) env.PGSSLMODE = sslmode;
  } catch {
    // 连接串不可解析时不猜：让 pg_dump 用原样参数报错（真实失败可见）
    env.PGDATABASE = databaseUrl;
  }
  return env;
}

async function defaultExecPgDump(args: { databaseUrl: string; targetPath: string }): Promise<void> {
  let result: { code: number; stderr: string };
  try {
    result = await runCommand(
      "pg_dump",
      ["--format=custom", "--no-owner", "--no-privileges", "--file", args.targetPath],
      pgEnvFromUrl(args.databaseUrl),
    );
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    if (code === "ENOENT") {
      throw new Error("pg_dump 不可用：本机未找到 pg_dump，PG 全量备份无法执行（请安装 postgresql-client 或改用外部备份）");
    }
    throw err;
  }
  if (result.code !== 0) {
    throw new Error(`pg_dump 失败（exit=${result.code}）：${result.stderr.trim().slice(-500) || "无 stderr 输出"}`);
  }
}

async function defaultExecPgRestoreList(args: { filePath: string }): Promise<boolean> {
  try {
    const result = await runCommand("pg_restore", ["--list", args.filePath], { ...process.env });
    if (result.code !== 0) {
      throw new Error(`pg_restore --list 校验失败（exit=${result.code}）：${result.stderr.trim().slice(-500)}`);
    }
    return true;
  } catch (err) {
    if ((err as { code?: unknown })?.code === "ENOENT") return false;
    throw err;
  }
}

/**
 * 执行一次全量备份：快照 → 体检 → sha256 → 登记 manifest → 保留轮换。
 * 任一步失败抛错（任务层落 failed + 告警），不产生「假成功」登记。
 */
export async function runScheduledBackup(
  ctx: AppContext,
  payload: ScheduledBackupPayload = {},
  deps: ScheduledBackupDeps = {},
): Promise<BackupRunSummary> {
  const t0 = Date.now();
  const now = deps.now?.() ?? Date.now();
  const dir = resolveBackupDir(ctx, payload);
  const keepDaily = Math.max(0, Math.floor(payload.keepDaily ?? ctx.config.backup.keepDaily));
  const keepWeekly = Math.max(0, Math.floor(payload.keepWeekly ?? ctx.config.backup.keepWeekly));
  const dialect = ctx.db.dialect === "pg" ? "pg" : "sqlite";
  await mkdir(dir, { recursive: true });

  const baseFile = backupFileName(now, dialect);
  // 同秒两次备份（手动触发撞上定时）不得互相覆盖：目标已存在则加序号后缀。
  let file = baseFile;
  for (let n = 2; await stat(join(dir, file)).then(() => true, () => false); n++) {
    file = baseFile.replace(/(\.[^.]+)$/, `-${n}$1`);
  }
  const finalPath = join(dir, file);
  const tmpPath = `${finalPath}.tmp`;
  const warnings: string[] = [];

  let integrity: string;
  let tableCounts: Record<string, number> | undefined;
  let sites: number | undefined;

  try {
    if (dialect === "sqlite") {
      await ctx.repo.createSqliteSnapshot(tmpPath);
      const inspected = await ctx.repo.inspectSqliteSnapshot(tmpPath);
      if (inspected.integrity !== "ok") {
        throw new Error(`快照 integrity_check 未通过：${inspected.integrity}`);
      }
      integrity = "ok";
      tableCounts = inspected.tableCounts;
      sites = inspected.sites;
    } else {
      const databaseUrl = ctx.config.databaseUrl;
      if (!databaseUrl) throw new Error("PG 模式缺少 NAVHUB_DATABASE_URL，无法执行 pg_dump 备份");
      await (deps.execPgDump ?? defaultExecPgDump)({ databaseUrl, targetPath: tmpPath });
      const listed = await (deps.execPgRestoreList ?? defaultExecPgRestoreList)({ filePath: tmpPath });
      integrity = listed ? "pg_restore-list-ok" : "unverified";
      if (!listed) warnings.push("pg_restore 不可用，本份 PG 备份未做结构校验（integrity=unverified）");
    }
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {
      // 临时文件清理失败不掩盖原始备份错误：随后照常 throw err，残留由过期清理兜底
    });
    throw err;
  }

  const sha256 = await sha256File(tmpPath);
  const sizeBytes = (await stat(tmpPath)).size;
  await rename(tmpPath, finalPath);

  const manifest: BackupManifest = {
    version: 1,
    file,
    dialect,
    createdAt: now,
    sizeBytes,
    sha256,
    integrity,
    tableCounts,
    sites,
    tookMs: Date.now() - t0,
  };
  const manifestPath = join(dir, `${file}${MANIFEST_SUFFIX}`);
  const manifestTmp = `${manifestPath}.tmp`;
  await writeFile(manifestTmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await rename(manifestTmp, manifestPath);

  // ---- 保留轮换：删前逐份校验清单，校验不符/不可解析的一律保留 ----
  const listed = await listBackupManifests(dir);
  warnings.push(...listed.warnings);
  const { prune } = planRetention(listed.manifests, keepDaily, keepWeekly);
  const pruned: string[] = [];
  for (const m of prune) {
    const verified = await verifyBackupFile(dir, m);
    if (!verified.ok) {
      warnings.push(`保留策略跳过删除（${verified.reason}）：${m.file}`);
      continue;
    }
    await rm(join(dir, m.file), { force: true });
    await rm(join(dir, `${m.file}${MANIFEST_SUFFIX}`), { force: true });
    pruned.push(m.file);
  }
  // 过期残留 .tmp（崩溃遗留）：超过 24h 才清，不碰在途写入
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.endsWith(".tmp")) continue;
    const st = await stat(join(dir, name)).catch(() => {
      // 单个残留 stat 失败按不存在处理：跳过它，不中断其余残留清理
      return null;
    });
    if (st && now - st.mtimeMs > STALE_TMP_MS) {
      await rm(join(dir, name), { force: true }).catch(() => {
        // 单个残留删除失败不中断整轮清理：下轮过期清理会再处理
      });
    }
  }

  const summary: BackupRunSummary = {
    file,
    manifestPath,
    dialect,
    sizeBytes,
    sha256,
    integrity,
    sites,
    pruned,
    kept: listed.manifests.length - pruned.length,
    warnings,
    tookMs: Date.now() - t0,
  };
  await ctx.repo
    .recordEvent("scheduled_backup", {
      meta: {
        file,
        sizeBytes,
        sha256: sha256.slice(0, 16),
        integrity,
        sites,
        pruned: pruned.length,
        kept: summary.kept,
        warnings: warnings.length,
      },
    })
    .catch(() => {
      // 事件是审计面：写失败不推翻已落盘的备份事实（manifest 才是登记源）
    });
  return summary;
}

export interface BackupStatus {
  dir: string;
  dialect: "sqlite" | "pg";
  effectiveIntervalMs: number;
  keepDaily: number;
  keepWeekly: number;
  backups: Array<{
    file: string;
    createdAt: number;
    sizeBytes: number;
    sha256: string;
    integrity: string;
    sites?: number;
    /** 文件是否仍在且与清单 sha256 一致（状态接口现场实算，不信旧登记） */
    verified: boolean;
    verifyReason?: string;
  }>;
  lastBackupAt: number | null;
  warnings: string[];
}

/** 管理面备份状态：清单 + 现场 sha256 复核（状态不许谎报）。 */
export async function backupStatus(ctx: AppContext): Promise<BackupStatus> {
  const dir = resolveBackupDir(ctx);
  const { manifests, warnings } = await listBackupManifests(dir);
  const backups: BackupStatus["backups"] = [];
  for (const m of manifests) {
    const verified = await verifyBackupFile(dir, m);
    backups.push({
      file: m.file,
      createdAt: m.createdAt,
      sizeBytes: m.sizeBytes,
      sha256: m.sha256,
      integrity: m.integrity,
      sites: m.sites,
      verified: verified.ok,
      verifyReason: verified.ok ? undefined : verified.reason,
    });
  }
  return {
    dir,
    dialect: ctx.db.dialect === "pg" ? "pg" : "sqlite",
    effectiveIntervalMs: ctx.config.backup.intervalMs,
    keepDaily: ctx.config.backup.keepDaily,
    keepWeekly: ctx.config.backup.keepWeekly,
    backups,
    lastBackupAt: manifests[0]?.createdAt ?? null,
    warnings,
  };
}
