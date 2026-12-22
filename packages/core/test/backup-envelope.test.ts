/**
 * P1-5 线A：备份信封 v2（core 纯函数层）。
 *
 * 信封 = 明文头（schemaVersion/exportedAt/counts）+ 规范化载荷 sha256 +
 * 可选 AES-256-GCM 加密载荷（PBKDF2-SHA256 派生，参数入头自描述）。
 * 校验链：结构 → 版本兼容 → 哈希/GCM 解密 → counts 与数组长度比对。
 * v1 旧包兼容恢复并申报 unverified-legacy，不冒充已校验。
 */
import { describe, expect, it } from "vitest";
import {
  createBackupEnvelope,
  inspectBackupEnvelopeHeader,
  openBackupEnvelope,
  rewrapBackupEnvelope,
} from "../src/backup-envelope.ts";

const PAYLOAD = {
  categories: [
    { id: "cat-1", title: "分类甲", slug: "cat-1", description: null, sort: 0 },
    { id: "cat-2", title: "分类乙", slug: "cat-2", description: "乙", sort: 1 },
  ],
  sites: [
    {
      id: "site-1",
      title: "站点甲",
      url: "https://a.example.com",
      description: "甲站",
      categoryId: "cat-1",
      tags: ["x"],
      icon: null,
      enabled: true,
      createdAt: 1700000000000,
    },
    {
      id: "site-2",
      title: "站点乙",
      url: "https://b.example.com",
      description: null,
      categoryId: "cat-2",
      tags: [],
      icon: null,
      enabled: false,
      createdAt: 1700000001000,
    },
  ],
};

const OLD_PASS = "old-backup-passphrase-1";
const NEW_PASS = "new-backup-passphrase-2";
// 测试用迭代数取恢复端兼容下限 100k 加速（F4 后低于下限的包会被恢复端
// 拒绝，夹具不得再用 1000 这类弱参数）；生产默认 210k 由常量守卫另行钉住
const FAST = { iterations: 100_000 };

describe("明文信封", () => {
  it("创建→打开：verified，载荷逐域一致", async () => {
    const json = await createBackupEnvelope(PAYLOAD, { exportedAt: 1700000002000 });
    const opened = await openBackupEnvelope(json);
    expect(opened.valid).toBe(true);
    expect(opened.integrity).toBe("verified");
    expect(opened.encrypted).toBe(false);
    expect(opened.schemaVersion).toBe(2);
    expect(opened.backup?.categories).toEqual(PAYLOAD.categories);
    expect(opened.backup?.sites).toEqual(PAYLOAD.sites);
    expect(opened.backup?.exportedAt).toBe(1700000002000);
  });

  it("信封头：schemaVersion/counts/payloadSha256 齐全，counts 与数组一致", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    expect(pack.schemaVersion).toBe(2);
    expect(pack.encryption).toBeNull();
    expect(pack.counts).toEqual({ categories: 2, sites: 2 });
    expect(pack.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof pack.exportedAt).toBe("number");
  });

  it("篡改载荷一字节（改标题）→ hash_mismatch 拒绝", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    pack.payload.sites[0].title = "站点甲X";
    const opened = await openBackupEnvelope(JSON.stringify(pack));
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("hash_mismatch");
    expect(opened.backup).toBeUndefined();
  });

  it("截断（删尾部站点、JSON 闭合）→ 拒绝", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    pack.payload.sites.pop();
    const opened = await openBackupEnvelope(JSON.stringify(pack));
    expect(opened.valid).toBe(false);
    expect(opened.backup).toBeUndefined();
  });

  it("只改 counts（哈希仍对载荷成立）→ counts_mismatch 拒绝", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    pack.counts.sites = 3;
    const opened = await openBackupEnvelope(JSON.stringify(pack));
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("counts_mismatch");
  });

  it("重序列化（键序打乱）后仍 verified：哈希对规范化载荷计算", async () => {
    // 前端导出走 hubGet 解析后 JSON.stringify 重新拼文件，键序可能变化；
    // 哈希若对原始字节算，合法包会被误拒——规范化序列化是为此存在。
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    const shuffled = {
      payload: { sites: pack.payload.sites, categories: pack.payload.categories },
      payloadSha256: pack.payloadSha256,
      encryption: null,
      counts: { sites: 2, categories: 2 },
      exportedAt: pack.exportedAt,
      generator: pack.generator,
      schemaVersion: 2,
    };
    const opened = await openBackupEnvelope(JSON.stringify(shuffled));
    expect(opened.valid).toBe(true);
    expect(opened.integrity).toBe("verified");
  });

  it("未来版本 schemaVersion=3 → unsupported_version 拒绝", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD));
    pack.schemaVersion = 3;
    const opened = await openBackupEnvelope(JSON.stringify(pack));
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("unsupported_version");
  });

  it("非法 JSON / 非对象 → invalid_json", async () => {
    expect((await openBackupEnvelope("{not json")).code).toBe("invalid_json");
    expect((await openBackupEnvelope("null")).code).toBe("invalid_json");
    expect((await openBackupEnvelope('"str"')).code).toBe("invalid_json");
  });
});

