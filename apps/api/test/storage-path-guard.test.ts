/**
 * R61 / R11：存储 path 准入校验 + 资产文档前缀隔离。
 *
 * 锁三件事：
 *   1. `assertSafeStoragePath` 拒绝 `..` / `.` 段、反斜杠、空段与空路径，
 *      正常路径原样通过（去前导斜杠）；
 *   2. `StorageWriteInput`（zod 层）同样拒绝穿越路径，与服务端校验同款；
 *   3. `writeStoragePath` 拒绝写入品牌资产文档前缀
 *      `src/navsphere/content/assets/`（403）——资产文档只允许经
 *      POST /api/site/asset（U1 校验）写入，通用 PUT 不得绕过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { StorageWriteInput } from "@navhub/core";
import {
  ASSET_DOC_DIR,
  assertSafeStoragePath,
  writeStoragePath,
} from "../src/storage.ts";

let dir = "";
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-storage-path-guard-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "guard.db"),
      embedding: {
        model: "m",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("R61：assertSafeStoragePath", () => {
  it("正常路径通过（去前导斜杠）", () => {
    expect(assertSafeStoragePath("src/navsphere/content/notes.json")).toBe(
      "src/navsphere/content/notes.json",
    );
    expect(assertSafeStoragePath("/src/navsphere/content/notes.json")).toBe(
      "src/navsphere/content/notes.json",
    );
  });

  it("拒绝 .. / . 段、反斜杠、空段与空路径", () => {
    for (const bad of [
      "../etc/passwd",
      "a/../../b.json",
      "a/./b.json",
      "a\\b.json",
      "a//b.json",
      "",
      "   ",
    ]) {
      expect(() => assertSafeStoragePath(bad)).toThrowError(
        expect.objectContaining({ statusCode: 400 }),
      );
    }
  });
});

describe("R61：StorageWriteInput（zod 层）", () => {
  it("拒绝穿越路径，通过正常路径", () => {
    expect(StorageWriteInput.safeParse({ path: "../x.json", content: "{}" }).success).toBe(false);
    expect(StorageWriteInput.safeParse({ path: "a\\b.json", content: "{}" }).success).toBe(false);
    expect(StorageWriteInput.safeParse({ path: "src/navsphere/content/a.json", content: "{}" }).success).toBe(true);
  });
});

describe("R11：资产文档前缀隔离", () => {
  it("通用分支拒绝写入资产文档前缀（403），且不落库", async () => {
    const assetPath = `${ASSET_DOC_DIR}/logo-0123456789abcdef.png.json`;
    await expect(writeStoragePath(ctx, assetPath, JSON.stringify({ kind: "logo" }))).rejects.toMatchObject({
      statusCode: 403,
    });
    // 正常通用文档仍可写：隔离只针对资产前缀
    const ok = await writeStoragePath(ctx, "src/navsphere/content/guard-probe.json", JSON.stringify({ a: 1 }));
    expect(ok.ok).toBe(true);
  });
});
