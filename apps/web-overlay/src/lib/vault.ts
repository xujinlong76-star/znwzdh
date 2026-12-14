// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/vault.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 本地优先零知识端到端加密金库引擎 (Zero-Knowledge E2EE Vault Engine)
 *
 * 核心设计目标：
 * 彻底消除企业与个人开发者对私密/内网书签（Jira、GitLab、内网 IP、未公开系统）泄露的担忧。
 * 基于通用 Web Crypto API（兼容 Node.js 20+ 与现代浏览器），
 * v1 采用 PBKDF2 (100,000 次哈希迭代) 派生主密钥 + AES-256-GCM 认证加密；
 * v2（EncryptedVaultEnvelope，见文件末尾）改用随机 256 位 DEK 加密数据，
 * DEK 再分别由「口令派生 KEK」与「恢复密钥派生 KEK」双路径包裹，
 * KDF 升级为 PBKDF2-SHA256 600,000 次，参数自带于信封内。
 * 密文支持端侧零知识加解密与跨端便携导入导出，服务端仅触碰密文 Blob，永无明文落盘风险。
 */

export interface VaultItem {
  id: string;
  title: string;
  url: string;
  description?: string;
  tags?: string[];
  category?: string;
  isInternal?: boolean;
  createdAt?: number;
  /** 参数化快捷链接（v1 本地 only）：归一后的前缀（小写、不含 `!`） */
  quickPrefix?: string;
  /** 参数化快捷链接模板：含恰好一个 `{q}` 的绝对 http(s) URL */
  templateUrl?: string;
}

export interface EncryptedVaultPayload {
  version: number;
  cipherTextBase64: string;
  ivHex: string;
  saltHex: string;
  itemCount: number;
  updatedAt: number;
}

export const PBKDF2_ITERATIONS = 100_000; // 兼顾安全性与客户端毫秒级性能
export const KEY_LENGTH_BITS = 256;
export const PBKDF2_HASH = 'SHA-256';
export const VAULT_SALT_LENGTH_BYTES = 16;
export const VAULT_IV_LENGTH_BYTES = 12;

/**
 * 取 Web Crypto 实例。
 *
 * Node 20+ 与所有现代浏览器都提供全局 crypto，但历史上浏览器只在
 * secure context 下暴露 window.crypto（file:// / 内网 http 部署时没有）。
 * 这里做双路探测，Node 侧走 globalThis，浏览器侧兼容 window 回退。
 * 该 shim 与前端镜像逐字节一致（见 scripts/core-mirrors.json），故两处行为相同。
 */
function getCrypto(): typeof globalThis.crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) {
    return globalThis.crypto;
  }
  // 不直接写 `window`：core 的 tsconfig 不含 DOM lib，Node 侧编译会 TS2304。
  // 通过 globalThis 形状探测拿 window，浏览器（非 secure context 下）仍能回退到 window.crypto。
  const maybeWindow = (globalThis as { window?: { crypto?: typeof globalThis.crypto } }).window;
  if (maybeWindow?.crypto) {
    return maybeWindow.crypto;
  }
  throw new Error('当前运行环境不支持 Web Cryptography API');
}

// 十六进制字符串 → 字节数组；非法格式抛错
function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("非法 hex 字符串");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// 字节数组 → 小写十六进制字符串
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Base64 字符串 → 字节数组（Node 用 Buffer，浏览器用 atob）
function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// 字节数组 → Base64 字符串（Node 用 Buffer，浏览器用 btoa）
function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export type VaultCryptoKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

/**
 * 基于主密码与盐值派生 AES-256-GCM 密钥。
 * iterations 默认 100_000（v1 口径，保持旧密文可解）；v2 信封调用方须显式传
 * 信封自带的 kdf.iterations（600_000），见 deriveWrappingKey。
 */
export async function deriveVaultKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<VaultCryptoKey> {

  const enc = new TextEncoder();
  const keyMaterial = await getCrypto().subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return getCrypto().subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: PBKDF2_HASH,
    },
    keyMaterial,
    { name: 'AES-GCM', length: KEY_LENGTH_BITS },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * 实验室：度量一次 PBKDF2 密钥派生耗时（毫秒）。
 * 仅做本地计时演示，不导出任何密钥材料。
 * iterations 默认 100_000（v1 口径）；传 VAULT_V2_KDF_ITERATIONS 可度量 600k 派生耗时。
 */
