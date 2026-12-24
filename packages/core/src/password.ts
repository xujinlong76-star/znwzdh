/**
 * 口令哈希与会话令牌原语。
 *
 * 为什么放 core 而不是 api：注册、找回密码、next-auth 凭证登录三条链路
 * 都要用同一套哈希口径；放 core 才能让前后端（含 web-overlay 的 BFF）共用。
 *
 * 算法依据 OWASP Password Storage Cheat Sheet：
 *  - 首选 Argon2id；Node 内置 crypto 没有 argon2，退而求其次用 **scrypt**；
 *  - scrypt 最低可接受参数 N=2^13, r=8, p=10；这里取 N=2^14, r=8, p=2（32 MiB，
 *    单次哈希约 110ms，见下次策略评审的实测：p=1 约 63ms / p=2 约 112ms /
 *    p=4 约 196ms；登录/注册/重置是低频人工操作，p=2 的额外 50ms 可接受，
 *    离线猜解成本翻倍；p=4 再翻倍但内存 64 MiB 且收益递减，暂不取）；
 *  - 每个口令独立随机盐，杜绝彩虹表；比较用 timingSafeEqual 防时序泄露。
 *  - **升 p 不影响旧哈希校验**：verifyPassword 从哈希串自描述的 N/r/p 取参，
 *    p=1 的旧哈希照常校验（见 password.test.ts「旧 p=1 哈希仍可校验」）。
 *    只有新注册/重置产生的哈希用新参数。
 *
 * 存储格式（可自描述，便于将来换算法/升参数）：
 *   scrypt$<N>$<r>$<p>$<saltBase64>$<hashBase64>
 */
import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * scrypt 的 Promise 封装。
 *
 * 不用 promisify：crypto.scrypt 是重载函数，promisify 的推断在部分 TS 版本下
 * 会丢掉 options 重载（表现为「No overload matches」）。手写包装最稳。
 */