describe("加密信封", () => {
  it("加密往返：对口令打开载荷逐域一致", async () => {
    const json = await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST });
    const pack = JSON.parse(json);
    expect(pack.encryption.alg).toBe("AES-256-GCM");
    expect(pack.encryption.kdf).toBe("PBKDF2-SHA256");
    expect(typeof pack.payload).toBe("string");
    expect(pack.payload).not.toContain("a.example.com");

    const opened = await openBackupEnvelope(json, { passphrase: OLD_PASS });
    expect(opened.valid).toBe(true);
    expect(opened.encrypted).toBe(true);
    expect(opened.backup?.sites).toEqual(PAYLOAD.sites);
    expect(opened.backup?.categories).toEqual(PAYLOAD.categories);
  });

  it("无口令 → passphrase_required；错口令 → decrypt_failed", async () => {
    const json = await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST });
    expect((await openBackupEnvelope(json)).code).toBe("passphrase_required");
    expect((await openBackupEnvelope(json, { passphrase: "" })).code).toBe("passphrase_required");
    expect((await openBackupEnvelope(json, { passphrase: "wrong-passphrase-9" })).code).toBe(
      "decrypt_failed",
    );
  });

  it("篡改密文一字节 → decrypt_failed（GCM 认证）", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    const bytes = Buffer.from(pack.payload, "base64");
    bytes[0] = bytes[0] ^ 0xff;
    pack.payload = bytes.toString("base64");
    const opened = await openBackupEnvelope(JSON.stringify(pack), { passphrase: OLD_PASS });
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("decrypt_failed");
  });

  it("加密包明文头不带 counts/payloadSha256（F5）：inspect 只拿到密文哈希", async () => {
    const json = await createBackupEnvelope(PAYLOAD, {
      passphrase: OLD_PASS,
      exportedAt: 1700000003000,
      ...FAST,
    });
    const header = inspectBackupEnvelopeHeader(json);
    expect(header?.schemaVersion).toBe(2);
    expect(header?.encrypted).toBe(true);
    expect(header?.counts).toEqual({});
    expect(header?.payloadSha256).toBeUndefined();
    expect(header?.ciphertextSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(header?.exportedAt).toBe(1700000003000);
  });

  it("KDF 下限/上限（F4）：iterations < 100,000 或 > 2,000,000 的包恢复端拒绝", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    for (const iterations of [1, 99_999, 2_000_001, 10_000_000]) {
      const tampered = { ...pack, encryption: { ...pack.encryption, iterations } };
      const opened = await openBackupEnvelope(JSON.stringify(tampered), { passphrase: OLD_PASS });
      expect(opened.valid).toBe(false);
      expect(opened.code).toBe("invalid_structure");
    }
    // 生成端不许产出恢复端会拒绝的弱参数包
    await expect(
      createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, iterations: 1000 }),
    ).rejects.toThrow("备份信封 KDF 迭代数无效");
  });

  it("同一载荷两次加密密文不同（随机盐+IV）", async () => {
    const a = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    const b = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    expect(a.payload).not.toBe(b.payload);
    expect(a.encryption.salt).not.toBe(b.encryption.salt);
    expect(a.encryption.iv).not.toBe(b.encryption.iv);
    // 明文头不再带明文载荷哈希；密文哈希随随机盐/IV 不同而不同
    expect(a.payloadSha256).toBeUndefined();
    expect(b.payloadSha256).toBeUndefined();
    expect(a.counts).toBeUndefined();
    expect(a.ciphertextSha256).not.toBe(b.ciphertextSha256);
  });
});