export async function measureVaultDeriveMs(
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<number> {
  const salt = new Uint8Array(VAULT_SALT_LENGTH_BYTES);
  getCrypto().getRandomValues(salt);
  const start = performance.now();
  await deriveVaultKey(password, salt, iterations);
  return performance.now() - start;
}
/**
 * 加密书签集合为零知识密文包
 */
export async function encryptVault(
  items: VaultItem[],
  passphrase: string
): Promise<EncryptedVaultPayload> {
  if (!passphrase || passphrase.trim().length === 0) {
    throw new Error('密码不能为空');
  }

  const salt = new Uint8Array(VAULT_SALT_LENGTH_BYTES);
  getCrypto().getRandomValues(salt);

  const iv = new Uint8Array(VAULT_IV_LENGTH_BYTES); // AES-GCM 标准 96 位初始化向量
  getCrypto().getRandomValues(iv);

  const key = await deriveVaultKey(passphrase, salt);

  const plaintextStr = JSON.stringify(items);
  const plaintextBytes = new TextEncoder().encode(plaintextStr);

  const cipherBuffer = await getCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    plaintextBytes
  );

  const cipherBytes = new Uint8Array(cipherBuffer);

  return {
    version: 1,
    cipherTextBase64: bytesToBase64(cipherBytes),
    ivHex: bytesToHex(iv),
    saltHex: bytesToHex(salt),
    itemCount: items.length,
    updatedAt: Date.now(),
  };
}

/**
 * 校验主密码并解密零知识金库
 */
export async function decryptVault(
  payload: EncryptedVaultPayload,
  passphrase: string
): Promise<VaultItem[]> {
  if (!passphrase || passphrase.trim().length === 0) {
    throw new Error('密码不能为空');
  }

  const salt = hexToBytes(payload.saltHex);
  const iv = hexToBytes(payload.ivHex);
  const cipherBytes = base64ToBytes(payload.cipherTextBase64);

  const key = await deriveVaultKey(passphrase, salt);

  try {
    const plainBuffer = await getCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
      },
      key,
      cipherBytes
    );

    const plainStr = new TextDecoder().decode(plainBuffer);
    const items = JSON.parse(plainStr);
    if (!Array.isArray(items)) {
      throw new Error('解密数据格式异常');
    }
    return items as VaultItem[];
  } catch {
    // 密码错误或数据被篡改时 AES-GCM 认证标签匹配失败
    throw new Error('金库解密失败：主密码不匹配或密文已被篡改');
  }
}

export interface EncryptedPayloadEnvelope {
  version: number;
  cipherTextBase64: string;
  ivHex: string;
  saltHex: string;
  type?: string;
  updatedAt: number;
}

/**
 * 通用端到端零知识认证加密函数 (AES-256-GCM + PBKDF2)
 */
export async function encryptGenericPayload<T>(
  data: T,
  passphrase: string,
  type = 'generic'
): Promise<EncryptedPayloadEnvelope> {
  if (!passphrase || passphrase.trim().length === 0) {
    throw new Error('密码不能为空');
  }

  const salt = new Uint8Array(VAULT_SALT_LENGTH_BYTES);
  getCrypto().getRandomValues(salt);

  const iv = new Uint8Array(VAULT_IV_LENGTH_BYTES);
  getCrypto().getRandomValues(iv);

  const key = await deriveVaultKey(passphrase, salt);

  const plaintextStr = JSON.stringify(data);
  const plaintextBytes = new TextEncoder().encode(plaintextStr);

  const cipherBuffer = await getCrypto().subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
    },
    key,
    plaintextBytes
  );

  const cipherBytes = new Uint8Array(cipherBuffer);

  return {
    version: 1,
    cipherTextBase64: bytesToBase64(cipherBytes),
    ivHex: bytesToHex(iv),
    saltHex: bytesToHex(salt),
    type,
    updatedAt: Date.now(),
  };
}

/**
 * 通用端到端零知识认证解密函数
 */
