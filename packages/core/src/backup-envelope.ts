/**
 * 备份信封 v2（P1-5 线A）：明文头 + 规范化载荷哈希 + 可选加密载荷。
 *
 * 为什么要有信封：v1 冷备是明文 JSON，校验只查 version 与数组存在——
 * 改一个站点标题、或把尾部站点删掉但保持 JSON 闭合（截断包），恢复端
 * 都照单全收。「恢复成功」与「包是完整的」之间没有任何纽带。
 *
 * 信封格式（顶层）：
 *   {
 *     schemaVersion: 2,
 *     generator, exportedAt,
 *     counts: { categories, sites, ... },        // 明文包明文头；加密包不带（见下）
 *     payloadSha256: "<hex>",                    // 明文包：对规范化载荷 JSON 的 SHA-256
 *     ciphertextSha256: "<hex>",                 // 加密包：对密文字节的 SHA-256
 *     encryption: null | { alg, kdf, iterations, salt, iv },
 *     payload: { categories, sites, ... } | "<base64 密文>"
 *   }
 *
 * 口径：
 *  - 哈希对**规范化载荷**（canonicalJsonStringify，键序稳定）计算，不对
 *    原始字节：前端导出走 hubGet 解析后重新 stringify 拼文件，键序会变，
 *    对字节算哈希会把合法包误拒。
 *  - 哈希定位是「防损坏」（截断/误覆盖/传输损坏），不是「防伪造」：
 *    能改载荷的人也能重算哈希。加密包另有 GCM 认证标签防篡改。
 *  - 加密包明文头不带 counts/payloadSha256（2026-12-14，A3 F5）：明文
 *    载荷哈希可被用来确认猜测的载荷内容、counts 泄露数据规模；改带
 *    ciphertextSha256（密文哈希，只防损坏不泄露明文信息），counts 解密后
 *    由载荷实算。导入双认旧加密格式（counts+payloadSha256）与新格式。
 *  - 加密用管理员口令派生（PBKDF2-SHA256，参数入头自描述），口令不落库、
 *    不进明文头、只在调用方内存中出现。密钥轮换 = rewrap（验旧→解密→
 *    新口令重加密），轮换前生成的旧包仍可凭旧口令恢复。
 *  - v1 旧包继续可打开，但申报 integrity="unverified-legacy"：没有哈希
 *    就不冒充已校验；v1 的 stats 若与数组长度不一致（截断伪装）则拒绝——
 *    导出端写出的 stats 恒一致，不一致只可能是包被动过。
 *
 * 校验链顺序（任一失败即拒绝、零写入由调用方保证）：
 *   结构 → 版本兼容 → 哈希（或 GCM 解密）→ counts 与数组长度比对。
 * planRestore 预演在调用方（routes/backup.ts）接在校验链之后。
 */

import { canonicalJsonStringify } from "./canonical-json.ts";
import type { NavHubColdBackup } from "./bookmark-exporter.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const BACKUP_ENVELOPE_SCHEMA_VERSION = 2;
/** 服务端 PBKDF2 迭代数（OWASP 对 PBKDF2-HMAC-SHA256 的推荐量级）；写入信封头自描述 */
export const BACKUP_PBKDF2_ITERATIONS = 210_000;
/** 恢复端接受的迭代数上限：防恶意包用天文数字迭代数拖死恢复请求（安全审计 F4 收紧至 2M，与 vault 信封同口径） */
export const BACKUP_PBKDF2_MAX_ITERATIONS = 2_000_000;
/**
 * 恢复端接受的迭代数下限（安全审计 F4）：低于此值的加密包一律拒绝恢复，
 * 防止被降级的信封头把口令派生强度压到可暴力破解的量级。生成端恒为
 * BACKUP_PBKDF2_ITERATIONS（210,000），下限只作兼容线。
 */
export const BACKUP_PBKDF2_MIN_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const IV_BYTES = 12; // AES-GCM 标准 IV 长度
const GENERATOR = "58q8 2026 Sovereign Backup Engine";

export type BackupIntegrity = "verified" | "unverified-legacy";

