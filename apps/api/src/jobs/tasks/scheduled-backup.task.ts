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
 *
 * P1-5 线C（2026-12-06，recon-p15 定版）增补：
 * - 双产出：物理快照之外同批产出逻辑冷备 `.nhbak.json`（v2 信封：明文头
 *   schemaVersion/exportedAt/counts + payloadSha256 + encryption 预留 null；
 *   载荷沿用现行冷备映射，覆盖扩展归线B）。物理/逻辑各一份 sha256 manifest，
 *   同批提交：任一产出/校验失败整批不登记。保留轮换成对删除，逻辑清单
 *   损坏时整对保留。
 * - 物理恢复入口：验 manifest → 当前库留底（pre-restore 快照，永不自动
 *   轮换删除）→ 暂存 `.restore-pending` → 下次启动开库前换文件（换下的
 *   旧库另行留底）。SQLite 换文件必须停服，故不做热替换，诚实申报
 *   restartRequired；PG 本期明确不支持并抛错，不假报。
 * - S3 sink 接口预留：本地目录为默认 sink；env 四项齐全时同批产物经
 *   SigV4 签名直传 S3 兼容存储（fetch 手写签名，不引 SDK）；半配置抛错。
 *   真实开通（账号/桶/密钥）属部署决策，本线只留接口与配置面。
 */
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createReadStream, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { buildColdBackupPayload } from "@navhub/core";
import type { AppContext } from "../../context.ts";

export interface ScheduledBackupPayload {
  /** 备份目录覆盖（缺省走 config.backup.dir → 库文件同目录 backups/） */
  dir?: string;
  keepDaily?: number;
  keepWeekly?: number;
  /** 双产出逻辑冷备开关（缺省走 config.backup.logical） */
  logical?: boolean;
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
  /** scheduled=定时/手动备份（缺省）；pre-restore=物理恢复前当前库留底，永不自动轮换删除 */
  kind?: "scheduled" | "pre-restore";
  /** 同批逻辑冷备文件名（双产出时登记；缺省 = 旧单产出备份） */
  logicalFile?: string;
  logicalSha256?: string;
  counts?: { categories: number; sites: number };
}

/** 逻辑冷备 manifest（后缀 .logical-manifest.json，不进物理清单扫描）。 */
export interface LogicalBackupManifest {
  version: 1;
  kind: "logical";
  file: string;
  createdAt: number;
  sizeBytes: number;
  /** 逻辑包文件整体 sha256 */
  sha256: string;
  /** 信封内载荷规范化 JSON 的 sha256（与信封头 payloadSha256 一致） */
  payloadSha256: string;
  counts: { categories: number; sites: number };
}

export interface BackupRunSummary {
  file: string;
  manifestPath: string;
  dialect: "sqlite" | "pg";
  sizeBytes: number;
  sha256: string;
  integrity: string;
  sites?: number;
  /** 同批逻辑冷备文件名（双产出开启时） */
  logicalFile?: string;
  logicalSha256?: string;
  counts?: { categories: number; sites: number };
  /** 产物 sink：local=仅本地目录；s3=已异地上传（uploaded 为对象键） */
  sink: { type: "local" | "s3"; uploaded: string[] };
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
  /** 逻辑冷备产出执行体（测试注入点）；返回信封 JSON 全文。抛错 = 整批失败。 */
  produceLogical?: (ctx: AppContext) => Promise<string>;
  /** S3 上传 fetch（测试注入点）；缺省全局 fetch。 */
  fetchImpl?: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => Promise<{ status: number; text?: () => Promise<string> }>;
  now?: () => number;
}

const MANIFEST_SUFFIX = ".manifest.json";
const LOGICAL_MANIFEST_SUFFIX = ".logical-manifest.json";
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