export async function decryptGenericPayload<T>(
  payload: EncryptedPayloadEnvelope,
  passphrase: string
): Promise<T> {
  if (!passphrase || passphrase.trim().length === 0) {
    throw new Error('密码不能为空');
  }

  const salt = hexToBytes(payload.saltHex);
  const iv = hexToBytes(payload.ivHex);
  const cipherBytes = base64ToBytes(payload.cipherTextBase64);

  const key = await deriveVaultKey(passphrase, salt);

  try {
    const plainBuffer = await getCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
      },
      key,
      cipherBytes
    );

    const plainStr = new TextDecoder().decode(plainBuffer);
    return JSON.parse(plainStr) as T;
  } catch {
    throw new Error('解密失败：主密码不匹配或密文已被篡改');
  }
}

// ============================================================================
// v2 信封：DEK + 双路径包裹 + 恢复密钥 + 600k KDF（EncryptedVaultEnvelope）
// ============================================================================
//
// 与 v1 的代差：
// - v1 是「口令直派生密钥加密数据」：换口令必须重加密全部数据，丢口令即丢数据。
// - v2 是「随机 DEK 加密数据，KEK 包裹 DEK」：口令/恢复密钥只包裹 DEK，
//   轮换口令只需重包 DEK（rotateVaultKey），数据密文不动；丢口令可用恢复密钥开锁。
// - KDF 参数自带于信封内（kdf 字段），v1 密文靠 version: 1 与 v2 的 version: 2 区分，
//   解包时一律以信封自带参数为准，不以代码常量为准。
// - AAD 域隔离：navhub:e2ee:v{version}:{purpose}，数据与两条 DEK 包裹路径各用各的域，
//   防止一条路径的密文被挪用到另一条路径。
// - 会话内持有的 DEK（unwrapKey 解出）一律 extractable: false，不可导出；
//   生成瞬间与轮换瞬间为 wrapKey('raw') 所需短暂可导出（WebCrypto 规定被包裹密钥
//   必须 extractable），包裹后立即丢弃引用，全程不调用 exportKey、不序列化 DEK。

/** v2 信封版本号（与 v1 的 version: 1 以信封版本区分）。 */
export const VAULT_ENVELOPE_VERSION = 2;
/** v2 KDF 迭代次数：PBKDF2-SHA256 600,000 次（OWASP 推荐量级）。 */
export const VAULT_V2_KDF_ITERATIONS = 600_000;
/** DEK 长度：AES-256-GCM。 */
export const VAULT_DEK_LENGTH_BITS = 256;
/** 恢复密钥长度：24 字符 Crockford Base32（约 120 比特熵）。 */
export const RECOVERY_KEY_LENGTH_CHARS = 24;
/** 恢复密钥熵：15 字节 = 120 比特 = 24 × 5 比特，恰好编满 24 个 Base32 字符，无填充。 */
export const RECOVERY_KEY_ENTROPY_BYTES = 15;

/** 信封自带的 KDF 参数（v2 固定为 PBKDF2-SHA256 600k；解包时以此为准）。 */
export interface VaultKdfParams {
  name: 'PBKDF2';
  hash: 'SHA-256';
  iterations: number;
}

export const VAULT_V2_KDF: VaultKdfParams = {
  name: 'PBKDF2',
  hash: 'SHA-256',
  iterations: VAULT_V2_KDF_ITERATIONS,
};

/**
 * v2 信封 KDF 兼容下限（安全审计 F4）：解包时 iterations 低于此值一律拒绝，
 * 防止被篡改/降级的信封把口令派生强度压到可暴力破解的量级。下限取 v1 的
 * 100,000 作为兼容线（不低于旧格式强度）；生成端恒为 VAULT_V2_KDF 的
 * 600,000，轮换时旧信封会被升级到生成端参数（见 rotateVaultKey）。
 */
export const VAULT_V2_KDF_MIN_ITERATIONS = 100_000;
/** v2 信封 KDF 上限：防恶意信封用天文数字迭代数拖死解包（DoS）。 */
export const VAULT_V2_KDF_MAX_ITERATIONS = 2_000_000;

/** 一条 DEK 包裹记录：KEK（口令或恢复密钥派生）包裹后的 DEK 密文 + 专属盐与 IV。 */
export interface WrappedDekEnvelope {
  saltHex: string;
  ivHex: string;
  cipherTextBase64: string;
}