export type BackupEnvelopeErrorCode =
  | "invalid_json"
  | "unsupported_version"
  | "invalid_structure"
  | "hash_mismatch"
  | "counts_mismatch"
  | "passphrase_required"
  | "decrypt_failed";

export interface BackupPayload {
  categories: NavHubColdBackup["categories"];
  sites: NavHubColdBackup["sites"];
  /** 线B 扩展域（relations/tags/plugins 等）以额外数组键进入载荷与 counts */
  [domain: string]: unknown;
}

export interface BackupEncryptionHeader {
  alg: "AES-256-GCM";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string; // base64
  iv: string; // base64
}

export interface OpenBackupResult {
  valid: boolean;
  backup?: {
    categories: NavHubColdBackup["categories"];
    sites: NavHubColdBackup["sites"];
    exportedAt?: number;
    /** 扩展域（线B 覆盖面）；v2 取自载荷、1.0/1.1 旧包取自包体，恢复侧按域消费 */
    relations?: NavHubColdBackup["relations"];
    tags?: NavHubColdBackup["tags"];
    tagAliases?: NavHubColdBackup["tagAliases"];
    collections?: NavHubColdBackup["collections"];
    plugins?: NavHubColdBackup["plugins"];
    systemStates?: NavHubColdBackup["systemStates"];
    pluginTaps?: NavHubColdBackup["pluginTaps"];
    /** 载荷原文（含线B 扩展域）；恢复侧按域消费 */
    payload: BackupPayload;
  };
  integrity?: BackupIntegrity;
  encrypted?: boolean;
  schemaVersion?: 1 | 2;
  error?: string;
  code?: BackupEnvelopeErrorCode;
}

export interface BackupEnvelopeHeader {
  schemaVersion: 1 | 2;
  exportedAt?: number;
  /** 明文包/旧加密包有值；新加密包为空对象（counts 不进明文头） */
  counts: Record<string, number>;
  encrypted: boolean;
  payloadSha256?: string;
  ciphertextSha256?: string;
}

// 与 vault.ts 同款双路探测（core 不含 DOM lib，不能直接写 window）
function getCrypto(): typeof globalThis.crypto {
  if (typeof globalThis !== "undefined" && globalThis.crypto) {
    return globalThis.crypto;
  }
  const maybeWindow = (globalThis as { window?: { crypto?: typeof globalThis.crypto } }).window;
  if (maybeWindow?.crypto) {
    return maybeWindow.crypto;
  }
  throw new Error("当前运行环境不支持 Web Cryptography API");
}

// 字节数组 → Base64（Node 用 Buffer，浏览器用 btoa）
function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

// Base64 → 字节数组；非法输入返回 null（调用方归 invalid_structure，不抛错）
function base64ToBytes(b64: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof b64 !== "string" || b64.length === 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) return null;
  try {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

// 字节数组 → 小写十六进制
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// 常量时间比较两个等长 hex 串（哈希比对不走短路 ==）
function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const digest = await getCrypto().subtle.digest("SHA-256", new Uint8Array(bytes));
  return bytesToHex(new Uint8Array(digest));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await getCrypto().subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>> {
  const material = await getCrypto().subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return getCrypto().subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** 载荷 → counts：每个数组域记一条（categories/sites 必有，扩展域自动跟随） */
function countsOf(payload: BackupPayload): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value)) counts[key] = value.length;
  }
  return counts;
}

export interface CreateBackupEnvelopeOptions {
  /** 非空即加密；口令只在内存使用，不进信封头 */
  passphrase?: string;
  exportedAt?: number;
  /** 仅测试可调（仍须在恢复端接受的 [100,000, 2,000,000] 内）；生产走 BACKUP_PBKDF2_ITERATIONS */
  iterations?: number;
}

/**
 * 把载荷打包成 v2 信封 JSON 字符串。
 * 哈希对规范化载荷计算；加密时哈希仍对明文载荷（解密后验），
 * 密文本身由 GCM 标签认证。
 */
