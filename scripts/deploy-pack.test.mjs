import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { packDeploy, verifyDeployHttp, verifyPublicTree } from "./deploy-pack.mjs";

/**
 * 部署打包守卫（2026-12-16 事故）：整树部署后线上 public 只剩
 * drama-media.json，favicon/logo/sw.js/PWA 图标整组 404。
 * 打包必须纳入 public 全量（文件数与源一致），部署后必须校验 favicon 200。
 */

function fixtureRepo({ publicFiles }) {
  const root = mkdtempSync(path.join(tmpdir(), "deploy-pack-"));
  const standalone = path.join(root, "apps/web/.next/standalone/apps/web");
  mkdirSync(standalone, { recursive: true });
  writeFileSync(path.join(standalone, "server.js"), "// server");
  mkdirSync(path.join(root, "apps/web/.next/static/chunks"), { recursive: true });
  writeFileSync(path.join(root, "apps/web/.next/static/chunks/a.js"), "x");
  for (const rel of publicFiles) {
    const p = path.join(root, "apps/web/public", rel);
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, "data");
  }
  return root;
}

const FULL_PUBLIC = [
  "favicon.ico",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "logo.png",
  "og-default.png",
  "sw.js",
  "brand-icons/01agent.png",
  "drama-media.json",
];

describe("deploy-pack", () => {
  it("打包纳入 public 全量，文件数与源一致", () => {
    const root = fixtureRepo({ publicFiles: FULL_PUBLIC });
    const stage = path.join(root, "stage");
    const result = packDeploy({ repoRoot: root, stageDir: stage });
    expect(result.publicFiles).toBe(FULL_PUBLIC.length);
    for (const rel of FULL_PUBLIC) {
      expect(existsSync(path.join(stage, "web/apps/web/public", rel))).toBe(true);
    }
    expect(existsSync(path.join(stage, "web/apps/web/.next/static/chunks/a.js"))).toBe(true);
    expect(existsSync(path.join(stage, "web/apps/web/server.js"))).toBe(true);
  });

  it("public 只剩 drama-media.json（事故形态）时打包直接失败", () => {
    const root = fixtureRepo({ publicFiles: ["drama-media.json"] });
    expect(() => packDeploy({ repoRoot: root, stageDir: path.join(root, "stage") })).toThrow(
      /favicon\.ico/,
    );
  });

  it("verifyPublicTree 报告缺失的必需文件", () => {
    const root = fixtureRepo({ publicFiles: ["drama-media.json"] });
    const check = verifyPublicTree(path.join(root, "apps/web/public"));
    expect(check.ok).toBe(false);
    expect(check.missing).toContain("favicon.ico");
    expect(check.missing).toContain("sw.js");
  });

  it("部署后校验：favicon 非 200 时失败并点名", async () => {
    const fetchImpl = async (url) => ({ status: String(url).endsWith("/favicon.ico") ? 404 : 200 });
    const check = await verifyDeployHttp("https://58q8.com", fetchImpl);
    expect(check.ok).toBe(false);
    expect(check.failures).toEqual([{ path: "/favicon.ico", status: 404 }]);
  });

  it("部署后校验：首页与静态全 200 时通过", async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(new URL(url).pathname);
      return { status: 200 };
    };
    const check = await verifyDeployHttp("https://58q8.com/", fetchImpl);
    expect(check.ok).toBe(true);
    expect(seen).toContain("/");
    expect(seen).toContain("/favicon.ico");
  });
});