/** 规范化 JSON：键排序稳定序列化，载荷哈希的唯一口径（与线A 信封规格对齐）。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export interface LogicalEnvelope {
  schemaVersion: 2;
  exportedAt: number;
  generator: string;
  counts: { categories: number; sites: number };
  payloadSha256: string;
  /** 加密预留：线A 落地 AES-256-GCM 后此处为参数对象；本期恒 null（明文包） */
  encryption: null;
  payload: { categories: unknown[]; sites: unknown[]; [key: string]: unknown };
}

/**
 * 产出逻辑冷备信封（v2）：载荷沿用现行冷备映射（buildColdBackupPayload 全量，
 * 不套公开可见性过滤；含线B 扩展域 relations/tags/plugins 等，覆盖面与
 * 手动导出端点一致）；counts 由载荷数组实算，payloadSha256 对规范化载荷计算。
 */
export async function buildLogicalEnvelope(ctx: AppContext, now: number): Promise<string> {
  const [categories, sites, domains] = await Promise.all([
    ctx.repo.listCategories(),
    ctx.repo.listAllSites(undefined, { facets: true }),
    ctx.repo.collectBackupDomains(),
  ]);
  // JSON 往返归一：与落盘再读回的形状一致（undefined 字段按 JSON 口径消失），
  // 哈希才与恢复端对解析后载荷的复算同口径
  const payload = JSON.parse(JSON.stringify(buildColdBackupPayload(categories, sites, domains))) as LogicalEnvelope["payload"];
  const envelope: LogicalEnvelope = {
    schemaVersion: 2,
    exportedAt: now,
    generator: "58q8 scheduled_backup 双产出（P1-5 线C）",
    counts: { categories: payload.categories.length, sites: payload.sites.length },
    payloadSha256: createHash("sha256").update(stableStringify(payload)).digest("hex"),
    encryption: null,
    payload,
  };
  return JSON.stringify(envelope, null, 2) + "\n";
}