export async function createBackupEnvelope(
  payload: BackupPayload,
  opts: CreateBackupEnvelopeOptions = {},
): Promise<string> {
  if (!Array.isArray(payload.categories) || !Array.isArray(payload.sites)) {
    throw new Error("备份载荷缺少 categories 或 sites 数组");
  }
  const passphrase = opts.passphrase?.length ? opts.passphrase : null;

  let encryption: BackupEncryptionHeader | null = null;
  let payloadField: BackupPayload | string = payload;
  let ciphertextSha256: string | null = null;
  if (passphrase) {
    const iterations = opts.iterations ?? BACKUP_PBKDF2_ITERATIONS;
    if (
      !Number.isInteger(iterations) ||
      iterations < BACKUP_PBKDF2_MIN_ITERATIONS ||
      iterations > BACKUP_PBKDF2_MAX_ITERATIONS
    ) {
      // 生成端不许产出恢复端会拒绝的包（弱参数信封在源头拦下）
      throw new Error("备份信封 KDF 迭代数无效");
    }
    const salt = getCrypto().getRandomValues(new Uint8Array(SALT_BYTES));
    const iv = getCrypto().getRandomValues(new Uint8Array(IV_BYTES));
    const key = await deriveKey(passphrase, salt, iterations);
    const cipher = await getCrypto().subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(canonicalJsonStringify(payload)),
    );
    encryption = {
      alg: "AES-256-GCM",
      kdf: "PBKDF2-SHA256",
      iterations,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
    };
    const cipherBytes = new Uint8Array(cipher);
    ciphertextSha256 = await sha256BytesHex(cipherBytes);
    payloadField = bytesToBase64(cipherBytes);
  }

  // 加密包：明文头只带 ciphertextSha256，不带 counts/payloadSha256（F5）；
  // 明文包载荷本就可见，counts+payloadSha256 照旧供不解密校验。
  const headerFields = passphrase
    ? { ciphertextSha256 }
    : {
        counts: countsOf(payload),
        payloadSha256: await sha256Hex(canonicalJsonStringify(payload)),
      };
  return JSON.stringify(
    {
      schemaVersion: BACKUP_ENVELOPE_SCHEMA_VERSION,
      generator: GENERATOR,
      exportedAt: opts.exportedAt ?? Date.now(),
      ...headerFields,
      encryption,
      payload: payloadField,
    },
    null,
    2,
  );
}