/** v2 金库信封（书签集合）：DEK 加密数据 + 口令/恢复密钥双路径包裹 DEK。 */
export interface EncryptedVaultEnvelope {
  version: 2;
  cipherTextBase64: string;
  ivHex: string;
  itemCount: number;
  updatedAt: number;
  dekAlg: 'AES-256-GCM';
  kdf: VaultKdfParams;
  wrappedDek: {
    password: WrappedDekEnvelope;
    recovery: WrappedDekEnvelope;
  };
}

/** v2 通用信封（任意 JSON，如 DIY 工作台配置）：与金库信封同构，以 type 代 itemCount。 */
export interface EncryptedGenericEnvelopeV2 {
  version: 2;
  cipherTextBase64: string;
  ivHex: string;
  type: string;
  updatedAt: number;
  dekAlg: 'AES-256-GCM';
  kdf: VaultKdfParams;
  wrappedDek: {
    password: WrappedDekEnvelope;
    recovery: WrappedDekEnvelope;
  };
}

/** AAD 域隔离：`navhub:e2ee:v{version}:{purpose}`。purpose 取 'data' / 'dek-wrap-password' / 'dek-wrap-recovery'。 */
function vaultAad(version: number, purpose: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`navhub:e2ee:v${version}:${purpose}`);
}

function assertVaultKdfParams(kdf: VaultKdfParams): void {
  if (
    !kdf ||
    kdf.name !== 'PBKDF2' ||
    kdf.hash !== 'SHA-256' ||
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < VAULT_V2_KDF_MIN_ITERATIONS ||
    kdf.iterations > VAULT_V2_KDF_MAX_ITERATIONS
  ) {
    throw new Error('金库信封 KDF 参数非法');
  }
}

function assertPassphrase(passphrase: string): void {
  if (!passphrase || passphrase.trim().length === 0) {
    throw new Error('密码不能为空');
  }
}

/**
 * 生成 256 位 DEK。
 * extractable: true 仅为 wrapKey('raw') 所需——WebCrypto 规定被包裹的密钥必须可导出；
 * 生成后立即包裹、丢弃引用，全程不调用 exportKey，DEK 明文永不离开 WebCrypto。
 * 会话内持有的 DEK 一律来自 unwrapDek（extractable: false），不可导出。
 */
async function generateDek(): Promise<VaultCryptoKey> {
  return getCrypto().subtle.generateKey(
    { name: 'AES-GCM', length: VAULT_DEK_LENGTH_BITS },
    true,
    ['encrypt', 'decrypt'],
  );
}

/** 由口令/恢复密钥派生 KEK（仅 wrap/unwrap 用途；与 v1 的数据密钥用途分离）。 */
async function deriveWrappingKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  kdf: VaultKdfParams,
): Promise<VaultCryptoKey> {
  assertVaultKdfParams(kdf);
  const enc = new TextEncoder();
  const keyMaterial = await getCrypto().subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return getCrypto().subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: kdf.iterations, hash: kdf.hash },
    keyMaterial,
    { name: 'AES-GCM', length: KEY_LENGTH_BITS },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

/** 用 KEK 包裹 DEK（AES-GCM，AAD 按包裹路径隔离）。 */
async function wrapDek(
  dek: VaultCryptoKey,
  wrappingPassword: string,
  purpose: 'dek-wrap-password' | 'dek-wrap-recovery',
  kdf: VaultKdfParams,
): Promise<WrappedDekEnvelope> {
  const salt = new Uint8Array(VAULT_SALT_LENGTH_BYTES);
  getCrypto().getRandomValues(salt);
  const iv = new Uint8Array(VAULT_IV_LENGTH_BYTES);
  getCrypto().getRandomValues(iv);
  const kek = await deriveWrappingKey(wrappingPassword, salt, kdf);
  const wrapped = await getCrypto().subtle.wrapKey(
    'raw',
    dek,
    kek,
    { name: 'AES-GCM', iv, additionalData: vaultAad(VAULT_ENVELOPE_VERSION, purpose) },
  );
  return {
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    cipherTextBase64: bytesToBase64(new Uint8Array(wrapped)),
  };
}

/**
 * 用 KEK 解包 DEK。
 * extractable 默认 false：解密路径解出的 DEK 即会话内持有的 DEK，不可导出；
 * 轮换路径传 true（仅为随即重包所需，见 rotateVaultKey），重包后立即丢弃引用。
 */
