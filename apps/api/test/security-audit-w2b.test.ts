/**
 * 安全审计 W2b 收尾（R04/R05，2026-12-05）。
 *
 * 锁住的三件事：
 *  1. opt-out 合并为单一显式开关 NAVHUB_ALLOW_OPEN_MODE=1：只设它一个即同时
 *     满足 S-2 回环承认闸门与无签名身份闸门；两个旧开关仍为已废弃别名（兼容存量部署）。
 *  2. NAVHUB_IDENTITY_SIGNATURE_STRICT 代码默认值改为 true（只认 v2/v3）。
 *  3. 部署文件同步：根 docker-compose.yml 的 8787 只绑回环；
 *     docker-compose.standard.yml 与 .env.example 的 STRICT 默认值改为 1。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { assertIdentitySecurity } from "../src/security-readiness.ts";
import { loadConfig } from "../src/config.ts";

const VALID_SECRET = "0123456789abcdef0123456789abcdef";

const KEYS = [
  "NODE_ENV",
  "NAVHUB_SESSION_SECRET",
  "NAVHUB_PUBLIC_URL",
  "NAVHUB_AUTH_REQUIRED",
  "NAVHUB_IDENTITY_SECRET",
  "NAVHUB_IDENTITY_SIGNATURE_STRICT",
  "NAVHUB_ALLOW_OPEN_MODE",
  "NAVHUB_ALLOW_UNSIGNED_IDENTITY",
  "NAVHUB_ALLOW_INSECURE_LOCALHOST",
  "NAVHUB_ADMIN_TOKEN",
  "NAVHUB_MAIL_LOG_TRANSPORT_OK",
] as const;
const original = new Map<string, string | undefined>(
  KEYS.map((key) => [key, process.env[key]]),
);
const previous = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of KEYS) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.NODE_ENV = "test";
});

afterEach(() => {
  for (const key of KEYS) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previous.clear();
});

afterAll(() => {
  for (const key of KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  original.clear();
});

/** 生产开放模式的公共前置：强密钥 + 管理凭据 + SMTP 日志投递 opt-in。 */
function prodOpenModeBase() {
  process.env.NODE_ENV = "production";
  process.env.NAVHUB_SESSION_SECRET =
    "a-very-strong-production-secret-with-at-least-32-chars!";
  process.env.NAVHUB_ADMIN_TOKEN =
    "a-very-strong-admin-token-with-at-least-32-chars-ok";
  process.env.NAVHUB_PUBLIC_URL = "http://localhost:8787";
  process.env.NAVHUB_AUTH_REQUIRED = "0";
  process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = "1";
  delete process.env.NAVHUB_IDENTITY_SECRET;
}

