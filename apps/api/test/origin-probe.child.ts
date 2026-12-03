/**
 * Origin 校验子进程探针（供 auth-better-fastify.test.ts 以 execFile 方式调用）。
 *
 * 为什么不能直接在 vitest 进程里测：better-auth 在测试环境默认跳过 origin 校验
 *（`skipOriginCheck: isTest() ? true : false`，isTest 指 NODE_ENV=test；
 * 见 node_modules/better-auth/dist/context/create-context.mjs）。
 * vitest worker 的 NODE_ENV 恒为 test，于是进程内无论带不带 Origin 头一律 200——
 * 这正是 396/397 轮「Fastify 10/10 绿、E2E 0/2」的另一半原因（397 只写了「用例没带
 * Origin 头」，没写到这一层）。本探针以普通 node 进程（NODE_ENV=development）
 * 起真实服务，复现 E2E 里 API 进程的真实行为。
 *
 * 用法：node apps/api/test/origin-probe.child.ts [origin]
 * 输出：单行 `PROBE {"status":403,"hasSessionCookie":false,"body":"..."}`。
 * 环境：BETTER_AUTH_TRUSTED_ORIGINS（可选）——模拟 E2E 配置把 Web 源加进信任列表后。
 * 账号：开发模式本地管理员旁路（admin@navhub.local / admin123，空库自动开通），
 * 与 E2E「以管理员身份一键进入」同一路径。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createContext, loadConfig } from "../src/index.ts";
import { buildServer } from "../src/server.ts";

const origin = process.argv[2] ?? "http://localhost:3200";
const dir = mkdtempSync(join(tmpdir(), "navhub-origin-probe-"));
try {
  const ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "auth.db"),
    embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
  }));
  const app = await buildServer(ctx);
  await app.ready();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
  const res = await fetch(base + "/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Mode": "cors",
    },
    body: JSON.stringify({ email: "admin@navhub.local", password: "admin123" }),
  });
  const text = await res.text();
  const out = {
    status: res.status,
    hasSessionCookie: res.headers.getSetCookie().some((c) => /session/i.test(c)),
    body: text.slice(0, 200),
  };
  console.log("PROBE " + JSON.stringify(out));
  await app.close();
  await ctx.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