async function unwrapDek(
  wrapped: WrappedDekEnvelope,
  wrappingPassword: string,
  purpose: 'dek-wrap-password' | 'dek-wrap-recovery',
  kdf: VaultKdfParams,
  extractable = false,
): Promise<VaultCryptoKey> {
  assertVaultKdfParams(kdf);
  const salt = hexToBytes(wrapped.saltHex);
  const iv = hexToBytes(wrapped.ivHex);
  const kek = await deriveWrappingKey(wrappingPassword, salt, kdf);
  return getCrypto().subtle.unwrapKey(
    'raw',
    base64ToBytes(wrapped.cipherTextBase64),
    kek,
    { name: 'AES-GCM', iv, additionalData: vaultAad(VAULT_ENVELOPE_VERSION, purpose) },
    { name: 'AES-GCM', length: VAULT_DEK_LENGTH_BITS },
    extractable,
    ['encrypt', 'decrypt'],
  );
}

// --- 恢复密钥：24 字符 Crockford Base32 -------------------------------------
//
// 规格「24 位恢复密钥」未说明是 24 字符还是 24 比特（侦察报告 §7 R13）：
// 24 比特（3 字节）熵太低、不可作恢复密钥，本实现按 24 字符（约 120 比特熵）做，
// 待 William 确认 24 字符 vs 24 比特后再定终版口径。
// Crockford 字母表排除 I/L/O/U，抄写时 I/L 视为 1、O 视为 0；校验一律先归一化。

export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 生成 24 字符恢复密钥（15 字节随机熵 → Crockford Base32，恰好 24 字符、无填充）。 */
export function generateRecoveryKey(): string {
  const bytes = new Uint8Array(RECOVERY_KEY_ENTROPY_BYTES);
  getCrypto().getRandomValues(bytes);
  let bits = 0;
  let bitCount = 0;
  let out = '';
  for (const b of bytes) {
    bits = (bits << 8) | b;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      out += CROCKFORD_ALPHABET[(bits >> bitCount) & 31];
    }
    bits &= (1 << bitCount) - 1;
  }
  if (out.length !== RECOVERY_KEY_LENGTH_CHARS) {
    throw new Error('恢复密钥生成失败：长度异常');
  }
  return out;
}

/** 归一化用户输入的恢复密钥：去空格/横杠、大写、I/L→1、O→0（Crockford 解码口径）。 */
export function normalizeRecoveryKey(input: string): string {
  return input
    .replace(/[\s-]/g, '')
    .toUpperCase()
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

/** 校验恢复密钥格式：归一化后须为 24 个 Crockford Base32 字符（只验格式，不验能否开锁）。 */
export function isValidRecoveryKey(input: string): boolean {
  if (typeof input !== 'string') return false;
  const normalized = normalizeRecoveryKey(input);
  if (normalized.length !== RECOVERY_KEY_LENGTH_CHARS) return false;
  for (const ch of normalized) {
    if (!CROCKFORD_ALPHABET.includes(ch)) return false;
  }
  return true;
}

/** 展示用分组：24 字符按 6-6-6-6 加横杠（仅展示，存储与校验一律用归一化后的 24 字符）。 */
export function formatRecoveryKey(key: string): string {
  const normalized = normalizeRecoveryKey(key);
  return [
    normalized.slice(0, 6),
    normalized.slice(6, 12),
    normalized.slice(12, 18),
    normalized.slice(18, 24),
  ].join('-');
}

// --- v2 封包 / 解包共用内核 --------------------------------------------------

interface SealedEnvelopeV2 {
  cipherTextBase64: string;
  ivHex: string;
  kdf: VaultKdfParams;
  wrappedDek: {
    password: WrappedDekEnvelope;
    recovery: WrappedDekEnvelope;
  };
  recoveryKey: string;
}

/** 以新 DEK 封包任意明文字节：数据 AES-GCM（AAD 'data'）+ DEK 双路径包裹。 */
async function sealEnvelopeV2(
  plaintext: Uint8Array<ArrayBuffer>,
  passphrase: string,
  recoveryKey?: string,
): Promise<SealedEnvelopeV2> {
  assertPassphrase(passphrase);
  const recovery = recoveryKey === undefined ? generateRecoveryKey() : recoveryKey;
  if (!isValidRecoveryKey(recovery)) {
    throw new Error('恢复密钥格式无效：须为 24 位 Crockford Base32 字符');
  }
  const normalizedRecovery = normalizeRecoveryKey(recovery);
  const kdf: VaultKdfParams = { ...VAULT_V2_KDF };
  const dek = await generateDek();
  const iv = new Uint8Array(VAULT_IV_LENGTH_BYTES);
  getCrypto().getRandomValues(iv);
  const cipherBuffer = await getCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: vaultAad(VAULT_ENVELOPE_VERSION, 'data') },
    dek,
    plaintext,
  );
  const wrappedPassword = await wrapDek(dek, passphrase, 'dek-wrap-password', kdf);
  const wrappedRecovery = await wrapDek(dek, normalizedRecovery, 'dek-wrap-recovery', kdf);
  return {
    cipherTextBase64: bytesToBase64(new Uint8Array(cipherBuffer)),
    ivHex: bytesToHex(iv),
    kdf,
    wrappedDek: { password: wrappedPassword, recovery: wrappedRecovery },
    recoveryKey: normalizedRecovery,
  };
}

