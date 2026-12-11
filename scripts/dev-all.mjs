#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");

/**
 * 端口可覆盖：默认仍是 API :8787 + Web :3000。
 *
 * 本机常有另一个会话开着开发服务器占住 3000/8787；Playwright 又禁止复用已存在的
 * 服务器（会写回开发库）。`NAVHUB_WEB_PORT=3100 NAVHUB_API_PORT=8790 pnpm test:e2e`
 * 即可在独立端口起一套 E2E 全栈，互不干扰。
 */
const API_PORT = Number(process.env.NAVHUB_API_PORT || 8787);
const WEB_PORT = Number(process.env.NAVHUB_WEB_PORT || 3000);
const hubUrl = `http://127.0.0.1:${API_PORT}`;
const webUrl = `http://localhost:${WEB_PORT}`;

console.log(
  "\x1b[36m%s\x1b[0m",
  `🚀 启动 NavHub 全栈开发环境（中枢 API :${API_PORT} + Web 前端 :${WEB_PORT}）...`
);

// apps/web 是生成目录（vendor:web / mirror:web 产物）：全新检出只有 24 个已跟踪文件，
// 缺少根布局时 Next 全站 500（"page.tsx doesn't have a root layout"），而 API 仍正常
// 启动，极易误判为代码问题。先行拦截，给出可执行修复命令，不再静默起一个坏站。
const webLayout = resolve(rootDir, "apps/web/src/app/layout.tsx");
if (!existsSync(webLayout)) {
  console.error(
    "\x1b[31m%s\x1b[0m",
    "[dev-all] apps/web 镜像缺失（未找到 apps/web/src/app/layout.tsx），拒绝启动。\n" +
      "  apps/web 是生成目录，全新检出不能直接运行，先跑其中一条：\n" +
      "    pnpm vendor:web   # 拉上游底座并应用 overlay（首次 / 升级底座）\n" +
      "    pnpm mirror:web   # 仅把 overlay 同步进 apps/web（底座已在）\n" +
      "  之后再跑 pnpm dev:all。"
  );
  process.exit(1);
}

const isWin = process.platform === "win32";

// 启动 Fastify API 中枢
const apiProc = spawn(
  process.execPath,
  ["src/main.ts"],
  {
    cwd: resolve(rootDir, "apps/api"),
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: String(API_PORT),
      // 允许调用方覆盖数据库路径：Playwright E2E 用独立库（data/e2e/navhub-e2e.db），
      // 避免测试插件写进开发库（历史上开发库被 48 条 e2e-* 残留污染过）。
      NAVHUB_SQLITE_PATH: process.env.NAVHUB_SQLITE_PATH ?? resolve(rootDir, "data/navhub.db"),
      NAVHUB_EMBEDDING_CACHE: process.env.NAVHUB_EMBEDDING_CACHE ?? resolve(rootDir, "data/models"),
      // better-auth 以 publicUrl 为 baseURL 做 Origin 校验：浏览器 Origin 是 Web 源
      // （localhost:WEB_PORT），publicUrl 默认 localhost:8787 会恒判 Invalid origin
      // 致登录全灭。本地全栈下 publicUrl 应指向 Web 源（生产由部署 env 显式给域名）。
      NAVHUB_PUBLIC_URL: process.env.NAVHUB_PUBLIC_URL ?? webUrl,
    },
  }
);

let webProc = null;

// 等中枢 API 就绪（30 秒内轮询 /api/health），再启动 Next.js Web 前端
async function start() {
  const startWait = Date.now();
  while (Date.now() - startWait < 30_000) {
    try {
      const res = await fetch(`${hubUrl}/api/health`);
      if (res.ok) {
        console.log("\x1b[32m%s\x1b[0m", `✓ NavHub 中枢 API (:${API_PORT}) 已就绪，启动 Web 前端...`);
        break;
      }
    } catch {
      // 中枢 API 尚未就绪，等待下一次探测
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  // 启动 Next.js Web 前端
  const nextBin = resolve(rootDir, "apps/web/node_modules/next/dist/bin/next");
  webProc = spawn(
    process.execPath,
    [nextBin, "dev", "-p", String(WEB_PORT)],
    {
      cwd: resolve(rootDir, "apps/web"),
      stdio: "inherit",
      env: {
        ...process.env,
        PORT: String(WEB_PORT),
        // BFF 必须指向本次启动的中枢端口，否则换端口后会连到另一个会话的 8787。
        NAVHUB_STORAGE_BASE_URL: process.env.NAVHUB_STORAGE_BASE_URL ?? hubUrl,
        // 绝对 URL（canonical / OG）跟随本次 Web 端口
        NAVHUB_SITE_URL: process.env.NAVHUB_SITE_URL ?? webUrl,
      },
    }
  );

  webProc.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`\x1b[31m[web] Web 前端异常退出，退出码: ${code}\x1b[0m`);
    }
  });
}

start();

// 停止全栈服务：Windows 用 taskkill 杀进程树，其余平台发 SIGTERM
function killAll() {
  console.log("\n\x1b[33m%s\x1b[0m", "正在停止 NavHub 全栈服务...");
  try {
    if (isWin) {
      if (apiProc?.pid) spawn("taskkill", ["/pid", String(apiProc.pid), "/T", "/F"]);
      if (webProc?.pid) spawn("taskkill", ["/pid", String(webProc.pid), "/T", "/F"]);
    } else {
      if (apiProc?.pid) apiProc.kill("SIGTERM");
      if (webProc?.pid) webProc.kill("SIGTERM");
    }
  } catch {
    // 忽略清理异常
  }
}

process.on("SIGINT", () => {
  killAll();
  process.exit(0);
});

process.on("SIGTERM", () => {
  killAll();
  process.exit(0);
});

apiProc.on("exit", (code) => {
  if (code && code !== 0) {
    console.error(`\x1b[31m[api] 中枢服务异常退出，退出码: ${code}\x1b[0m`);
  }
});