function fail(code: BackupEnvelopeErrorCode, error: string): OpenBackupResult {
  return { valid: false, code, error };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** 校验 counts 与载荷数组逐项一致；不一致返回错误文案，一致返回 null */
function countsMismatch(payload: BackupPayload, counts: Record<string, unknown>): string | null {
  for (const required of ["categories", "sites"]) {
    if (!isNonNegativeInt(counts[required])) {
      return `备份计数缺少 ${required}（counts 不完整）`;
    }
  }
  for (const [key, value] of Object.entries(counts)) {
    if (!isNonNegativeInt(value)) return `备份计数 ${key} 不是非负整数`;
    const arr = payload[key];
    if (!Array.isArray(arr)) return `备份计数 ${key} 在载荷中没有对应数组`;
    if (arr.length !== value) {
      return `备份计数与载荷不一致：${key} 计数 ${value}，实际 ${arr.length} 条（包可能被截断）`;
    }
  }
  return null;
}

/** 扩展域键（线B 覆盖面）：载荷/包体里出现时必须是数组，否则结构不合法 */
const BACKUP_DOMAIN_KEYS = ["relations", "tags", "tagAliases", "collections", "plugins", "systemStates", "pluginTaps"] as const;

type BackupDomains = Pick<
  NonNullable<OpenBackupResult["backup"]>,
  "relations" | "tags" | "tagAliases" | "collections" | "plugins" | "systemStates" | "pluginTaps"
>;

/** 从载荷/包体提取扩展域；任一域非数组返回错误文案 */
function extractDomains(source: Record<string, unknown>): { domains: BackupDomains } | { error: string } {
  const entries: Array<[string, unknown]> = [];
  for (const key of BACKUP_DOMAIN_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    if (!Array.isArray(value)) return { error: `备份域 ${key} 不是数组` };
    entries.push([key, value]);
  }
  // fromEntries 以 CreateDataProperty 建键：闭合枚举键不经原型链写
  return { domains: Object.fromEntries(entries) as BackupDomains };
}

/** v1 旧包路径（1.0 与线B 1.1）：结构校验 + stats 一致性（有 stats 才比），申报 unverified-legacy */
function openLegacyV1(parsed: Record<string, unknown>): OpenBackupResult {
  if (!Array.isArray(parsed.categories) || !Array.isArray(parsed.sites)) {
    return fail("invalid_structure", "缺少 categories 或 sites 数组");
  }
  const extracted = extractDomains(parsed);
  if ("error" in extracted) return fail("invalid_structure", extracted.error);
  const payload: BackupPayload = {
    categories: parsed.categories as NavHubColdBackup["categories"],
    sites: parsed.sites as NavHubColdBackup["sites"],
    ...extracted.domains,
  };
  // stats 是 v1 唯一的计数面：导出端恒写一致值，不一致只可能是截断/篡改。
  // 1.1 包另带扩展域计数，逐项比对（与 validateNavHubBackup 同口径）。
  if (isPlainObject(parsed.stats)) {
    const stats = parsed.stats as Record<string, unknown>;
    const checks: Array<[string, unknown, number]> = [
      ["categoryCount", stats.categoryCount, payload.categories.length],
      ["siteCount", stats.siteCount, payload.sites.length],
    ];
    if (parsed.version === "1.1") {
      checks.push(
        ["relationCount", stats.relationCount ?? 0, extracted.domains.relations?.length ?? 0],
        ["tagCount", stats.tagCount ?? 0, extracted.domains.tags?.length ?? 0],
        ["collectionCount", stats.collectionCount ?? 0, extracted.domains.collections?.length ?? 0],
        ["pluginCount", stats.pluginCount ?? 0, extracted.domains.plugins?.length ?? 0],
        ["systemStateCount", stats.systemStateCount ?? 0, extracted.domains.systemStates?.length ?? 0],
        ["pluginTapCount", stats.pluginTapCount ?? 0, extracted.domains.pluginTaps?.length ?? 0],
      );
    }
    for (const [name, declared, actual] of checks) {
      if (declared !== undefined && declared !== actual) {
        return fail(
          "counts_mismatch",
          `备份计数与载荷不一致：stats 声称 ${name} ${String(declared)}，实际 ${actual}（包可能被截断）`,
        );
      }
    }
  }
  return {
    valid: true,
    integrity: "unverified-legacy",
    encrypted: false,
    schemaVersion: 1,
    backup: {
      categories: payload.categories,
      sites: payload.sites,
      ...extracted.domains,
      exportedAt: typeof parsed.exportedAt === "number" ? parsed.exportedAt : undefined,
      payload,
    },
  };
}

/** v2 信封路径：结构 → 版本 → 解密/哈希 → counts，任一失败即拒绝 */
async function openV2(
  parsed: Record<string, unknown>,
  passphrase: string | undefined,
): Promise<OpenBackupResult> {
  const exportedAt = parsed.exportedAt;
  if (typeof exportedAt !== "number" || !Number.isFinite(exportedAt) || exportedAt < 0) {
    return fail("invalid_structure", "备份信封缺少有效的 exportedAt");
  }
  // 头格式双认（F5）：明文包与旧加密包带 counts+payloadSha256；新加密包
  // 只带 ciphertextSha256。先判加密与否，再按格式校验头字段。
  const isEncrypted = parsed.encryption !== null && parsed.encryption !== undefined;
  const ciphertextSha256 = parsed.ciphertextSha256;
  const newEncryptedHeader =
    isEncrypted && typeof ciphertextSha256 === "string" && /^[0-9a-f]{64}$/.test(ciphertextSha256);
  let payloadSha256: string | null = null;
  if (!newEncryptedHeader) {
    if (!isPlainObject(parsed.counts)) {
      return fail("invalid_structure", "备份信封缺少 counts 计数头");
    }
    if (typeof parsed.payloadSha256 !== "string" || !/^[0-9a-f]{64}$/.test(parsed.payloadSha256)) {
      return fail("invalid_structure", "备份信封缺少有效的 payloadSha256");
    }
    payloadSha256 = parsed.payloadSha256;
  }

  let payload: BackupPayload;
  let encrypted = false;
  if (!isEncrypted) {
    if (!isPlainObject(parsed.payload)) {
      return fail("invalid_structure", "备份信封载荷不是对象");
    }
    payload = parsed.payload as BackupPayload;
  } else {
    encrypted = true;
    const header = parsed.encryption;
    if (!isPlainObject(header)) {
      return fail("invalid_structure", "备份信封加密头无效");
    }
    if (header.alg !== "AES-256-GCM" || header.kdf !== "PBKDF2-SHA256") {
      return fail("invalid_structure", "备份信封加密算法不受支持");
    }
    const iterations = header.iterations;
    if (
      typeof iterations !== "number" ||
      !Number.isInteger(iterations) ||
      iterations < BACKUP_PBKDF2_MIN_ITERATIONS ||
      iterations > BACKUP_PBKDF2_MAX_ITERATIONS
    ) {
      return fail("invalid_structure", "备份信封 KDF 迭代数无效");
    }
    const salt = base64ToBytes(header.salt);
    const iv = base64ToBytes(header.iv);
    const cipher = base64ToBytes(parsed.payload);
    if (!salt || salt.length < 8 || !iv || iv.length !== IV_BYTES || !cipher || cipher.length < 17) {
      return fail("invalid_structure", "备份信封加密参数无效");
    }
    if (newEncryptedHeader) {
      const actualCipherSha256 = await sha256BytesHex(cipher);
      if (!constantTimeEqualHex(actualCipherSha256, ciphertextSha256 as string)) {
        // 与 GCM 失败同码：不区分口令错误与包损坏（既有防枚举口径）
        return fail("decrypt_failed", "备份包解密失败（口令错误或包已损坏）");
      }
    }
    if (!passphrase) {
      return fail("passphrase_required", "该备份包已加密，需要口令才能恢复");
    }
    let plainText: string;
    try {
      const key = await deriveKey(passphrase, salt, iterations);
      const plain = await getCrypto().subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
      plainText = new TextDecoder().decode(plain);
    } catch {
      // GCM 认证失败：口令错误与密文损坏不可区分，也不该区分（防枚举试探面）
      return fail("decrypt_failed", "备份包解密失败（口令错误或包已损坏）");
    }
    let plainParsed: unknown;
    try {
      plainParsed = JSON.parse(plainText);
    } catch {
      return fail("invalid_structure", "备份包解密后不是有效 JSON");
    }
    if (!isPlainObject(plainParsed)) {
      return fail("invalid_structure", "备份包解密后载荷不是对象");
    }
    payload = plainParsed as BackupPayload;
  }

  if (!Array.isArray(payload.categories) || !Array.isArray(payload.sites)) {
    return fail("invalid_structure", "缺少 categories 或 sites 数组");
  }

  if (!newEncryptedHeader) {
    const actualSha256 = await sha256Hex(canonicalJsonStringify(payload));
    if (!constantTimeEqualHex(actualSha256, payloadSha256 as string)) {
      return fail("hash_mismatch", "备份包完整性校验失败（载荷哈希不一致，包可能被篡改或损坏）");
    }
    const mismatch = countsMismatch(payload, parsed.counts as Record<string, unknown>);
    if (mismatch) return fail("counts_mismatch", mismatch);
  }
  // 新加密格式完整性由 ciphertextSha256 + GCM 标签双重保证，counts 解密后实算。

  const extracted = extractDomains(payload);
  if ("error" in extracted) return fail("invalid_structure", extracted.error);

  return {
    valid: true,
    integrity: "verified",
    encrypted,
    schemaVersion: 2,
    backup: {
      categories: payload.categories,
      sites: payload.sites,
      ...extracted.domains,
      exportedAt,
      payload,
    },
  };
}

/**
 * 打开并校验备份包（v2 信封或 v1 旧包）。
 * 成功时 backup.payload 是完整载荷；失败时 code 给出机器可读的拒绝原因。
 */
export async function openBackupEnvelope(
  jsonStr: string,
  opts: { passphrase?: string } = {},
): Promise<OpenBackupResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (err) {
    return fail("invalid_json", err instanceof Error ? err.message : "JSON 解析失败");
  }
  if (!isPlainObject(parsed)) {
    return fail("invalid_json", "无效的 JSON 数据");
  }
  if (parsed.schemaVersion !== undefined) {
    if (parsed.schemaVersion !== BACKUP_ENVELOPE_SCHEMA_VERSION) {
      return fail("unsupported_version", `不支持的备份版本: ${String(parsed.schemaVersion)}`);
    }
    return openV2(parsed, opts.passphrase?.length ? opts.passphrase : undefined);
  }
  if (parsed.version === "1.0" || parsed.version === "1.1") {
    return openLegacyV1(parsed);
  }
  return fail("unsupported_version", `不支持的备份版本: ${String(parsed.version)}`);
}