type EnvelopeV2Like = {
  version: number;
  cipherTextBase64: string;
  ivHex: string;
  kdf: VaultKdfParams;
  wrappedDek: { password: WrappedDekEnvelope; recovery: WrappedDekEnvelope };
};

function assertEnvelopeV2(envelope: EnvelopeV2Like): void {
  if (
    !envelope ||
    envelope.version !== VAULT_ENVELOPE_VERSION ||
    typeof envelope.cipherTextBase64 !== 'string' ||
    typeof envelope.ivHex !== 'string' ||
    !envelope.wrappedDek ||
    !envelope.wrappedDek.password ||
    !envelope.wrappedDek.recovery
  ) {
    throw new Error('不是合法的 v2 金库信封');
  }
  assertVaultKdfParams(envelope.kdf);
}

/** 用口令路径解包 DEK 再解密数据；错密/篡改时抛与 v1 同口径的解密失败错。 */
async function openEnvelopeV2WithPassword(
  envelope: EnvelopeV2Like,
  passphrase: string,
): Promise<Uint8Array<ArrayBuffer>> {
  assertPassphrase(passphrase);
  assertEnvelopeV2(envelope);
  try {
    const dek = await unwrapDek(
      envelope.wrappedDek.password,
      passphrase,
      'dek-wrap-password',
      envelope.kdf,
    );
    const plainBuffer = await getCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: hexToBytes(envelope.ivHex),
        additionalData: vaultAad(VAULT_ENVELOPE_VERSION, 'data'),
      },
      dek,
      base64ToBytes(envelope.cipherTextBase64),
    );
    return new Uint8Array(plainBuffer);
  } catch (err) {
    if (err instanceof Error && err.message === '金库信封 KDF 参数非法') throw err;
    throw new Error('金库解密失败：主密码不匹配或密文已被篡改');
  }
}

/** 用恢复密钥路径解包 DEK 再解密数据；错钥/篡改时抛恢复密钥口径的解密失败错。 */
async function openEnvelopeV2WithRecoveryKey(
  envelope: EnvelopeV2Like,
  recoveryKey: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!isValidRecoveryKey(recoveryKey)) {
    throw new Error('恢复密钥格式无效：须为 24 位 Crockford Base32 字符');
  }
  assertEnvelopeV2(envelope);
  try {
    const dek = await unwrapDek(
      envelope.wrappedDek.recovery,
      normalizeRecoveryKey(recoveryKey),
      'dek-wrap-recovery',
      envelope.kdf,
    );
    const plainBuffer = await getCrypto().subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: hexToBytes(envelope.ivHex),
        additionalData: vaultAad(VAULT_ENVELOPE_VERSION, 'data'),
      },
      dek,
      base64ToBytes(envelope.cipherTextBase64),
    );
    return new Uint8Array(plainBuffer);
  } catch (err) {
    if (err instanceof Error && err.message === '金库信封 KDF 参数非法') throw err;
    throw new Error('金库解密失败：恢复密钥不匹配或密文已被篡改');
  }
}