describe("NAVHUB_ALLOW_OPEN_MODE 单一开关（R04 收尾）", () => {
  it("默认 false；1 开启；旧开关仍按别名解析", () => {
    expect(loadConfig().allowOpenMode).toBe(false);
    process.env.NAVHUB_ALLOW_OPEN_MODE = "1";
    expect(loadConfig().allowOpenMode).toBe(true);
    // 旧开关仍生效（已废弃别名），供存量部署过渡
    delete process.env.NAVHUB_ALLOW_OPEN_MODE;
    process.env.NAVHUB_ALLOW_UNSIGNED_IDENTITY = "1";
    expect(loadConfig().allowUnsignedIdentity).toBe(true);
    expect(loadConfig().allowOpenMode).toBe(false);
  });

  it("只设新开关：生产开放模式两道闸门一次通过，并打印警告", () => {
    prodOpenModeBase();
    process.env.NAVHUB_ALLOW_OPEN_MODE = "1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const config = loadConfig();
      expect(config.allowOpenMode).toBe(true);
      expect(() => assertIdentitySecurity(config, true)).not.toThrow();
      const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("NAVHUB_ALLOW_OPEN_MODE=1");
    } finally {
      warn.mockRestore();
    }
  });

  it("新开关直接调 assertIdentitySecurity：放行并警告点名新开关", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() =>
        assertIdentitySecurity(
          { authRequired: false, identitySecret: null, allowOpenMode: true },
          true,
        ),
      ).not.toThrow();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("NAVHUB_ALLOW_OPEN_MODE"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("不设任何开关：生产开放模式拒绝启动，报错点名新开关", () => {
    prodOpenModeBase();
    expect(() => loadConfig()).toThrow(/NAVHUB_ALLOW_OPEN_MODE/);
    expect(() =>
      assertIdentitySecurity(
        { authRequired: false, identitySecret: null },
        true,
      ),
    ).toThrow(/NAVHUB_ALLOW_OPEN_MODE/);
  });

  it("只设旧的 ALLOW_UNSIGNED：S-2 回环闸门仍拦（新开关才同时管两道门）", () => {
    prodOpenModeBase();
    process.env.NAVHUB_ALLOW_UNSIGNED_IDENTITY = "1";
    // 旧开关只承认「无签名身份」这一道；回环开放模式仍需 ALLOW_OPEN_MODE
    //（或旧的 ALLOW_INSECURE_LOCALHOST）另行承认
    expect(() => loadConfig()).toThrow(/NAVHUB_ALLOW_OPEN_MODE/);
  });

  it("两个旧开关一起设：存量部署仍能启动（兼容路径）", () => {
    prodOpenModeBase();
    process.env.NAVHUB_ALLOW_INSECURE_LOCALHOST = "1";
    process.env.NAVHUB_ALLOW_UNSIGNED_IDENTITY = "1";
    const config = loadConfig();
    expect(() => assertIdentitySecurity(config, true)).not.toThrow();
  });

  it("旧开关置 1 时打迁移警告（指路新开关）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      process.env.NAVHUB_ALLOW_UNSIGNED_IDENTITY = "1";
      loadConfig();
      const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("NAVHUB_ALLOW_UNSIGNED_IDENTITY 已废弃");
      expect(text).toContain("NAVHUB_ALLOW_OPEN_MODE=1");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("NAVHUB_IDENTITY_SIGNATURE_STRICT 默认开启（R05 收尾）", () => {
  it("代码默认值 true；显式 0 可退回兼容窗口", () => {
    expect(loadConfig().identitySignatureStrict).toBe(true);
    process.env.NAVHUB_IDENTITY_SIGNATURE_STRICT = "0";
    expect(loadConfig().identitySignatureStrict).toBe(false);
    process.env.NAVHUB_IDENTITY_SIGNATURE_STRICT = "1";
    expect(loadConfig().identitySignatureStrict).toBe(true);
  });

  it("生产默认（NAVHUB_AUTH_REQUIRED=1）不受影响：鉴权照常开启", () => {
    process.env.NODE_ENV = "production";
    process.env.NAVHUB_SESSION_SECRET =
      "a-very-strong-production-secret-with-at-least-32-chars!";
    process.env.NAVHUB_ADMIN_TOKEN =
      "a-very-strong-admin-token-with-at-least-32-chars-ok";
    process.env.NAVHUB_PUBLIC_URL = "https://nav.example.com";
    process.env.NAVHUB_AUTH_REQUIRED = "1";
    process.env.NAVHUB_IDENTITY_SECRET = VALID_SECRET;
    process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = "1";
    const config = loadConfig();
    expect(config.authRequired).toBe(true);
    expect(config.identitySignatureStrict).toBe(true);
    expect(() => assertIdentitySecurity(config, true)).not.toThrow();
  });
});

describe("部署文件同步（R04/R05 收尾）", () => {
  it("根 docker-compose.yml 的 8787 只绑回环", () => {
    const source = readFileSync(
      new URL("../../../docker-compose.yml", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(/"127\.0\.0\.1:\$\{NAVHUB_PORT:-8787\}:8787"/);
    expect(source).not.toMatch(/^\s*-\s*"8787:8787"/m);
  });

  it("docker-compose.standard.yml 的 STRICT 默认 1，并透传新开关", () => {
    const source = readFileSync(
      new URL("../../../docker/docker-compose.standard.yml", import.meta.url),
      "utf8",
    );
    expect(source).toContain(
      "NAVHUB_IDENTITY_SIGNATURE_STRICT: ${NAVHUB_IDENTITY_SIGNATURE_STRICT:-1}",
    );
    expect(source).toContain(
      "NAVHUB_ALLOW_OPEN_MODE: ${NAVHUB_ALLOW_OPEN_MODE:-0}",
    );
  });

  it(".env.example 的 STRICT 默认 1，并写明新开关", () => {
    const source = readFileSync(
      new URL("../../../.env.example", import.meta.url),
      "utf8",
    );
    expect(source).toContain("NAVHUB_IDENTITY_SIGNATURE_STRICT=1");
    expect(source).toContain("NAVHUB_ALLOW_OPEN_MODE");
  });
});
