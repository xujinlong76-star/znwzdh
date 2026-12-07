/**
 * §6.3 MCP 优雅关闭测试：SIGTERM 路径的进程级验收 + 进程内排空语义。
 *
 * 进程级（验收主项）：spawn 真实 http.ts 入口 → initialize 建会话 →
 * 打开 GET SSE 流 → 发 SIGTERM → 断言进程在限定时间内以 0 干净退出、
 * SSE 流被服务端终止（不是连接重置挂死）、日志含优雅关闭记录。
 *
 * 进程内：shutdownMcpHttpServer 的排空语义——无在途时 drained=true；
 * 有请求体未发完的在途请求时超时 drained=false 且不挂死。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { request as httpRequest, type Server } from "node:http";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createMcpHttpServer, shutdownMcpHttpServer } from "../../../apps/mcp/src/http-server.ts";

const TOKEN = "shutdown-test-token";
const INIT = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vitest", version: "1.0" } },
};

async function makeCtx(): Promise<{ ctx: AppContext; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), "navhub-mcp-shutdown-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "mcp.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
    corsOrigins: ["*"],
  });
  return { ctx: await createContext(config), dir };
}

function listen(s: Server): Promise<string> {
  return new Promise((resolve) => {
    s.listen(0, "127.0.0.1", () => resolve("http://127.0.0.1:" + (s.address() as AddressInfo).port));
  });
}

async function initializeSession(base: string): Promise<string> {
  const res = await fetch(base + "/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer " + TOKEN,
    },
    body: JSON.stringify(INIT),
  });
  expect(res.status).toBe(200);
  const sid = res.headers.get("mcp-session-id");
  expect(sid).toBeTruthy();
  await res.text();
  return sid!;
}

describe("shutdownMcpHttpServer 排空语义", () => {
  let ctx: AppContext;
  let dir: string;

  beforeAll(async () => {
    ({ ctx, dir } = await makeCtx());
  });

  afterAll(async () => {
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("有活跃 SSE 流时关闭：流被终止、排空成功、端口拒新连接", async () => {
    const server = createMcpHttpServer({ ctx, token: TOKEN, scopes: ["read"] });
    const base = await listen(server);
    const sid = await initializeSession(base);

    const sseRes = await fetch(base + "/mcp", {
      method: "GET",
      headers: { Accept: "text/event-stream", Authorization: "Bearer " + TOKEN, "Mcp-Session-Id": sid },
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    // 先读一帧确认流已建立（传输层可能先发 priming 事件；读不到也无妨，超时放行）
    await Promise.race([
      reader.read().catch(() => undefined),
      new Promise((r) => setTimeout(r, 500)),
    ]);

    const started = Date.now();
    const { drained } = await shutdownMcpHttpServer(server, 5_000);
    expect(drained).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);

    // SSE 流应被服务端结束（reader 读到 done），而不是悬空
    const tail = await Promise.race([
      (async () => {
        for (;;) {
          const { done } = await reader.read();
          if (done) return "done";
        }
      })(),
      new Promise<string>((r) => setTimeout(() => r("timeout"), 3_000)),
    ]);
    expect(tail).toBe("done");

    await expect(fetch(base + "/health")).rejects.toThrow();
  }, 30_000);

  it("在途请求未完成时超时强关：drained=false 且不挂死", async () => {
    const server = createMcpHttpServer({ ctx, token: TOKEN, scopes: ["read"] });
    const base = await listen(server);
    const port = Number(new URL(base).port);

    // 发一个请求体只发一半的 POST：服务端停在 readJsonBody 等剩余字节
    const held = httpRequest({
      host: "127.0.0.1", port, path: "/mcp", method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer " + TOKEN,
        "Content-Length": "200",
      },
    });
    held.on("error", () => undefined);
    held.write('{"jsonrpc":"2.0"');
    await new Promise((r) => setTimeout(r, 200));

    const started = Date.now();
    const { drained } = await shutdownMcpHttpServer(server, 300);
    expect(drained).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
    held.destroy();
  }, 30_000);
});

describe("进程级 SIGTERM 验收", () => {
  // Windows 上 Node.js child.kill("SIGTERM") 调 TerminateProcess 直接强杀子进程、
  // 不会触发 POSIX SIGTERM 处理器；进程级排空由上方 2 条 shutdownMcpHttpServer 单元测试全平台覆盖，
  // 本 POSIX 信号用例在 Linux/macOS（含 CI Ubuntu）执行。
  it.skipIf(process.platform === "win32")("真实 http.ts 进程收到 SIGTERM 后干净退出（exit 0）且日志留痕", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-mcp-sigterm-"));
    // 找一个空闲端口
    const probe = createNetServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));

    const entry = join(process.cwd(), "apps/mcp/src/http.ts");
    const child: ChildProcess = spawn(process.execPath, [entry], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NAVHUB_MODE: "lite",
        NAVHUB_SQLITE_PATH: join(dir, "mcp.db"),
        NAVHUB_EMBEDDING_ENABLED: "false",
        NAVHUB_EMBEDDING_CACHE: join(dir, "models"),
        NAVHUB_MCP_TOKEN: TOKEN,
        NAVHUB_MCP_HTTP_HOST: "127.0.0.1",
        NAVHUB_MCP_HTTP_PORT: String(port),
        NAVHUB_MCP_SHUTDOWN_TIMEOUT_MS: "5000",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    child.stderr?.on("data", (d) => { log += String(d); });
    child.stdout?.on("data", (d) => { log += String(d); });

    try {
      const base = "http://127.0.0.1:" + port;
      // 等服务起来。全量套件并行时 1.5 核 VM 会饿死子进程启动（实测 30s 不够），
      // 启动等待放宽到 120s——本用例的判定是 SIGTERM 后的退出行为，不是启动速度。
      const deadline = Date.now() + 120_000;
      for (;;) {
        try {
          const h = await fetch(base + "/health");
          if (h.ok) break;
        } catch { /* 未起来 */ }
        if (Date.now() > deadline) throw new Error("MCP 进程 120s 内未监听，日志：" + log.slice(-2000));
        await new Promise((r) => setTimeout(r, 200));
      }

      const sid = await initializeSession(base);
      const sseRes = await fetch(base + "/mcp", {
        method: "GET",
        headers: { Accept: "text/event-stream", Authorization: "Bearer " + TOKEN, "Mcp-Session-Id": sid },
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const streamEnded = (async () => {
        try {
          for (;;) {
            const { done } = await reader.read();
            if (done) return "done";
          }
        } catch {
          return "error";
        }
      })();

      const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }));
      });
      child.kill("SIGTERM");

      const exit = await Promise.race([
        exitPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SIGTERM 后 30s 未退出，日志：" + log.slice(-2000))), 30_000)),
      ]);
      expect(exit.signal).toBeNull();
      expect(exit.code).toBe(0);
      expect(log).toContain("优雅关闭");
      expect(log).toContain("全部完成");

      const streamResult = await Promise.race([
        streamEnded,
        new Promise<string>((r) => setTimeout(() => r("timeout"), 3_000)),
      ]);
      expect(streamResult).not.toBe("timeout");
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
