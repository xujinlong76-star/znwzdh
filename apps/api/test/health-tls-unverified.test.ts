/**
 * 巡检 TLS 握手重置误判修复的任务层回归（2026-12-03 broken 峰值 351 复盘）。
 *
 * 事故形态：出站网络 SNI 过滤在 TLS 握手阶段 RST 连接，旧巡检把这种
 * 「未证实」错误计入连续失败链，两轮即标 broken，活站被批量误杀。
 *
 * 证伪方式（R7）：本文件在旧实现上运行——「握手重置不标 broken」用例
 * 失败（旧实现连续两轮后 status=broken、consecutiveFailures=2），
 * 「复探拿到真实结果按真实结果判定」用例失败（旧实现不复探，首连重置
 * 即记失败且只连 1 次）。证书错误对照用例在新旧实现下都应记失败，
 * 锁「不把真失败放过」。修复后全绿。
 *
 * 服务器形态（全部本地回环，allowPrivateNetworks 放行）：
 *   - 恒重置：裸 TCP 收到 ClientHello 首包即 destroy（SNI 过滤形态）；
 *   - 首连重置、次连证书错误：首条连接 destroy，后续连接交给自签
 *     HTTPS 服务——复探（系统解析器路径新连接）拿到证书错误这一真实
 *     结果，巡检须按真实结果记失败，而不是按首连重置跳过；
 *   - 证书错误：自签 HTTPS 服务，真实失败对照。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createSelfSignedCert } from "./self-signed-cert.ts";
import https from "node:https";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { handleHealthCheck } from "../src/jobs/tasks/health-check.task.ts";
import type { JobRunHandle } from "../src/jobs.ts";

// 自签证书（CN=localhost，SAN 见下）测试时现生成（SEC-23）：旧内联常量把私钥
// 明文提交进仓库；现用纯 Node 生成（./self-signed-cert.ts，不调 openssl
// 二进制、不新增依赖），密钥与证书每轮测试全新，仅本地回环测试用。
const { key: TLS_TEST_KEY, cert: TLS_TEST_CERT } = createSelfSignedCert({
  dnsNames: ["localhost"],
  ipAddresses: ["127.0.0.1"],
});

let dir: string;
let ctx: AppContext;
let catId: string;
const servers: net.Server[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-tls-unverified-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    // 本地回环服务器形态：放行私网；其余口径与巡检一致。
    fetch: { timeoutMs: 3000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: true, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  const cat = await ctx.repo.createCategory({ id: "cat-tls-unverified", title: "TLS 未证实测试分类", sort: 1, source: "api" } as never);
  catId = cat.id;
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

const fakeRun = (): JobRunHandle => ({
  jobId: "test-tls-unverified",
  kind: "health_check",
  signal: new AbortController().signal,
  deadlineAt: 0,
  shouldStop: () => false,
});

async function listen(server: net.Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function makeSite(url: string): Promise<string> {
  const site = await ctx.repo.createSite({ url, title: "TLS 未证实测试站", categoryId: catId } as never);
  return site.id;
}

async function runOne(siteId: string): Promise<void> {
  await handleHealthCheck(ctx, { siteId }, fakeRun(), async () => {
    throw new Error("单站点巡检不应走队列");
  });
}

function lastHealthEventMeta(): Record<string, unknown> {
  const row = ctx.db.sqlite!
    .prepare("SELECT meta FROM events WHERE kind = 'health_check' ORDER BY rowid DESC LIMIT 1")
    .get() as { meta: string } | undefined;
  expect(row?.meta, "health_check 没有落事件").toBeTruthy();
  return JSON.parse(row!.meta) as Record<string, unknown>;
}

/** 恒重置：每条连接收到首包即 destroy。返回连接计数器。 */
function alwaysResetServer(counter: { connections: number }): net.Server {
  return net.createServer((socket) => {
    counter.connections++;
    socket.on("data", () => socket.destroy());
    socket.on("error", () => {});
  });
}

/** 首连重置、后续连接交给自签 HTTPS 服务（复探拿到证书错误这一真实结果）。 */
function resetThenCertServer(counter: { connections: number }): net.Server {
  const tlsServer = https.createServer({ key: TLS_TEST_KEY, cert: TLS_TEST_CERT }, (_req, res) => res.end("ok"));
  tlsServer.on("tlsClientError", () => {});
  return net.createServer((socket) => {
    counter.connections++;
    if (counter.connections === 1) {
      socket.on("data", () => socket.destroy());
      socket.on("error", () => {});
      return;
    }
    tlsServer.emit("connection", socket);
  });
}

describe("TLS 握手重置 → 未证实跳过", () => {
  it("连续两轮握手重置不标 broken、不记失败链，事件 meta 单列 tlsUnverified", async () => {
    const counter = { connections: 0 };
    const port = await listen(alwaysResetServer(counter));
    const siteId = await makeSite(`https://127.0.0.1:${port}/`);

    await runOne(siteId);
    await runOne(siteId);

    const after = await ctx.repo.getSite(siteId);
    expect(after!.status).toBe("active");
    expect(await ctx.repo.getConsecutiveFailures(siteId)).toBe(0);
    expect(await ctx.repo.recentHealthChecks(siteId, 5)).toHaveLength(0);
    // 每轮：直连重置 + 系统解析器路径复探重置 = 2 条连接；两轮共 4 条。
    expect(counter.connections).toBe(4);
    expect(lastHealthEventMeta()).toMatchObject({ tlsUnverified: 1, checked: 0 });
  });

  it("复探拿到真实结果（证书错误）时按真实结果记失败，不跳过", async () => {
    const counter = { connections: 0 };
    const port = await listen(resetThenCertServer(counter));
    const siteId = await makeSite(`https://127.0.0.1:${port}/`);

    await runOne(siteId);

    expect(counter.connections).toBe(2); // 直连 1 + 复探 1
    expect(await ctx.repo.getConsecutiveFailures(siteId)).toBe(1);
    const rows = await ctx.repo.recentHealthChecks(siteId, 5);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ok).toBe(false);
    expect(lastHealthEventMeta()).toMatchObject({ tlsUnverified: 0, checked: 1 });
  });

  it("直连证书错误（无重置）→ 真实失败照记，不走未证实", async () => {
    const server = https.createServer({ key: TLS_TEST_KEY, cert: TLS_TEST_CERT }, (_req, res) => res.end("ok"));
    server.on("tlsClientError", () => {});
    const port = await listen(server);
    const siteId = await makeSite(`https://127.0.0.1:${port}/`);

    await runOne(siteId);

    expect(await ctx.repo.getConsecutiveFailures(siteId)).toBe(1);
    const rows = await ctx.repo.recentHealthChecks(siteId, 5);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.ok).toBe(false);
    expect(lastHealthEventMeta()).toMatchObject({ tlsUnverified: 0, checked: 1 });
  });
});
