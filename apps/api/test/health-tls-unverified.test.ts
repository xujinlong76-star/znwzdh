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

// 自签证书（CN=localhost，SAN=DNS:localhost,IP:127.0.0.1）；与
// ssrf-connection-pinning.test.ts 同源内联常量，仅本地回环测试用。
const TLS_TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDTE2INdUsP1514
okwOyJLY7rytZ46ACEwjMmL8WJHtHrZtjD5b3gK4/z3YbH2WXh7gkLcQQgDCLYcl
wS6M+prFs+NI1SHD1LLPSqymBewaH3D13lSI/5l7TPV6kyFtu1cIV4ODKLfqAthF
/unPujy/ocusjRxCXT6joYNp9mLckBwdQhCTWMtI7ilnVTn3gVID7uw1q6cWhmD0
xQpCxYEngdjfKLrmua1oVMxUTVuIwhpsLs74tqgNVIOddXBYLQjgBO3R1jT9U58e
mjRTjh/eiGW2eA0O11zFi/UtK3j24eNJij8xmc8OysHgulYW8FOloUnBQcnOfm0I
ceQJ1sV/AgMBAAECggEABa5r4TjbAF4pWunjajJz4WrroS88Yq3WfswIZgpsQxmk
h2ZS914ObLRSEdU5vCZkZl7+zm04YAGhtZ5xhlHogJHK+FbkRcUf2vyDkSRvqnRW
Mgf99oIKu4riwJ3dNHrqaMsSOyGJcb8J2zh1SqYUpIPSW56guBiSaw0Z4GxFVPJv
imZSiZDVMVRpktSSQn5o+KpoyySPZPNxZQHvT06jkckZBwUe2TQSeHv97rzBOAbD
w/Kug3Pq4vdQX7Acp7tVU+P2KLDA+b5mHXQygQ4QNFgvqFq/xgUodkBKMRSYoUe3
f0r9yQvEPjPbm6ytfe77hSieCjilI3dL2cqbOmA5oQKBgQDvWN84IbV04eFB/Chq
zIqDfLYI5tYlLItQ7AbCqsqZB6CdqucGE8p1NGY04RHNWi24QCMOSGl5g8sC9tbM
4R22YCzbdGPNnMhg0ltTLaeSvMbEqrFfF2ZPvctjy8yYpsjwE6CaUBcR3LbPMKzC
9rj4kGLptkn7pryo79YbTbmjAwKBgQDhwvRqKlP9Rbqh3mIOk+/rG1bcsnu+EQr5
6OnFYbX9iphCu8gcZWB20OPKt+wIjciomWex3c7fwF16/Z+/7qTv7V8H0kjyVZrv
86yZkKFKBmqNz6KriG5eYsgM0+egL4oI1TBO9i71zHnaX+cXrl6eZn5YqjcsLhRL
xmbPjuoM1QKBgQDJlpK7Vjjc7vqodtcbzJbFVB6FtNacjL3yNDklcHAfH7t50F2w
Uq7stGt5Ei/KQ6/KRcrA1uBvRj+QiZI1EU3TM4HUfF0q6mgilEny7rr67iCDuDiY
HL9BXluV/CqgT6lh+0YDcn1bwAgAzcBUnTUBtap5qdz6JV808nvklzxJPQKBgQCB
dzqQ82ss8GLh1tTmxUGt0wTSFWzPB5kCzeXZsnoaRvOgOW29kwlpucsYArdSBHUQ
8sA7iRbMy9UP5ghJmgJuMPLxWk9I4XyzpErT2dQUzm8mme8QbXHVoNJWQOMwwnJn
NFK6xYUSoksyxxKQSwep0N8d26c+J8Kt3b4xwyRHbQKBgQCcLikwZFQYPOOdQfjv
0/sSX3K/IwJf+L6asPvFZIQZkJ/J6zwLr74Ar0OypQRcNWmC71KmxW1tTEWrRmsp
1fJ9Qpl8URHrmwFMrUZlp6qKfN3O5njEbebhHi9Kod8hyl+HfAMNTklmTSqN1PDU
AjOaVspGh6G/nQgiLl06Ztl9ZQ==
-----END PRIVATE KEY-----
`;

const TLS_TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDNzCCAh+gAwIBAgIUdeUyukVveMVu8MHxvPVtJ1vSryowDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEyNzE4MjMyN1oYDzIxMjYx
MTAzMTgyMzI3WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDTE2INdUsP1514okwOyJLY7rytZ46ACEwjMmL8WJHt
HrZtjD5b3gK4/z3YbH2WXh7gkLcQQgDCLYclwS6M+prFs+NI1SHD1LLPSqymBewa
H3D13lSI/5l7TPV6kyFtu1cIV4ODKLfqAthF/unPujy/ocusjRxCXT6joYNp9mLc
kBwdQhCTWMtI7ilnVTn3gVID7uw1q6cWhmD0xQpCxYEngdjfKLrmua1oVMxUTVuI
whpsLs74tqgNVIOddXBYLQjgBO3R1jT9U58emjRTjh/eiGW2eA0O11zFi/UtK3j2
4eNJij8xmc8OysHgulYW8FOloUnBQcnOfm0IceQJ1sV/AgMBAAGjfzB9MB0GA1Ud
DgQWBBSODfqxkU9kqDDL4QH75WigQw2DwjAfBgNVHSMEGDAWgBSODfqxkU9kqDDL
4QH75WigQw2DwjAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwDwYDVR0TAQH/
BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAqQwDQYJKoZIhvcNAQELBQADggEBAHDAh8VE
4cTVg8eyJbnlf7I5ayiampz+PH8yqTr+F2hIrCa1u1WrB0cI7vcKJluH4iepwhzT
0dntdFhhbbC+ftDI53PEOUBD+/VQZHE9bt7zPjtAbuZZTVFpMTrbRf0nTJVHd5mo
6PoZ3uCHv09RgJBg/VGuK5i3cwtRQ5w/tpFW2aGP4rbkMoGr88sjR7nj/Gd2kaQG
kMbxeAWc09KQlGEF/pnswBt9BoySJQzSp1CkgcLSKVpDaVe7AF6+xF+1PF40VyID
hpSz8k90TFh9t2T7IjjtggeGo2Fd01J8jmHwW4kUjjV6c9Bv2hgeGYRt1TGkiKXI
WBRTPU5gBOZ4P8Y=
-----END CERTIFICATE-----
`;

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
