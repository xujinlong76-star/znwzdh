import { describe, it, expect } from 'vitest';
import {
  CROCKFORD_ALPHABET,
  decryptGenericPayloadV2,
  decryptGenericPayloadV2WithRecoveryKey,
  decryptVault,
  decryptVaultV2,
  decryptVaultV2WithRecoveryKey,
  encryptGenericPayloadV2,
  encryptVault,
  encryptVaultV2,
  formatRecoveryKey,
  generateRecoveryKey,
  isValidRecoveryKey,
  measureVaultDeriveMs,
  migrateVaultV1ToV2,
  normalizeRecoveryKey,
  parseVaultEnvelopeVersion,
  RECOVERY_KEY_ENTROPY_BYTES,
  RECOVERY_KEY_LENGTH_CHARS,
  rotateVaultKey,
  VAULT_V2_KDF_ITERATIONS,
  type EncryptedVaultEnvelope,
  type VaultItem,
} from '../src/index.ts';

describe('v2 金库信封：DEK + 双路径包裹 + 恢复密钥 + 600k KDF', () => {
  const sampleItems: VaultItem[] = [
    {
      id: 'jira-internal',
      title: '内部 Jira 敏捷看板',
      url: 'https://jira.corp.internal/secure/RapidBoard.jspa',
      description: '企业内网敏感敏捷研发任务看板',
      tags: ['内网', '研发'],
      isInternal: true,
    },
    {
      id: 'vault-prod-db',
      title: '生产环境只读控制台',
      url: 'https://10.10.20.100:8443/admin',
      isInternal: true,
    },
  ];

  it('口令加密后信封自带 600k KDF 参数与双路径 DEK 包裹，口令可解密还原', async () => {
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'SuperSecretDevPassword!2026');

    expect(envelope.version).toBe(2);
    expect(envelope.dekAlg).toBe('AES-256-GCM');
    expect(envelope.kdf).toEqual({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000 });
    expect(envelope.kdf.iterations).toBe(VAULT_V2_KDF_ITERATIONS);
    expect(envelope.itemCount).toBe(2);
    expect(envelope.cipherTextBase64).toBeTruthy();
    expect(envelope.ivHex.length).toBe(24); // 12 bytes = 24 hex
    // 两条包裹路径各有专属盐与 IV，互不相同
    expect(envelope.wrappedDek.password.saltHex.length).toBe(32);
    expect(envelope.wrappedDek.recovery.saltHex.length).toBe(32);
    expect(envelope.wrappedDek.password.saltHex).not.toBe(envelope.wrappedDek.recovery.saltHex);
    expect(envelope.wrappedDek.password.ivHex).not.toBe(envelope.wrappedDek.recovery.ivHex);
    expect(envelope.wrappedDek.password.cipherTextBase64).not.toBe(
      envelope.wrappedDek.recovery.cipherTextBase64,
    );
    // 数据密文不是口令直派生的结果：同一批数据两次加密的 DEK 与密文均不同
    const second = await encryptVaultV2(sampleItems, 'SuperSecretDevPassword!2026');
    expect(second.envelope.cipherTextBase64).not.toBe(envelope.cipherTextBase64);
    expect(second.recoveryKey).not.toBe(recoveryKey);

    const decrypted = await decryptVaultV2(envelope, 'SuperSecretDevPassword!2026');
    expect(decrypted.length).toBe(2);
    expect(decrypted[0]?.title).toBe('内部 Jira 敏捷看板');
    expect(decrypted[1]?.url).toBe('https://10.10.20.100:8443/admin');
  });

  it('恢复密钥是第二条开锁路径：生成即 24 字符 Crockford，可解密还原', async () => {
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'SuperSecretDevPassword!2026');

    expect(recoveryKey.length).toBe(24);
    expect(isValidRecoveryKey(recoveryKey)).toBe(true);
    for (const ch of recoveryKey) {
      expect(CROCKFORD_ALPHABET.includes(ch)).toBe(true);
    }

    const decrypted = await decryptVaultV2WithRecoveryKey(envelope, recoveryKey);
    expect(decrypted.length).toBe(2);
    expect(decrypted[0]?.title).toBe('内部 Jira 敏捷看板');
  });

  it('调用方传入的恢复密钥原样采用（归一化后），可用于开锁', async () => {
    const given = generateRecoveryKey();
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'Passw0rd!', given);
    expect(recoveryKey).toBe(given);
    const decrypted = await decryptVaultV2WithRecoveryKey(envelope, given);
    expect(decrypted.length).toBe(2);
  });

  it('恢复密钥规格钉死：32 符号 Crockford 字母表、15 字节熵 = 120 比特、24 字符', () => {
    // 派单规格逐项核对（commit 6 Step 4 恢复密钥实现核对）：
    // - 字母表恰为 32 符号 Crockford（排除 I/L/O/U），顺序逐字一致；
    // - 15 字节熵按 5 比特精确分组：24 字符 × 5 比特 = 120 比特，
    //   恰好编满、无填充、无需拒绝采样；
    // - I4 标注：「24 字符」为待确认假设（24 比特方案已被实现否决、熵太低），
    //   见 vault.ts 恢复密钥节注释；此处只钉实现口径，不写成用户定案。
    expect(CROCKFORD_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    expect(CROCKFORD_ALPHABET.length).toBe(32);
    expect(RECOVERY_KEY_ENTROPY_BYTES).toBe(15);
    expect(RECOVERY_KEY_LENGTH_CHARS).toBe(24);
    expect(RECOVERY_KEY_ENTROPY_BYTES * 8).toBe(RECOVERY_KEY_LENGTH_CHARS * 5);
    const keys = new Set(Array.from({ length: 20 }, () => generateRecoveryKey()));
    expect(keys.size).toBe(20);
    for (const key of keys) {
      expect(key.length).toBe(24);
      for (const ch of key) {
        expect(CROCKFORD_ALPHABET.includes(ch)).toBe(true);
      }
    }
  });

  it('恢复密钥格式：分组展示、归一化与非法格式校验', () => {
    const key = generateRecoveryKey();
    // 展示分组 6-6-6-6，加横杠后仍可校验通过
    const grouped = formatRecoveryKey(key);
    expect(grouped).toBe(`${key.slice(0, 6)}-${key.slice(6, 12)}-${key.slice(12, 18)}-${key.slice(18, 24)}`);
    expect(isValidRecoveryKey(grouped)).toBe(true);
    // 小写与空格同样归一化通过
    expect(isValidRecoveryKey(grouped.toLowerCase())).toBe(true);
    // Crockford 抄写口径：I/L 视为 1、O 视为 0
    expect(normalizeRecoveryKey('il o')).toBe('110');
    expect(isValidRecoveryKey('short')).toBe(false);
    expect(isValidRecoveryKey('AAAAAAAAAAAAAAAAAAAAAAAAA')).toBe(false); // 25 字符
    expect(isValidRecoveryKey('AAAAAAAAAAAAAAAAAAAAAAAU')).toBe(false); // U 不在字母表
    expect(isValidRecoveryKey('')).toBe(false);
  });

  it('错误口令 / 错误恢复密钥必须坚决拒绝', async () => {
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'CorrectPassword123');

    await expect(decryptVaultV2(envelope, 'WrongPassword456')).rejects.toThrow('金库解密失败');
    const wrongRecovery = generateRecoveryKey();
    expect(wrongRecovery).not.toBe(recoveryKey);
    await expect(decryptVaultV2WithRecoveryKey(envelope, wrongRecovery)).rejects.toThrow(
      '金库解密失败',
    );
    // 格式非法的恢复密钥在派生前即被拒绝
    await expect(decryptVaultV2WithRecoveryKey(envelope, 'not-a-key')).rejects.toThrow(
      '恢复密钥格式无效',
    );
  });

  it('密文、IV、包裹 DEK 任一被篡改，解密必须失败', async () => {
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'MyPassword');
    const password = 'MyPassword';

    const tamperedCipher: EncryptedVaultEnvelope = {
      ...envelope,
      cipherTextBase64:
        (envelope.cipherTextBase64[0] === 'A' ? 'B' : 'A') + envelope.cipherTextBase64.slice(1),
    };
    await expect(decryptVaultV2(tamperedCipher, password)).rejects.toThrow('金库解密失败');
    await expect(decryptVaultV2WithRecoveryKey(tamperedCipher, recoveryKey)).rejects.toThrow(
      '金库解密失败',
    );

    const tamperedIv: EncryptedVaultEnvelope = {
      ...envelope,
      ivHex: envelope.ivHex[0] === '0' ? `1${envelope.ivHex.slice(1)}` : `0${envelope.ivHex.slice(1)}`,
    };
    await expect(decryptVaultV2(tamperedIv, password)).rejects.toThrow('金库解密失败');

    const tamperedWrapped: EncryptedVaultEnvelope = {
      ...envelope,
      wrappedDek: {
        ...envelope.wrappedDek,
        password: {
          ...envelope.wrappedDek.password,
          cipherTextBase64:
            (envelope.wrappedDek.password.cipherTextBase64[0] === 'A' ? 'B' : 'A') +
            envelope.wrappedDek.password.cipherTextBase64.slice(1),
        },
      },
    };
    await expect(decryptVaultV2(tamperedWrapped, password)).rejects.toThrow('金库解密失败');
  });

  it('AAD 域隔离：口令包裹的 DEK 密文挪到恢复路径后无法开锁', async () => {
    const { envelope, recoveryKey } = await encryptVaultV2(sampleItems, 'MyPassword');
    const swapped: EncryptedVaultEnvelope = {
      ...envelope,
      wrappedDek: { ...envelope.wrappedDek, recovery: envelope.wrappedDek.password },
    };
    // 即使用正确恢复密钥，AAD 域（dek-wrap-recovery）与 KEK 均不匹配，必须失败
    await expect(decryptVaultV2WithRecoveryKey(swapped, recoveryKey)).rejects.toThrow(
      '金库解密失败',
    );
  });

  it('密钥轮换只重包 DEK：新口令与新恢复密钥可开锁，旧口令与旧恢复密钥失效，数据密文不变', async () => {
    const { envelope, recoveryKey: oldRecovery } = await encryptVaultV2(
      sampleItems,
      'OldPassword123',
    );
    const { envelope: rotated, recoveryKey: newRecovery } = await rotateVaultKey(
      envelope,
      'OldPassword123',
      'NewPassword456',
    );

    expect(rotated.version).toBe(2);
    expect(rotated.cipherTextBase64).toBe(envelope.cipherTextBase64); // 数据未重加密
    expect(rotated.ivHex).toBe(envelope.ivHex);
    expect(newRecovery).not.toBe(oldRecovery);
    expect(isValidRecoveryKey(newRecovery)).toBe(true);

    const decrypted = await decryptVaultV2(rotated, 'NewPassword456');
    expect(decrypted.length).toBe(2);
    const decryptedByRecovery = await decryptVaultV2WithRecoveryKey(rotated, newRecovery);
    expect(decryptedByRecovery.length).toBe(2);

    await expect(decryptVaultV2(rotated, 'OldPassword123')).rejects.toThrow('金库解密失败');
    await expect(decryptVaultV2WithRecoveryKey(rotated, oldRecovery)).rejects.toThrow(
      '金库解密失败',
    );
    // 轮换时旧口令错误必须拒绝，不泄露 DEK
    await expect(rotateVaultKey(envelope, 'WrongOldPassword', 'NewPassword456')).rejects.toThrow(
      '金库解密失败',
    );
  });

  it('v1 → v2 迁移：旧密文用旧口令解密后重封为 v2，两条路径均可开锁', async () => {
    const v1 = await encryptVault(sampleItems, 'MigrateMe123');
    expect(v1.version).toBe(1);
    // 旧路径仍可解 v1（回归）
    expect((await decryptVault(v1, 'MigrateMe123')).length).toBe(2);

    const { envelope, recoveryKey } = await migrateVaultV1ToV2(v1, 'MigrateMe123');
    expect(envelope.version).toBe(2);
    expect(envelope.kdf.iterations).toBe(600_000);
    expect(envelope.itemCount).toBe(2);
    expect((await decryptVaultV2(envelope, 'MigrateMe123')).length).toBe(2);
    expect((await decryptVaultV2WithRecoveryKey(envelope, recoveryKey)).length).toBe(2);

    // 非 v1 信封拒绝迁移
    const notV1 = { ...v1, version: 2 } as unknown as Parameters<typeof migrateVaultV1ToV2>[0];
    await expect(migrateVaultV1ToV2(notV1, 'MigrateMe123')).rejects.toThrow('仅支持从 v1 信封迁移');
    // 迁移时旧口令错误拒绝
    await expect(migrateVaultV1ToV2(v1, 'WrongPassword')).rejects.toThrow('金库解密失败');
  });

  it('通用 v2 信封：任意 JSON 双路径加解密', async () => {
    const diyConfig = {
      version: 3,
      viewMode: 'hybrid',
      pinnedCategoryIds: ['ai-tools', 'dev-frameworks'],
    };
    const { envelope, recoveryKey } = await encryptGenericPayloadV2(
      diyConfig,
      'DiyVaultSecretKey#2026',
      'navhub_home_diy_config_v3',
    );
    expect(envelope.version).toBe(2);
    expect(envelope.type).toBe('navhub_home_diy_config_v3');
    expect(envelope.kdf.iterations).toBe(600_000);

    const decrypted = await decryptGenericPayloadV2<typeof diyConfig>(
      envelope,
      'DiyVaultSecretKey#2026',
    );
    expect(decrypted.viewMode).toBe('hybrid');
    expect(decrypted.pinnedCategoryIds).toEqual(['ai-tools', 'dev-frameworks']);
    const byRecovery = await decryptGenericPayloadV2WithRecoveryKey<typeof diyConfig>(
      envelope,
      recoveryKey,
    );
    expect(byRecovery.version).toBe(3);
    await expect(decryptGenericPayloadV2(envelope, 'WrongPassword')).rejects.toThrow(
      '金库解密失败',
    );
  });

  it('parseVaultEnvelopeVersion 区分信封版本与同步版本', async () => {
    const v1 = await encryptVault(sampleItems, 'VersionCheck1');
    const { envelope: v2 } = await encryptVaultV2(sampleItems, 'VersionCheck1');
    expect(parseVaultEnvelopeVersion(JSON.stringify(v1))).toBe(1);
    expect(parseVaultEnvelopeVersion(JSON.stringify(v2))).toBe(2);
    expect(parseVaultEnvelopeVersion('not json')).toBeNull();
    expect(parseVaultEnvelopeVersion('{"version":"2"}')).toBeNull();
    expect(parseVaultEnvelopeVersion('{}')).toBeNull();
  });

  it('空口令在 v2 各入口均被禁止，非法恢复密钥在加密时被拒绝', async () => {
    await expect(encryptVaultV2(sampleItems, '')).rejects.toThrow('密码不能为空');
    await expect(encryptVaultV2(sampleItems, 'Passw0rd!', 'bad-key')).rejects.toThrow(
      '恢复密钥格式无效',
    );
    const { envelope } = await encryptVaultV2(sampleItems, 'Passw0rd!');
    await expect(decryptVaultV2(envelope, '')).rejects.toThrow('密码不能为空');
    await expect(rotateVaultKey(envelope, 'Passw0rd!', '')).rejects.toThrow('密码不能为空');
  });

  it('KDF 下限（F4）：iterations < 100,000 或 > 2,000,000 的信封在解包前被拒', async () => {
    const { envelope } = await encryptVaultV2(sampleItems, 'Passw0rd!');
    for (const iterations of [1, 99_999, 2_000_001]) {
      const weak: EncryptedVaultEnvelope = {
        ...envelope,
        kdf: { ...envelope.kdf, iterations },
      };
      await expect(decryptVaultV2(weak, 'Passw0rd!')).rejects.toThrow('金库信封 KDF 参数非法');
      await expect(rotateVaultKey(weak, 'Passw0rd!', 'NewPassw0rd!')).rejects.toThrow(
        '金库信封 KDF 参数非法',
      );
    }
  });

  it('轮换升级 KDF（F4）：100k 兼容下限的旧信封轮换后升到 600k 且 envelope.kdf 同步回写', async () => {
    // 手工封一个 kdf.iterations=100,000 的合法旧信封（生成端已恒为 600k，
    // 只能按 v2 格式用 WebCrypto 原语复刻：DEK 加密数据 + 双路径包裹）。
    const subtle = globalThis.crypto.subtle;
    const enc = new TextEncoder();
    const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');
    const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
    const wrapLegacy = async (
      dek: Parameters<typeof subtle.wrapKey>[1],
      password: string,
      purpose: 'dek-wrap-password' | 'dek-wrap-recovery',
    ) => {
      const salt = new Uint8Array(16);
      globalThis.crypto.getRandomValues(salt);
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const material = await subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, [
        'deriveKey',
      ]);
      const kek = await subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['wrapKey', 'unwrapKey'],
      );
      const wrapped = await subtle.wrapKey('raw', dek, kek, {
        name: 'AES-GCM',
        iv,
        additionalData: enc.encode(`navhub:e2ee:v2:${purpose}`),
      });
      return {
        saltHex: toHex(salt),
        ivHex: toHex(iv),
        cipherTextBase64: toB64(new Uint8Array(wrapped)),
      };
    };
    const dek = (await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
      'encrypt',
      'decrypt',
    ])) as Parameters<typeof subtle.wrapKey>[1];
    const dataIv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(dataIv);
    const cipher = await subtle.encrypt(
      { name: 'AES-GCM', iv: dataIv, additionalData: enc.encode('navhub:e2ee:v2:data') },
      dek,
      enc.encode(JSON.stringify(sampleItems)),
    );
    const oldRecovery = generateRecoveryKey();
    const legacy: EncryptedVaultEnvelope = {
      version: 2,
      cipherTextBase64: toB64(new Uint8Array(cipher)),
      ivHex: toHex(dataIv),
      itemCount: sampleItems.length,
      updatedAt: Date.now(),
      dekAlg: 'AES-256-GCM',
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 100_000 },
      wrappedDek: {
        password: await wrapLegacy(dek, 'OldPassword123', 'dek-wrap-password'),
        recovery: await wrapLegacy(dek, normalizeRecoveryKey(oldRecovery), 'dek-wrap-recovery'),
      },
    };
    // 兼容下限本身合法：旧信封可正常开锁
    expect((await decryptVaultV2(legacy, 'OldPassword123')).length).toBe(2);

    const { envelope: rotated, recoveryKey: newRecovery } = await rotateVaultKey(
      legacy,
      'OldPassword123',
      'NewPassword456',
    );
    expect(rotated.kdf).toEqual({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000 });
    expect(rotated.cipherTextBase64).toBe(legacy.cipherTextBase64); // 数据未重加密
    expect((await decryptVaultV2(rotated, 'NewPassword456')).length).toBe(2);
    expect((await decryptVaultV2WithRecoveryKey(rotated, newRecovery)).length).toBe(2);
    await expect(decryptVaultV2(rotated, 'OldPassword123')).rejects.toThrow('金库解密失败');
    await expect(decryptVaultV2WithRecoveryKey(rotated, oldRecovery)).rejects.toThrow(
      '金库解密失败',
    );
  });

  it('600k KDF 派生耗时可度量（打印实测值，不设硬性耗时断言）', async () => {
    const ms100k = await measureVaultDeriveMs('PerfProbePassword!');
    const ms600k = await measureVaultDeriveMs('PerfProbePassword!', VAULT_V2_KDF_ITERATIONS);
    // eslint-disable-next-line no-console
    console.log(`[vault-v2-perf] PBKDF2-SHA256 100k: ${ms100k.toFixed(1)} ms, 600k: ${ms600k.toFixed(1)} ms`);
    expect(ms100k).toBeGreaterThan(0);
    expect(ms600k).toBeGreaterThan(0);
    expect(ms600k).toBeGreaterThan(ms100k);
  });
});
