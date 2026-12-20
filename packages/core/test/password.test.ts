import { describe, expect, it } from "vitest";
import {
  COMMON_WEAK_PASSWORDS,
  generateNumericCode,
  generateToken,
  hashPassword,
  hashToken,
  isCommonWeakPassword,
  SCRYPT_DEFAULTS,
  MAX_SCRYPT_MAXMEM_BYTES,
  validatePassword,
  verifyPassword,
} from "../src/password.ts";

/**
 * 口令哈希与会话令牌原语。
 *
 * 覆盖 OWASP 口径的关键不变量：
 *  - 同一口令两次哈希结果不同（独立盐）；
 *  - 正确口令校验通过、错误口令拒绝；
 *  - 损坏/旧格式哈希不抛错，表现为「密码错误」；
 *  - 令牌生成是密码学安全且可哈希比对。
 */
describe("password 原语", () => {
  it("同一口令两次哈希结果不同（独立盐）", async () => {
    const a = await hashPassword("correct horse battery staple");
    const b = await hashPassword("correct horse battery staple");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
  });

  it("正确口令校验通过", async () => {
    const hash = await hashPassword("S3cret-Passw0rd!");
    await expect(verifyPassword("S3cret-Passw0rd!", hash)).resolves.toBe(true);
  });

  it("错误口令被拒绝", async () => {
    const hash = await hashPassword("S3cret-Passw0rd!");
    await expect(verifyPassword("wrong-password", hash)).resolves.toBe(false);
  });

  it("损坏/旧格式哈希不抛错，表现为密码错误", async () => {
    await expect(verifyPassword("anything", "not-a-hash")).resolves.toBe(false);
    await expect(verifyPassword("anything", "md5$deadbeef")).resolves.toBe(false);
    await expect(verifyPassword("anything", "scrypt$abc$def$ghi$jkl$mno")).resolves.toBe(false);
    await expect(verifyPassword("", "")).resolves.toBe(false);
  });

  it("validatePassword 按长度与字节数判定", () => {
    expect(validatePassword("short")).not.toBeNull();
    expect(validatePassword("")).not.toBeNull();
    expect(validatePassword("a".repeat(129))).not.toBeNull();
    expect(validatePassword("a".repeat(128))).toBeNull();
    // 中文按字节计：8 个中文字符 = 24 字节，未超上限
    expect(validatePassword("中".repeat(8))).toBeNull();
  });

  it("generateToken 生成 URL 安全且每次不同", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(generateToken(16).length).toBeGreaterThan(16);
  });

  it("generateNumericCode 生成指定位数纯数字", () => {
    const code = generateNumericCode(6);
    expect(code).toHaveLength(6);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(generateNumericCode(4)).toMatch(/^[0-9]{4}$/);
  });

  it("hashToken 对同一输入稳定、不同输入不同", () => {
    expect(hashToken("abc")).toBe(hashToken("abc"));
    expect(hashToken("abc")).not.toBe(hashToken("abd"));
    expect(hashToken("abc")).toMatch(/^[0-9a-f]{64}$/);
  });
});

/**
 * R53：p=2 升级评估结论的测试钉子。
 *  - 新哈希默认用 p=2（实测 p=1 约 63ms / p=2 约 112ms / p=4 约 196ms，
 *    登录/注册/重置是低频人工操作，p=2 的额外 50ms 可接受）；
 *  - 旧 p=1 哈希仍可校验：verifyPassword 从哈希串自描述的 N/r/p 取参，
 *    不依赖当前默认值，因此升 p 不会把已注册用户锁在门外。
 */