describe("旧加密格式双认（F5 过渡）", () => {
  it("带 counts+payloadSha256 的旧加密包仍可打开", async () => {
    const plain = JSON.parse(await createBackupEnvelope(PAYLOAD));
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    // 还原旧格式头：删密文哈希，补回 counts + 明文载荷哈希
    delete pack.ciphertextSha256;
    pack.counts = plain.counts;
    pack.payloadSha256 = plain.payloadSha256;
    const opened = await openBackupEnvelope(JSON.stringify(pack), { passphrase: OLD_PASS });
    expect(opened.valid).toBe(true);
    expect(opened.backup?.sites).toEqual(PAYLOAD.sites);
    const header = inspectBackupEnvelopeHeader(JSON.stringify(pack));
    expect(header?.counts).toEqual({ categories: 2, sites: 2 });
  });

  it("新格式篡改 ciphertextSha256 → decrypt_failed", async () => {
    const pack = JSON.parse(await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST }));
    pack.ciphertextSha256 = "0".repeat(64);
    const opened = await openBackupEnvelope(JSON.stringify(pack), { passphrase: OLD_PASS });
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("decrypt_failed");
  });
});

describe("rewrap 密钥轮换", () => {
  it("轮换后新包新口令可打开、旧口令拒绝；轮换前另一旧包仍可凭旧口令打开", async () => {
    const packA = await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST });
    const packB = await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST });

    const rewrapped = await rewrapBackupEnvelope(packA, OLD_PASS, NEW_PASS, FAST);
    expect(rewrapped.valid).toBe(true);
    expect(rewrapped.json).toBeTruthy();

    const withNew = await openBackupEnvelope(rewrapped.json!, { passphrase: NEW_PASS });
    expect(withNew.valid).toBe(true);
    expect(withNew.backup?.sites).toEqual(PAYLOAD.sites);

    const withOld = await openBackupEnvelope(rewrapped.json!, { passphrase: OLD_PASS });
    expect(withOld.valid).toBe(false);
    expect(withOld.code).toBe("decrypt_failed");

    const oldPackB = await openBackupEnvelope(packB, { passphrase: OLD_PASS });
    expect(oldPackB.valid).toBe(true);
  });

  it("旧口令错误 → rewrap 拒绝且不产出新包", async () => {
    const pack = await createBackupEnvelope(PAYLOAD, { passphrase: OLD_PASS, ...FAST });
    const rewrapped = await rewrapBackupEnvelope(pack, "wrong-passphrase-9", NEW_PASS, FAST);
    expect(rewrapped.valid).toBe(false);
    expect(rewrapped.code).toBe("decrypt_failed");
    expect(rewrapped.json).toBeUndefined();
  });

  it("明文包 rewrap → 变成加密包且可打开", async () => {
    const pack = await createBackupEnvelope(PAYLOAD);
    const rewrapped = await rewrapBackupEnvelope(pack, undefined, NEW_PASS, FAST);
    expect(rewrapped.valid).toBe(true);
    const opened = await openBackupEnvelope(rewrapped.json!, { passphrase: NEW_PASS });
    expect(opened.valid).toBe(true);
    expect(opened.encrypted).toBe(true);
  });
});

describe("v1 兼容", () => {
  const v1 = {
    version: "1.0",
    generator: "58q8 2026 Sovereign Backup Engine",
    exportedAt: 1700000000000,
    categories: PAYLOAD.categories,
    sites: PAYLOAD.sites,
    stats: { categoryCount: 2, siteCount: 2 },
  };

  it("v1 包可打开并申报 unverified-legacy", async () => {
    const opened = await openBackupEnvelope(JSON.stringify(v1));
    expect(opened.valid).toBe(true);
    expect(opened.integrity).toBe("unverified-legacy");
    expect(opened.schemaVersion).toBe(1);
    expect(opened.backup?.sites).toEqual(PAYLOAD.sites);
  });

  it("v1 stats 与数组不一致 → counts_mismatch 拒绝", async () => {
    const truncated = { ...v1, sites: [PAYLOAD.sites[0]] };
    const opened = await openBackupEnvelope(JSON.stringify(truncated));
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("counts_mismatch");
  });

  it("v1 缺数组 → invalid_structure 拒绝", async () => {
    const opened = await openBackupEnvelope(JSON.stringify({ version: "1.0", categories: [] }));
    expect(opened.valid).toBe(false);
    expect(opened.code).toBe("invalid_structure");
  });

  it("inspect 对 v1 申报 schemaVersion=1 与数组计数", () => {
    const header = inspectBackupEnvelopeHeader(JSON.stringify(v1));
    expect(header?.schemaVersion).toBe(1);
    expect(header?.encrypted).toBe(false);
    expect(header?.counts).toEqual({ categories: 2, sites: 2 });
  });
});