export interface RewrapResult {
  valid: boolean;
  json?: string;
  error?: string;
  code?: BackupEnvelopeErrorCode;
}

/**
 * 密钥轮换：验旧口令打开 → 用新口令重加密（新盐新 IV）。
 * 明文包与 v1 包也可 rewrap（顺带升级为 v2 加密信封）；
 * exportedAt 保留原包时间（轮换不是重新导出）。
 */
export async function rewrapBackupEnvelope(
  jsonStr: string,
  oldPassphrase: string | undefined,
  newPassphrase: string,
  opts: { iterations?: number } = {},
): Promise<RewrapResult> {
  if (!newPassphrase?.length) {
    return { valid: false, code: "passphrase_required", error: "轮换需要新口令" };
  }
  const opened = await openBackupEnvelope(jsonStr, { passphrase: oldPassphrase });
  if (!opened.valid || !opened.backup) {
    return { valid: false, code: opened.code, error: opened.error };
  }
  const json = await createBackupEnvelope(opened.backup.payload, {
    passphrase: newPassphrase,
    exportedAt: opened.backup.exportedAt,
    iterations: opts.iterations,
  });
  return { valid: true, json };
}

/**
 * 只读信封头（不解密、不验哈希）：运维与前端在不持有口令时
 * 也能看版本/计数/导出时间。解析失败或版本未知返回 null。
 */
