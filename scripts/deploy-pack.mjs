#!/usr/bin/env node
/**
 * 部署打包（standalone 整树）——纳入 public 全量 + 部署后校验 favicon 200。
 *
 * 事故（2026-12-16）：整树部署后线上 apps/web/public 只剩 drama-media.json，
 * /favicon.ico、/logo.png、/og-default.png、/sw.js、/icons/*、/brand-icons/*
 * 整组 nginx/Next 404（PWA 图标、favicon、OG 图、SW 全丢），首页却 200，
 * 旧部署校验只看首页没发现。根因是打包为临时脚本、public 靠手工 robocopy，
 * 漏拷无任何拦截。
 *
 * 本脚本把打包固化入仓：
 *   pack    standalone + .next/static + public 全量拷入 stage，
 *           并校验 stage 内 public 文件数与源一致、必需文件齐全非空，
 *           任一不满足直接失败（不产出可部署包）。
 *   verify  部署后对线上地址校验 / 与 favicon 等静态路径全 200，
 *           任一非 200 退出码 1 并点名。
 *
 * 用法：
 *   node scripts/deploy-pack.mjs pack [--repo <根>] [--stage <目录>]
 *   node scripts/deploy-pack.mjs verify --url https://www.58q8.com
 *   node scripts/deploy-pack.mjs verify-public --dir apps/web/public
 */
import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** public 必需文件：丢任何一个都算打包事故（2026-12-16 整组 404 清单） */
export const REQUIRED_PUBLIC_FILES = [
  "favicon.ico",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "logo.png",
  "og-default.png",
  "sw.js",
];

/** 部署后 HTTP 校验路径：首页 + public 静态 + manifest 路由 */
export const VERIFY_PATHS = [
  "/",
  "/favicon.ico",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/logo.png",
  "/og-default.png",
  "/sw.js",
  "/manifest.webmanifest",
];

function countFiles(dir) {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name));
    else if (entry.isFile() || entry.isSymbolicLink()) n += 1;
  }
  return n;
}

/** 校验 public 树：必需文件齐全且非空。返回 { ok, files, missing } */
export function verifyPublicTree(publicDir) {
  if (!existsSync(publicDir)) {
    return { ok: false, files: 0, missing: [...REQUIRED_PUBLIC_FILES] };
  }
  const missing = REQUIRED_PUBLIC_FILES.filter((rel) => {
    const p = path.join(publicDir, rel);
    return !existsSync(p) || statSync(p).size === 0;
  });
  return { ok: missing.length === 0, files: countFiles(publicDir), missing };
}

/**
 * 打包 standalone 部署树到 <stageDir>/web：
 *   apps/web/.next/standalone -> web/（含 apps/web/server.js）
 *   apps/web/.next/static     -> web/apps/web/.next/static
 *   apps/web/public（全量）    -> web/apps/web/public
 * public 源优先 apps/web/public（vendor 产物），缺失时回落 overlay 事实源。
 * 任一校验失败抛错，不留半成品 stage。
 */