function scryptAsync(
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export const SCRYPT_DEFAULTS = {
  N: 16_384, // 2^14
  r: 8,
  p: 2,
  keylen: 64,
  /** scrypt 需要约 128 * N * r * p 字节的内存上限；留 2 倍余量，否则 Node 会抛 ERR_OOM */
  maxmem: 128 * 16_384 * 8 * 2 /* p */ * 2 /* 余量 */,
} as const;

/** 单次校验允许的 scrypt 资源上界；存储哈希参数视为不可信输入。 */
export const MAX_SCRYPT_MAXMEM_BYTES = 128 * 1024 * 1024;
const MIN_SCRYPT_MAXMEM_BYTES = 32 * 1024 * 1024;

function isSafeScryptParams(N: number, r: number, p: number, keylen: number, maxmem: number): boolean {
  if (!Number.isSafeInteger(N) || N < 1_024 || N > 16_384 || (N & (N - 1)) !== 0) return false;
  if (!Number.isSafeInteger(r) || r < 1 || r > 8) return false;
  if (!Number.isSafeInteger(p) || p < 1 || p > 4) return false;
  if (!Number.isSafeInteger(keylen) || keylen < 16 || keylen > 128) return false;
  if (!Number.isSafeInteger(maxmem) || maxmem < MIN_SCRYPT_MAXMEM_BYTES || maxmem > MAX_SCRYPT_MAXMEM_BYTES) return false;
  // 约束验证阶段计算出的 maxmem（128*N*r*p*2）不超过硬上限。
  return 128 * N * r * p * 2 <= MAX_SCRYPT_MAXMEM_BYTES;
}

export interface PasswordPolicy {
  /** 最小长度 */
  minLength: number;
  /** 最大长度（字节，scrypt 无硬上限但限制 DoS） */
  maxBytes: number;
}

/**
 * 默认口令强度策略。
 *
 * 刻意**不**做复杂度正则（大小写/数字/符号必须齐全）——OWASP 明确反对这种
 * 「看似安全实则把用户推向密码管理器外泄」的策略；长度 + 熵检查更实在。
 * 校验在字节层做（Buffer.byteLength），中文口令不会被按字符数误判。
 */
export const PASSWORD_POLICY: PasswordPolicy = { minLength: 8, maxBytes: 128 };

/**
 * 本地常见弱口令拒绝列表（R53 改进点 2）。
 *
 * 来源：RockYou / NCSC / SecLists 等公开榜单的高频项 + 数字序列 + 键盘位移
 * + 中文语境常见项（5201314、woaini 等）的交集子集，全部小写存放，
 * 比对时同样小写化（"Password" 与 "password" 同判）。
 *
 * 刻意只放代码内静态常量，不做外联下载/在线查询（注册/重置是高频入口，
 * 外部依赖一旦抖动会把正常用户挡在门外；也不把用户口令发往第三方）。
 * 局限：静态表拦不住榜单外的已泄露口令——后续如需覆盖泄露库，须另做
 * k-匿名在线检查并先过隐私评审，不得直接把本表换成外联。
 * 只做精确匹配，不做「包含即拒」：含弱口令子串的长口令（如正确 horse
 * battery staple 式）仍放行，避免误伤。
 */
export const COMMON_WEAK_PASSWORDS: ReadonlySet<string> = new Set([
  // 纯数字序列与重复数字（8 位纯数字是审计点名的弱口令形态）
  "12345678", "123456789", "1234567890", "1234567", "123456", "12345",
  "111111", "1111111", "11111111", "000000", "0000000", "00000000",
  "123123", "123321", "112233", "121212", "123654", "987654321", "98765432",
  "222222", "333333", "444444", "555555", "666666", "777777", "888888",
  "999999", "88888888", "66666666", "5201314", "1314520", "520520",
  // 键盘位移与字母序列
  "qwerty", "qwerty123", "qwertyuiop", "asdfgh", "asdfghjkl", "zxcvbn",
  "zxcvbnm", "qazwsx", "1qaz2wsx", "1q2w3e4r", "1q2w3e", "qwe123",
  "qweasd", "qaz123", "123qwe", "1234qwer", "qwer1234",
  // 字母/字母+数字高频词
  "password", "password1", "password123", "passw0rd", "p@ssw0rd",
  "abc123", "abcdef", "abcdefg", "abcdefgh", "abcd1234", "1234abcd",
  "a123456", "aa123456", "123456a", "a12345678", "123456q", "q123456",
  "letmein", "admin", "admin123", "admin1234", "administrator",
  "root", "root123", "test", "test123", "user", "user123",
  "guest", "guest123", "hello", "hello123", "welcome", "welcome1",
  "welcome123", "changeme", "default", "login", "secret",
  "monkey", "dragon", "football", "baseball", "sunshine", "princess",
  "shadow", "master", "superman", "michael", "jordan", "charlie",
  "thomas", "jessica", "andrew", "daniel", "computer", "internet",
  "whatever", "freedom", "trustno1", "iloveyou", "iloveyou123",
  "starwars", "ninja", "mustang", "cookie", "pepper", "summer",
  "winter", "autumn", "killer", "hunter", "12345678910",
  // 中文语境常见项
  "woaini", "woaini123", "nihao", "nihao123", "zhongguo", "123456qq",
  "qq123456", "wang123",
]);

/** 口令是否落在本地常见弱口令表里（小写精确匹配） */
export function isCommonWeakPassword(password: string): boolean {
  if (typeof password !== "string") return false;
  return COMMON_WEAK_PASSWORDS.has(password.toLowerCase());
}

/** 校验口令是否满足策略；返回 null = 通过，否则返回可读原因 */
export function validatePassword(password: string, policy: PasswordPolicy = PASSWORD_POLICY): string | null {
  if (typeof password !== "string" || password.length < policy.minLength) {
    return `密码至少 ${policy.minLength} 个字符`;
  }
  if (Buffer.byteLength(password, "utf8") > policy.maxBytes) {
    return `密码过长（最多 ${policy.maxBytes} 字节）`;
  }
  if (isCommonWeakPassword(password)) {
    return "密码过于常见，请换一个更难猜的密码";
  }
  return null;
}

/** 生成自描述的 scrypt 哈希串 */
export async function hashPassword(
  password: string,
  params: { N?: number; r?: number; p?: number; keylen?: number; maxmem?: number } = {},
): Promise<string> {
  const p = { ...SCRYPT_DEFAULTS, ...params };
  if (!isSafeScryptParams(p.N, p.r, p.p, p.keylen, p.maxmem)) {
    throw new RangeError("scrypt 参数超出安全资源上限");
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, p.keylen, { N: p.N, r: p.r, p: p.p, maxmem: p.maxmem });
  return [
    "scrypt",
    String(p.N),
    String(p.r),
    String(p.p),
    salt.toString("base64"),
    derived.toString("base64"),
  ].join("$");
}

/**
 * 校验口令。任何解析失败都返回 false（不抛）——
 * 旧格式/损坏数据不应让登录接口 500，而应表现为「密码错误」。
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!isSafeScryptParams(N, r, p, 64, 128 * N * r * p * 2)) return false;
  // noUncheckedIndexedAccess：parts[4]/parts[5] 可能是 undefined，必须先收窄再进 Buffer.from
  const saltRaw = parts[4];
  const expectedRaw = parts[5];
  if (typeof saltRaw !== "string" || typeof expectedRaw !== "string") return false;
  const salt = Buffer.from(saltRaw, "base64");
  const expected = Buffer.from(expectedRaw, "base64");
  if (salt.length < 8 || salt.length > 64 || expected.length < 16 || expected.length > 128) return false;
  try {
    const derived = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
      // maxmem 必须随 p 放大：p=2 的哈希约需 128*N*r*p 字节；旧公式
      // 128*N*r*2 对 p=2 零余量，换 Node 版本/分配器可能直接抛错，
      // 表现为 p=2 新哈希无法登录。留 2 倍余量。
      maxmem: Math.min(MAX_SCRYPT_MAXMEM_BYTES, 128 * N * r * p * 2),
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * 生成密码学安全的随机令牌（URL 安全 base64）。
 * 用于邮箱验证链接 / 密码重置链接的主体。
 */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/**
 * 生成纯数字一次性验证码（邮箱验证用）。
 * 用 crypto.randomInt 而非 Math.random：后者可被预测，等于把验证码交给攻击者。
 */
export function generateNumericCode(digits = 6): string {
  let out = "";
  for (let i = 0; i < digits; i++) {
    out += String(randomInt(0, 10));
  }
  return out;
}

/**
 * 一次性令牌的哈希。
 *
 * 邮箱验证码 / 重置链接**绝不落库明文**：库里存 sha256，校验时对输入做同样哈希再比。
 * 这样即使库泄露，攻击者也无法直接用库里的值去重置别人密码。
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