describe("R53 scrypt p 参数升级", () => {
  it("新哈希默认 p=2", async () => {
    expect(SCRYPT_DEFAULTS.p).toBe(2);
    const hash = await hashPassword("S3cret-Passw0rd!");
    expect(hash.startsWith("scrypt$16384$8$2$")).toBe(true);
    await expect(verifyPassword("S3cret-Passw0rd!", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong-password", hash)).resolves.toBe(false);
  });

  it("旧 p=1 哈希仍可校验（升 p 不废弃旧格式）", async () => {
    const legacy = await hashPassword("S3cret-Passw0rd!", { p: 1 });
    expect(legacy.startsWith("scrypt$16384$8$1$")).toBe(true);
    await expect(verifyPassword("S3cret-Passw0rd!", legacy)).resolves.toBe(true);
    await expect(verifyPassword("wrong-password", legacy)).resolves.toBe(false);
  });

  it("p=4 哈希也可校验（maxmem 随 p 放大，不抛错）", async () => {
    const hash = await hashPassword("S3cret-Passw0rd!", { p: 4 });
    await expect(verifyPassword("S3cret-Passw0rd!", hash)).resolves.toBe(true);
  });
});

/**
 * R53：本地常见弱口令拒绝列表（静态常量，不外联）。
 * validatePassword 是注册/重置的共用入口（account.ts 两处调用），
 * 在此拦截即同时覆盖注册与重置两条路径。
 */
describe("R53 常见弱口令拒绝列表", () => {
  it("列表为代码内静态常量且规模足够", () => {
    expect(COMMON_WEAK_PASSWORDS.size).toBeGreaterThanOrEqual(100);
    for (const w of COMMON_WEAK_PASSWORDS) {
      expect(w).toBe(w.toLowerCase());
      expect(w.length).toBeGreaterThanOrEqual(4);
    }
  });

  it("8 位纯数字与常见弱口令被拒绝", () => {
    for (const weak of ["12345678", "password", "Password", "PASSWORD", "qwerty123", "1q2w3e4r", "88888888", "abc123", "letmein", "admin123", "woaini", "5201314"]) {
      expect(isCommonWeakPassword(weak)).toBe(true);
      expect(validatePassword(weak)).not.toBeNull();
    }
  });

  it("大小写变体同样被拒（比对时小写化）", () => {
    expect(validatePassword("QWERTY123")).not.toBeNull();
    expect(validatePassword("PassWord")).not.toBeNull();
  });

  it("强口令不受影响（精确匹配，不含子串即放行）", () => {
    expect(isCommonWeakPassword("correct-horse-battery-staple")).toBe(false);
    expect(validatePassword("correct-horse-battery-staple")).toBeNull();
    expect(validatePassword("S3cret-Passw0rd!")).toBeNull();
    // 含弱口令子串的长口令放行（只做精确匹配，避免误伤）
    expect(validatePassword("my-password-is-not-12345678-ok")).toBeNull();
  });
});


describe("scrypt 哈希参数资源上界", () => {
  const salt = Buffer.alloc(16, 1).toString("base64");
  const hash = Buffer.alloc(64, 2).toString("base64");

  it("verifyPassword 在进入 crypto.scrypt 前拒绝超大 N/r/p 与非法 N", async () => {
    await expect(verifyPassword("x", `scrypt$1073741824$8$2$${salt}$${hash}`)).resolves.toBe(false);
    await expect(verifyPassword("x", `scrypt$16384$1024$2$${salt}$${hash}`)).resolves.toBe(false);
    await expect(verifyPassword("x", `scrypt$16384$8$1024$${salt}$${hash}`)).resolves.toBe(false);
    await expect(verifyPassword("x", `scrypt$16383$8$2$${salt}$${hash}`)).resolves.toBe(false);
    const realP4 = await hashPassword("x", { p: 4 });
    await expect(verifyPassword("x", realP4)).resolves.toBe(true);
  });

  it("拒绝异常盐/派生哈希长度", async () => {
    const tinySalt = Buffer.alloc(2, 1).toString("base64");
    const hugeHash = Buffer.alloc(4096, 2).toString("base64");
    await expect(verifyPassword("x", `scrypt$16384$8$2$${tinySalt}$${hash}`)).resolves.toBe(false);
    await expect(verifyPassword("x", `scrypt$16384$8$2$${salt}$${hugeHash}`)).resolves.toBe(false);
  });

  it("hashPassword 不接受超出资源预算的自定义参数", async () => {
    await expect(hashPassword("x", { N: 131072 })).rejects.toThrow(RangeError);
    await expect(hashPassword("x", { maxmem: MAX_SCRYPT_MAXMEM_BYTES * 8 })).rejects.toThrow(RangeError);
    await expect(hashPassword("x", { p: 4 })).resolves.toMatch(/^scrypt\$16384\$8\$4\$/);
  });
});