export function packDeploy({ repoRoot, stageDir }) {
  const webDir = path.join(repoRoot, "apps/web");
  const standalone = path.join(webDir, ".next/standalone");
  const staticDir = path.join(webDir, ".next/static");
  const publicSrc = existsSync(path.join(webDir, "public"))
    ? path.join(webDir, "public")
    : path.join(repoRoot, "apps/web-overlay/public");

  for (const [label, dir] of [
    ["standalone", standalone],
    [".next/static", staticDir],
    ["public", publicSrc],
  ]) {
    if (!existsSync(dir)) throw new Error(`打包失败：缺 ${label} 目录 ${dir}`);
  }
  const srcCheck = verifyPublicTree(publicSrc);
  if (!srcCheck.ok) {
    throw new Error(
      `打包失败：public 源缺必需文件 ${srcCheck.missing.join(", ")}（${publicSrc}），拒绝产出会丢静态文件的部署包`,
    );
  }

  const webStage = path.join(stageDir, "web");
  rmSync(webStage, { recursive: true, force: true });
  cpSync(standalone, webStage, { recursive: true, dereference: true });
  const appStage = path.join(webStage, "apps/web");
  rmSync(path.join(appStage, ".next/static"), { recursive: true, force: true });
  cpSync(staticDir, path.join(appStage, ".next/static"), { recursive: true, dereference: true });
  rmSync(path.join(appStage, ".next/cache"), { recursive: true, force: true });
  // public 全量：先删 standalone 自带的残缺 public，再整树拷入，防旧文件残留冒充
  rmSync(path.join(appStage, "public"), { recursive: true, force: true });
  cpSync(publicSrc, path.join(appStage, "public"), { recursive: true, dereference: true });

  const stagedCheck = verifyPublicTree(path.join(appStage, "public"));
  if (!stagedCheck.ok || stagedCheck.files !== srcCheck.files) {
    throw new Error(
      `打包失败：stage public 与源不一致（源 ${srcCheck.files} 文件，stage ${stagedCheck.files} 文件，缺 ${stagedCheck.missing.join(", ") || "无"}）`,
    );
  }
  if (!existsSync(path.join(appStage, "server.js"))) {
    throw new Error("打包失败：stage 缺 apps/web/server.js（standalone 布局异常）");
  }
  return { stageDir, webStage, publicFiles: stagedCheck.files, publicSrc };
}

/** 部署后校验：VERIFY_PATHS 全 200 才 ok。fetchImpl 可注入供测试。 */
export async function verifyDeployHttp(baseUrl, fetchImpl = fetch) {
  const base = String(baseUrl).replace(/\/+$/, "");
  const failures = [];
  for (const p of VERIFY_PATHS) {
    let status = 0;
    try {
      const res = await fetchImpl(`${base}${p}`, { redirect: "manual" });
      status = res.status;
    } catch {
      status = 0;
    }
    if (status !== 200) failures.push({ path: p, status });
  }
  return { ok: failures.length === 0, failures };
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const opt = (name, fallback) => {
    const i = rest.indexOf(name);
    return i >= 0 && rest[i + 1] ? rest[i + 1] : fallback;
  };
  const repoRoot = path.resolve(opt("--repo", path.join(path.dirname(fileURLToPath(import.meta.url)), "..")));

  if (cmd === "pack") {
    const stageDir = path.resolve(opt("--stage", path.join(repoRoot, "deploy-stage")));
    const r = packDeploy({ repoRoot, stageDir });
    console.log(`打包完成：${r.webStage}（public 全量 ${r.publicFiles} 文件，源 ${r.publicSrc}）`);
    console.log("部署后务必校验：node scripts/deploy-pack.mjs verify --url https://www.58q8.com");
    return 0;
  }
  if (cmd === "verify") {
    const url = opt("--url");
    if (!url) throw new Error("verify 需要 --url <线上地址>");
    const r = await verifyDeployHttp(url);
    if (!r.ok) {
      console.error(`部署校验失败：${r.failures.map((f) => `${f.path} -> ${f.status || "ERR"}`).join(", ")}`);
      return 1;
    }
    console.log(`部署校验通过：${url} 首页与 favicon 等 ${VERIFY_PATHS.length} 路径全 200`);
    return 0;
  }
  if (cmd === "verify-public") {
    const dir = path.resolve(opt("--dir", path.join(repoRoot, "apps/web/public")));
    const r = verifyPublicTree(dir);
    if (!r.ok) {
      console.error(`public 校验失败：${dir} 缺 ${r.missing.join(", ")}（现有 ${r.files} 文件）`);
      return 1;
    }
    console.log(`public 校验通过：${dir} 共 ${r.files} 文件，必需文件齐全`);
    return 0;
  }
  console.error("用法：deploy-pack.mjs pack [--stage <目录>] | verify --url <地址> | verify-public [--dir <目录>]");
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err.message);
      process.exit(1);
    },
  );
}