export function inspectBackupEnvelopeHeader(jsonStr: string): BackupEnvelopeHeader | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (parsed.schemaVersion === BACKUP_ENVELOPE_SCHEMA_VERSION) {
    const encrypted = parsed.encryption !== null && parsed.encryption !== undefined;
    const ciphertextSha256 =
      typeof parsed.ciphertextSha256 === "string" ? parsed.ciphertextSha256 : undefined;
    // 新加密格式无 counts 头：counts 返回空对象，不编造数字
    if (!isPlainObject(parsed.counts) && !(encrypted && ciphertextSha256)) return null;
    const counts: Record<string, number> = {};
    if (isPlainObject(parsed.counts)) {
      for (const [k, v] of Object.entries(parsed.counts)) {
        if (isNonNegativeInt(v)) setOwnRecordValue(counts, k, v);
      }
    }
    return {
      schemaVersion: 2,
      exportedAt: typeof parsed.exportedAt === "number" ? parsed.exportedAt : undefined,
      counts,
      encrypted,
      payloadSha256: typeof parsed.payloadSha256 === "string" ? parsed.payloadSha256 : undefined,
      ciphertextSha256,
    };
  }
  if ((parsed.version === "1.0" || parsed.version === "1.1") && Array.isArray(parsed.categories) && Array.isArray(parsed.sites)) {
    const counts: Record<string, number> = { categories: parsed.categories.length, sites: parsed.sites.length };
    for (const key of BACKUP_DOMAIN_KEYS) {
      if (Array.isArray(parsed[key])) counts[key] = parsed[key].length;
    }
    return {
      schemaVersion: 1,
      exportedAt: typeof parsed.exportedAt === "number" ? parsed.exportedAt : undefined,
      counts,
      encrypted: false,
    };
  }
  return null;
}