/**
 * v2 加密书签集合：随机 DEK 加密数据，DEK 由口令与恢复密钥双路径包裹。
 * recoveryKey 不传时现场生成并随返回值返回（调用方须一次性展示给用户保存，
 * 恢复密钥只在生成时可见，服务端与本地均不存明文）。
 */
export async function encryptVaultV2(
  items: VaultItem[],
  passphrase: string,
  recoveryKey?: string,
): Promise<{ envelope: EncryptedVaultEnvelope; recoveryKey: string }> {
  const plaintext = new TextEncoder().encode(JSON.stringify(items));
  const sealed = await sealEnvelopeV2(plaintext, passphrase, recoveryKey);
  return {
    envelope: {
      version: VAULT_ENVELOPE_VERSION,
      cipherTextBase64: sealed.cipherTextBase64,
      ivHex: sealed.ivHex,
      itemCount: items.length,
      updatedAt: Date.now(),
      dekAlg: 'AES-256-GCM',
      kdf: sealed.kdf,
      wrappedDek: sealed.wrappedDek,
    },
    recoveryKey: sealed.recoveryKey,
  };
}

/** v2 口令解密书签集合。 */
export async function decryptVaultV2(
  envelope: EncryptedVaultEnvelope,
  passphrase: string,
): Promise<VaultItem[]> {
  const plainBytes = await openEnvelopeV2WithPassword(envelope, passphrase);
  const plainStr = new TextDecoder().decode(plainBytes);
  let items: unknown;
  try {
    items = JSON.parse(plainStr);
  } catch {
    throw new Error('解密数据格式异常');
  }
  if (!Array.isArray(items)) {
    throw new Error('解密数据格式异常');
  }
  return items as VaultItem[];
}

/** v2 恢复密钥解密书签集合（忘口令时的第二条开锁路径）。 */
export async function decryptVaultV2WithRecoveryKey(
  envelope: EncryptedVaultEnvelope,
  recoveryKey: string,
): Promise<VaultItem[]> {
  const plainBytes = await openEnvelopeV2WithRecoveryKey(envelope, recoveryKey);
  const plainStr = new TextDecoder().decode(plainBytes);
  let items: unknown;
  try {
    items = JSON.parse(plainStr);
  } catch {
    throw new Error('解密数据格式异常');
  }
  if (!Array.isArray(items)) {
    throw new Error('解密数据格式异常');
  }
  return items as VaultItem[];
}

/**
 * v1 → v2 迁移：先用 v1 路径（PBKDF2 100k、无 AAD）解密旧密文，
 * 再按 v2 封包。旧 v1 信封本身不删除（调用方决定何时丢弃），迁移后须用 v2 信封落库。
 */
export async function migrateVaultV1ToV2(
  payload: EncryptedVaultPayload,
  passphrase: string,
  recoveryKey?: string,
): Promise<{ envelope: EncryptedVaultEnvelope; recoveryKey: string }> {
  if (!payload || payload.version !== 1) {
    throw new Error('仅支持从 v1 信封迁移');
  }
  const items = await decryptVault(payload, passphrase);
  return encryptVaultV2(items, passphrase, recoveryKey);
}

/**
 * 密钥轮换：仅重包 DEK，不重加密数据。
 *
 * 选择理由：DEK 是 256 位随机密钥，会话内持有形态为 extractable: false、从不序列化，
 * 口令/恢复密钥泄露的威胁是「KEK 被推导出来解包 DEK」，重包即切断旧 KEK 的开锁能力；
 * 数据重加密是 O(n) 的全量密文重写，对轮换口令这一操作没有额外的安全收益，
 * 还会让密文整体变化、增大同步冲突面。轮换后旧口令与旧恢复密钥均立即失效，
 * 调用方须在 UI 文案里明示「旧恢复密钥已失效，请保存新恢复密钥」。
 * 例外：若 DEK 本身疑似泄露（如内存转储），仅重包不够，
 * 须 decrypt 后用 encryptVaultV2 全量重加密（换新 DEK）。
 */