/** 读逻辑 manifest；缺失/不可解析返回 null（调用方按「不可校验」保守处理）。 */
export async function readLogicalManifest(
  dir: string,
  logicalFile: string,
): Promise<LogicalBackupManifest | null> {
  try {
    const raw = await readFile(join(dir, `${logicalFile}${LOGICAL_MANIFEST_SUFFIX}`), "utf8");
    const parsed = JSON.parse(raw) as LogicalBackupManifest;
    if (parsed?.version !== 1 || parsed.kind !== "logical" || parsed.file !== logicalFile) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 校验逻辑冷备：文件存在 → 文件 sha256 与逻辑 manifest 一致 → 信封结构 →
 * payloadSha256 复算一致 → counts 与载荷数组一致。任一环失败判红并给原因。
 * 无逻辑 manifest 时只验信封自洽（哈希+counts），但标明清单缺失。
 */
export async function verifyLogicalPackage(
  dir: string,
  logicalFile: string,
): Promise<{ ok: boolean; reason?: string; counts?: { categories: number; sites: number } }> {
  const path = join(dir, logicalFile);
  try {
    await stat(path);
  } catch {
    return { ok: false, reason: "逻辑包文件不存在" };
  }
  const manifest = await readLogicalManifest(dir, logicalFile);
  if (manifest) {
    const actual = await sha256File(path);
    if (actual !== manifest.sha256) {
      return { ok: false, reason: `逻辑包 sha256 不符（清单 ${manifest.sha256.slice(0, 12)}… ≠ 实算 ${actual.slice(0, 12)}…）` };
    }
  }
  let envelope: LogicalEnvelope;
  try {
    envelope = JSON.parse(await readFile(path, "utf8")) as LogicalEnvelope;
  } catch {
    return { ok: false, reason: "逻辑包不可解析" };
  }
  if (envelope?.schemaVersion !== 2 || !envelope.payload || !Array.isArray(envelope.payload.categories) || !Array.isArray(envelope.payload.sites)) {
    return { ok: false, reason: "逻辑包信封结构不合法" };
  }
  const payloadHash = createHash("sha256").update(stableStringify(envelope.payload)).digest("hex");
  if (payloadHash !== envelope.payloadSha256) {
    return { ok: false, reason: "逻辑包载荷哈希不符（内容已被篡改或损坏）" };
  }
  const counts = { categories: envelope.payload.categories.length, sites: envelope.payload.sites.length };
  if (envelope.counts?.categories !== counts.categories || envelope.counts?.sites !== counts.sites) {
    return { ok: false, reason: `逻辑包 counts 不一致（头 ${envelope.counts?.categories}/${envelope.counts?.sites} ≠ 载荷 ${counts.categories}/${counts.sites}）` };
  }
  if (manifest && manifest.payloadSha256 !== envelope.payloadSha256) {
    return { ok: false, reason: "逻辑包清单与信封载荷哈希不一致" };
  }
  return { ok: true, counts };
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

  const logicalEnabled = payload.logical ?? ctx.config.backup.logical;
  // S3 半配置在产出前就如实失败，不等落盘后才发现异地不可用
  const sink = resolveBackupSink(ctx.config.backup.s3);

  const baseFile = backupFileName(now, dialect);
  // 同秒两次备份（手动触发撞上定时）不得互相覆盖：目标已存在则加序号后缀。
  let file = baseFile;
  for (let n = 2; await stat(join(dir, file)).then(() => true, () => false); n++) {
    file = baseFile.replace(/(\.[^.]+)$/, `-${n}$1`);
  }
  const stem = file.replace(/\.[^.]+$/, "");
  const logicalFile = logicalEnabled ? `${stem}.nhbak.json` : undefined;
  const finalPath = join(dir, file);
  const tmpPath = `${finalPath}.tmp`;
  const logicalFinalPath = logicalFile ? join(dir, logicalFile) : undefined;
  const logicalTmpPath = logicalFinalPath ? `${logicalFinalPath}.tmp` : undefined;
  const warnings: string[] = [];

  let integrity: string;
  let tableCounts: Record<string, number> | undefined;
  let sites: number | undefined;
  let logicalCounts: { categories: number; sites: number } | undefined;
  let logicalPayloadSha256: string | undefined;

  // ---- 同批产出：物理与逻辑都先落 .tmp 并各自校验，全部通过才提交登记 ----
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

    if (logicalEnabled && logicalTmpPath) {
      const envelopeJson = deps.produceLogical
        ? await deps.produceLogical(ctx)
        : await buildLogicalEnvelope(ctx, now);
      await writeFile(logicalTmpPath, envelopeJson, "utf8");
      // 落盘后立即按信封口径复核（哈希+counts），验不过整批失败
      const envelope = JSON.parse(envelopeJson) as LogicalEnvelope;
      const payloadHash = createHash("sha256").update(stableStringify(envelope.payload)).digest("hex");
      if (envelope.schemaVersion !== 2 || payloadHash !== envelope.payloadSha256) {
        throw new Error("逻辑冷备信封自校验失败：payloadSha256 与载荷复算不符");
      }
      logicalCounts = { categories: envelope.payload.categories.length, sites: envelope.payload.sites.length };
      if (envelope.counts?.categories !== logicalCounts.categories || envelope.counts?.sites !== logicalCounts.sites) {
        throw new Error("逻辑冷备信封自校验失败：counts 与载荷数组不一致");
      }
      logicalPayloadSha256 = envelope.payloadSha256;
    }
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {
      // 临时文件清理失败不掩盖原始备份错误：随后照常 throw err，残留由过期清理兜底
    });
    if (logicalTmpPath) await rm(logicalTmpPath, { force: true }).catch(() => {
      // 同上：逻辑临时文件清理失败不掩盖原始错误，残留由过期清理兜底
    });
    throw err;
  }

  const sha256 = await sha256File(tmpPath);
  const sizeBytes = (await stat(tmpPath)).size;
  const logicalSha256 = logicalTmpPath ? await sha256File(logicalTmpPath) : undefined;
  const logicalSizeBytes = logicalTmpPath ? (await stat(logicalTmpPath)).size : undefined;

  await rename(tmpPath, finalPath);
  if (logicalTmpPath && logicalFinalPath) await rename(logicalTmpPath, logicalFinalPath);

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
    kind: "scheduled",
    logicalFile,
    logicalSha256,
    counts: logicalCounts,
  };
  const manifestPath = join(dir, `${file}${MANIFEST_SUFFIX}`);
  const manifestTmp = `${manifestPath}.tmp`;
  await writeFile(manifestTmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await rename(manifestTmp, manifestPath);

  if (logicalFile && logicalSha256 && logicalPayloadSha256 && logicalCounts) {
    const logicalManifest: LogicalBackupManifest = {
      version: 1,
      kind: "logical",
      file: logicalFile,
      createdAt: now,
      sizeBytes: logicalSizeBytes ?? 0,
      sha256: logicalSha256,
      payloadSha256: logicalPayloadSha256,
      counts: logicalCounts,
    };
    const logicalManifestPath = join(dir, `${logicalFile}${LOGICAL_MANIFEST_SUFFIX}`);
    const logicalManifestTmp = `${logicalManifestPath}.tmp`;
    await writeFile(logicalManifestTmp, JSON.stringify(logicalManifest, null, 2) + "\n", "utf8");
    await rename(logicalManifestTmp, logicalManifestPath);
  }

  // ---- S3 sink：本地登记完成后异地上传；上传失败如实抛错（本地备份仍有效） ----
  const sinkSummary: BackupRunSummary["sink"] = { type: sink.type, uploaded: [] };
  if (sink.type === "s3") {
    const artifacts = [file, `${file}${MANIFEST_SUFFIX}`];
    if (logicalFile) artifacts.push(logicalFile, `${logicalFile}${LOGICAL_MANIFEST_SUFFIX}`);
    for (const name of artifacts) {
      const key = `${sink.prefix}${name}`;
      await s3PutObject(sink, key, await readFile(join(dir, name)), deps.fetchImpl);
      sinkSummary.uploaded.push(key);
    }
  }

  // ---- 保留轮换：删前逐份校验清单，校验不符/不可解析的一律保留 ----
  // pre-restore 留底永不自动轮换（它是恢复可逆性的最后一道保险，人工清理）。
  // 双产出成对删除：逻辑清单损坏/校验不符时整对保留。
  const listed = await listBackupManifests(dir);
  warnings.push(...listed.warnings);
  const retentionCandidates = listed.manifests.filter((m) => m.kind !== "pre-restore");
  const { prune } = planRetention(retentionCandidates, keepDaily, keepWeekly);
  const pruned: string[] = [];
  for (const m of prune) {
    const verified = await verifyBackupFile(dir, m);
    if (!verified.ok) {
      warnings.push(`保留策略跳过删除（${verified.reason}）：${m.file}`);
      continue;
    }
    if (m.logicalFile) {
      const logicalManifest = await readLogicalManifest(dir, m.logicalFile);
      if (!logicalManifest) {
        warnings.push(`保留策略跳过删除（逻辑 manifest 缺失或不可解析，整对保留）：${m.file}`);
        continue;
      }
      const logicalVerified = await verifyLogicalPackage(dir, m.logicalFile);
      if (!logicalVerified.ok) {
        warnings.push(`保留策略跳过删除（${logicalVerified.reason}，整对保留）：${m.file}`);
        continue;
      }
      await rm(join(dir, m.logicalFile), { force: true });
      await rm(join(dir, `${m.logicalFile}${LOGICAL_MANIFEST_SUFFIX}`), { force: true });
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
    logicalFile,
    logicalSha256,
    counts: logicalCounts,
    sink: sinkSummary,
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
        logicalFile,
        sinkType: sinkSummary.type,
        sinkUploaded: sinkSummary.uploaded.length,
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
  /** 双产出逻辑冷备是否开启 */
  logicalEnabled: boolean;
  /** sink 状态：s3.configured=false 且 partial=true 表示半配置（备份将如实失败） */
  sink: { type: "local" | "s3"; configured: boolean; partial: boolean };
  backups: Array<{
    file: string;
    createdAt: number;
    sizeBytes: number;
    sha256: string;
    integrity: string;
    sites?: number;
    kind?: "scheduled" | "pre-restore";
    /** 文件是否仍在且与清单 sha256 一致（状态接口现场实算，不信旧登记） */
    verified: boolean;
    verifyReason?: string;
    /** 同批逻辑冷备（双产出备份才有） */
    logicalFile?: string;
    logicalVerified?: boolean;
    logicalReason?: string;
    counts?: { categories: number; sites: number };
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
    const entry: BackupStatus["backups"][number] = {
      file: m.file,
      createdAt: m.createdAt,
      sizeBytes: m.sizeBytes,
      sha256: m.sha256,
      integrity: m.integrity,
      sites: m.sites,
      kind: m.kind,
      verified: verified.ok,
      verifyReason: verified.ok ? undefined : verified.reason,
    };
    if (m.logicalFile) {
      const logical = await verifyLogicalPackage(dir, m.logicalFile);
      entry.logicalFile = m.logicalFile;
      entry.logicalVerified = logical.ok;
      entry.logicalReason = logical.ok ? undefined : logical.reason;
      entry.counts = logical.counts ?? m.counts;
    }
    backups.push(entry);
  }
  const s3 = ctx.config.backup.s3;
  const s3Parts = [s3.endpoint, s3.bucket, s3.accessKeyId, s3.secretAccessKey].filter(Boolean).length;
  return {
    dir,
    dialect: ctx.db.dialect === "pg" ? "pg" : "sqlite",
    effectiveIntervalMs: ctx.config.backup.intervalMs,
    keepDaily: ctx.config.backup.keepDaily,
    keepWeekly: ctx.config.backup.keepWeekly,
    logicalEnabled: ctx.config.backup.logical,
    sink: {
      type: s3Parts === 4 ? "s3" : "local",
      configured: s3Parts === 4,
      partial: s3Parts > 0 && s3Parts < 4,
    },
    backups,
    lastBackupAt: manifests[0]?.createdAt ?? null,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// S3 sink（接口预留）：SigV4 签名 PutObject 直传，不引 AWS SDK。
// ---------------------------------------------------------------------------

export interface ResolvedSink {
  type: "local" | "s3";
  endpoint?: string;
  bucket?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  prefix: string;
}

/**
 * 解析 sink 配置：四项全空 = 本地；四项齐全 = S3；半配置抛错
 * （配了异地却缺密钥时备份必须可见地失败，不能静默只存本地冒充异地冗余）。
 */
export function resolveBackupSink(s3: AppContext["config"]["backup"]["s3"]): ResolvedSink {
  const parts = [s3.endpoint, s3.bucket, s3.accessKeyId, s3.secretAccessKey].filter(Boolean).length;
  if (parts === 0) return { type: "local", prefix: "" };
  if (parts < 4) {
    throw new Error(
      "S3 备份 sink 半配置：NAVHUB_BACKUP_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY 须四项齐全或全空",
    );
  }
  return {
    type: "s3",
    endpoint: s3.endpoint!.replace(/\/+$/, ""),
    bucket: s3.bucket!,
    region: s3.region || "us-east-1",
    accessKeyId: s3.accessKeyId!,
    secretAccessKey: s3.secretAccessKey!,
    prefix: s3.prefix ? (s3.prefix.endsWith("/") ? s3.prefix : `${s3.prefix}/`) : "",
  };
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

/** SigV4 签名 PutObject（path-style，兼容 MinIO 等 S3 兼容存储）。 */
export async function s3PutObject(
  sink: ResolvedSink,
  key: string,
  body: Buffer,
  fetchImpl?: ScheduledBackupDeps["fetchImpl"],
): Promise<void> {
  const doFetch = fetchImpl ?? (globalThis.fetch as unknown as NonNullable<ScheduledBackupDeps["fetchImpl"]>);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = createHash("sha256").update(body).digest("hex");
  const host = new URL(sink.endpoint!).host;
  const canonicalUri = `/${sink.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = ["PUT", canonicalUri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${sink.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
  const kDate = hmacSha256(`AWS4${sink.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, sink.region!);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${sink.accessKeyId}/${scope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const res = await doFetch(`${sink.endpoint}${canonicalUri}`, {
    method: "PUT",
    headers: {
      Authorization: authorization,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    },
    body,
  });
  if (res.status < 200 || res.status >= 300) {
    const detail = res.text ? (await res.text().catch(() => "")).slice(0, 300) : "";
    throw new Error(`S3 上传失败（HTTP ${res.status}，key=${key}）：${detail || "无响应体"}`);
  }
}

// ---------------------------------------------------------------------------
// 物理恢复：验清单 → 当前库留底 → 暂存 → 启动换文件（恢复可逆）。
// ---------------------------------------------------------------------------

export interface StagedRestore {
  staged: true;
  restartRequired: true;
  sourceFile: string;
  /** 恢复前当前库留底文件名（备份目录内，kind=pre-restore） */
  safetyFile: string;
  sha256: string;
  sites?: number;
}

function restoreStamp(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * 暂存一次物理恢复（SQLite）：目标文件必须命中备份目录内 manifest
 * （basename 精确匹配，杜绝路径穿越）；先验 sha256 + integrity_check，
 * 任一失败抛错且零写入；通过后把当前库快照留底，再把目标快照复制为
 * `<db>.restore-pending` 并写标记。真正换文件在下次启动开库前执行。
 */
export async function stagePhysicalRestore(ctx: AppContext, file: string): Promise<StagedRestore> {
  if (ctx.db.dialect !== "sqlite") {
    throw new Error("物理恢复入口本期仅支持 SQLite；PG 请走 pg_restore 人工流程（先以 scheduled_backup 留底当前库）");
  }
  const dir = resolveBackupDir(ctx);
  const { manifests } = await listBackupManifests(dir);
  const manifest = manifests.find((m) => m.file === file && basename(m.file) === file);
  if (!manifest) throw new Error(`备份不存在或未登记：${file}`);
  const verified = await verifyBackupFile(dir, manifest);
  if (!verified.ok) throw new Error(`恢复目标校验失败：${verified.reason}`);
  const inspected = await ctx.repo.inspectSqliteSnapshot(join(dir, manifest.file));
  if (inspected.integrity !== "ok") {
    throw new Error(`恢复目标 integrity_check 未通过：${inspected.integrity}`);
  }

  const now = Date.now();
  // 当前库留底：恢复可逆的第一道保险；kind=pre-restore 永不自动轮换删除
  let safetyFile = `pre-restore-${restoreStamp(now)}.db`;
  for (let n = 2; await stat(join(dir, safetyFile)).then(() => true, () => false); n++) {
    safetyFile = `pre-restore-${restoreStamp(now)}-${n}.db`;
  }
  const safetyTmp = join(dir, `${safetyFile}.tmp`);
  await ctx.repo.createSqliteSnapshot(safetyTmp);
  const safetyInspected = await ctx.repo.inspectSqliteSnapshot(safetyTmp);
  if (safetyInspected.integrity !== "ok") {
    await rm(safetyTmp, { force: true }).catch(() => {
      // 坏留底临时文件清理失败不掩盖中止原因：照常 throw，残留 .tmp 由过期清理兜底
    });
    throw new Error(`当前库留底 integrity_check 未通过：${safetyInspected.integrity}，已中止恢复暂存`);
  }
  const safetySha = await sha256File(safetyTmp);
  const safetySize = (await stat(safetyTmp)).size;
  await rename(safetyTmp, join(dir, safetyFile));
  const safetyManifest: BackupManifest = {
    version: 1,
    file: safetyFile,
    dialect: "sqlite",
    createdAt: now,
    sizeBytes: safetySize,
    sha256: safetySha,
    integrity: "ok",
    kind: "pre-restore",
    tableCounts: safetyInspected.tableCounts,
    sites: safetyInspected.sites,
  };
  await writeFile(join(dir, `${safetyFile}${MANIFEST_SUFFIX}`), JSON.stringify(safetyManifest, null, 2) + "\n", "utf8");

  const dbPath = ctx.config.sqlitePath;
  const pendingPath = `${dbPath}.restore-pending`;
  const markerPath = `${dbPath}.restore-pending.json`;
  await copyFile(join(dir, manifest.file), pendingPath);
  const pendingSha = await sha256File(pendingPath);
  if (pendingSha !== manifest.sha256) {
    await rm(pendingPath, { force: true }).catch(() => {
      // 坏暂存副本清理失败不掩盖中止原因：照常 throw，残留由过期清理兜底
    });
    throw new Error("恢复暂存副本 sha256 与清单不符，已中止（当前库留底保留）");
  }
  await writeFile(
    markerPath,
    JSON.stringify({ version: 1, sourceFile: manifest.file, sha256: manifest.sha256, stagedAt: now, safetyFile }, null, 2) + "\n",
    "utf8",
  );
  return {
    staged: true,
    restartRequired: true,
    sourceFile: manifest.file,
    safetyFile,
    sha256: manifest.sha256,
    sites: inspected.sites,
  };
}

export interface AppliedRestore {
  applied: boolean;
  rejected?: boolean;
  reason?: string;
  sourceFile?: string;
  /** 换文件前的旧库留底路径（与库同目录，含 -wal/-shm 一并移走） */
  previousDb?: string;
}

/**
 * 启动开库前执行暂存的物理恢复（同步文件操作，须在 openDb 之前调用）：
 * 校验暂存副本 sha256 与标记一致才换文件；换下的旧库移为
 * `<db>.pre-restore-<ts>` 留底（-wal/-shm 随行，防新库读到旧 WAL）。
 * 校验失败则把暂存件移为 rejected 并以当前库正常启动——绝不拿坏副本换库。
 */
export function applyPendingPhysicalRestore(sqlitePath: string): AppliedRestore {
  const pendingPath = `${sqlitePath}.restore-pending`;
  const markerPath = `${sqlitePath}.restore-pending.json`;
  if (!existsSync(pendingPath) && !existsSync(markerPath)) return { applied: false };
  const ts = restoreStamp(Date.now());
  const reject = (reason: string): AppliedRestore => {
    if (existsSync(pendingPath)) renameSync(pendingPath, `${pendingPath}.rejected-${ts}`);
    if (existsSync(markerPath)) renameSync(markerPath, `${markerPath}.rejected-${ts}`);
    return { applied: false, rejected: true, reason };
  };
  if (!existsSync(pendingPath) || !existsSync(markerPath)) {
    return reject("恢复暂存不完整（标记与副本缺一），已拒绝换文件");
  }
  let marker: { sha256?: string; sourceFile?: string };
  try {
    marker = JSON.parse(readFileSync(markerPath, "utf8")) as { sha256?: string; sourceFile?: string };
  } catch {
    return reject("恢复标记不可解析，已拒绝换文件");
  }
  const actual = createHash("sha256").update(readFileSync(pendingPath)).digest("hex");
  if (!marker.sha256 || actual !== marker.sha256) {
    return reject("恢复暂存副本 sha256 与标记不符，已拒绝换文件");
  }
  let previousDb: string | undefined;
  if (existsSync(sqlitePath)) {
    previousDb = `${sqlitePath}.pre-restore-${ts}`;
    renameSync(sqlitePath, previousDb);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${sqlitePath}${suffix}`)) renameSync(`${sqlitePath}${suffix}`, `${previousDb}${suffix}`);
    }
  }
  renameSync(pendingPath, sqlitePath);
  rmSync(markerPath, { force: true });
  return { applied: true, sourceFile: marker.sourceFile, previousDb };
}