export async function rotateVaultKey(
  envelope: EncryptedVaultEnvelope,
  oldPassphrase: string,
  newPassphrase: string,
  newRecoveryKey?: string,
): Promise<{ envelope: EncryptedVaultEnvelope; recoveryKey: string }> {
  assertPassphrase(oldPassphrase);
  assertPassphrase(newPassphrase);
  assertEnvelopeV2(envelope);
  let dek: VaultCryptoKey;
  try {
    // 轮换须随即重包同一 DEK，故以 extractable: true 解包（wrapKey 的硬性要求）；
    // 该 DEK 引用只活在本次轮换内，重包后立即丢弃，不调用 exportKey、不落盘。
    dek = await unwrapDek(
      envelope.wrappedDek.password,
      oldPassphrase,
      'dek-wrap-password',
      envelope.kdf,
      true,
    );
  } catch {
    throw new Error('金库解密失败：主密码不匹配或密文已被篡改');
  }
  const recovery = newRecoveryKey === undefined ? generateRecoveryKey() : newRecoveryKey;
  if (!isValidRecoveryKey(recovery)) {
    throw new Error('恢复密钥格式无效：须为 24 位 Crockford Base32 字符');
  }
  const normalizedRecovery = normalizeRecoveryKey(recovery);
  // 轮换即升级（安全审计 F4）：重包一律用当前生成端 KDF 参数，不沿用旧信封
  // 自带的 kdf——旧信封若是兼容下限量级（如 100k），轮换后升到 600k，
  // 且 envelope.kdf 必须同步回写，否则解包会按旧参数派生 KEK 而开不了锁。
  const kdf: VaultKdfParams = { ...VAULT_V2_KDF };
  const wrappedPassword = await wrapDek(dek, newPassphrase, 'dek-wrap-password', kdf);
  const wrappedRecovery = await wrapDek(dek, normalizedRecovery, 'dek-wrap-recovery', kdf);
  return {
    envelope: {
      ...envelope,
      kdf,
      wrappedDek: { password: wrappedPassword, recovery: wrappedRecovery },
      updatedAt: Date.now(),
    },
    recoveryKey: normalizedRecovery,
  };
}

/**
 * v2 通用加密（任意 JSON，如 DIY 工作台配置）：与金库信封同构，以 type 代 itemCount。
 * recoveryKey 不传时现场生成并返回，调用方须一次性展示保存。
 */
export async function encryptGenericPayloadV2<T>(
  data: T,
  passphrase: string,
  type = 'generic',
  recoveryKey?: string,
): Promise<{ envelope: EncryptedGenericEnvelopeV2; recoveryKey: string }> {
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const sealed = await sealEnvelopeV2(plaintext, passphrase, recoveryKey);
  return {
    envelope: {
      version: VAULT_ENVELOPE_VERSION,
      cipherTextBase64: sealed.cipherTextBase64,
      ivHex: sealed.ivHex,
      type,
      updatedAt: Date.now(),
      dekAlg: 'AES-256-GCM',
      kdf: sealed.kdf,
      wrappedDek: sealed.wrappedDek,
    },
    recoveryKey: sealed.recoveryKey,
  };
}

/** v2 通用口令解密。 */
export async function decryptGenericPayloadV2<T>(
  envelope: EncryptedGenericEnvelopeV2,
  passphrase: string,
): Promise<T> {
  const plainBytes = await openEnvelopeV2WithPassword(envelope, passphrase);
  return JSON.parse(new TextDecoder().decode(plainBytes)) as T;
}

/** v2 通用恢复密钥解密。 */
export async function decryptGenericPayloadV2WithRecoveryKey<T>(
  envelope: EncryptedGenericEnvelopeV2,
  recoveryKey: string,
): Promise<T> {
  const plainBytes = await openEnvelopeV2WithRecoveryKey(envelope, recoveryKey);
  return JSON.parse(new TextDecoder().decode(plainBytes)) as T;
}

/**
 * 从金库密文 JSON 字符串里读信封版本（供 /me/vault 管理页区分展示）。
 * 同步版本号（user_vault_sync.version）与信封版本（payload.version）是两回事：
 * 前者是服务端乐观并发计数，后者是加密信封格式版本。解析失败返回 null。
 */
export function parseVaultEnvelopeVersion(payloadJson: string): number | null {
  if (typeof payloadJson !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (parsed && typeof parsed === 'object' && 'version' in parsed) {
      const version = (parsed as { version: unknown }).version;
      return typeof version === 'number' && Number.isInteger(version) ? version : null;
    }
    return null;
  } catch {
    return null;
  }
}

