/**
 * R84 回归（2026-12-05）：全局 NAVHUB_ALLOW_PRIVATE_NETWORKS 开关不得关闭
 * 请求路径上用户可控 URL 的私网防护。
 *
 * 规则（见 apps/api/src/config.ts userUrlFetchOptions）：
 * - 全局开关只许内部任务调用方（健康巡检、元数据刷新、热榜固定源）继承；
 * - 请求路径（投稿富化、快照、富化、建站、MCP create_site）一律硬编码
 *   allowPrivateNetworks:false，即使开关开启也拒绝私网地址。
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, userUrlFetchOptions } from "../src/config.ts";
import { guardedFetch, SsrfBlockedError } from "@navhub/ai";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_SRC = resolve(HERE, "..", "src");

function cfgWithSwitch(on: boolean) {
  if (on) process.env.NAVHUB_ALLOW_PRIVATE_NETWORKS = "1";
  else delete process.env.NAVHUB_ALLOW_PRIVATE_NETWORKS;
  return loadConfig({ mode: "lite", sqlitePath: ":memory:", corsOrigins: ["*"] });
}

afterEach(() => {
  delete process.env.NAVHUB_ALLOW_PRIVATE_NETWORKS;
});

// mock 卫生（D2）：isolate:false 下 env 改动不得驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules();
});

describe("R84：用户可控 URL 的私网防护不继承全局开关", () => {
  it("开关开启时全局值仍为 true（内部巡检继续可用），但请求路径配置恒为 false", () => {
    const cfg = cfgWithSwitch(true);
    expect(cfg.fetch.allowPrivateNetworks).toBe(true);
    const pub = userUrlFetchOptions(cfg);
    expect(pub.allowPrivateNetworks).toBe(false);
    // 其余字段原样继承：超时/体积/跳数/User-Agent 不被改写
    expect(pub.timeoutMs).toBe(cfg.fetch.timeoutMs);
    expect(pub.maxBytes).toBe(cfg.fetch.maxBytes);
    expect(pub.maxRedirects).toBe(cfg.fetch.maxRedirects);
    expect(pub.userAgent).toBe(cfg.fetch.userAgent);
  });

  it("开关关闭时两边都是 false（默认安全口径不变）", () => {
    const cfg = cfgWithSwitch(false);
    expect(cfg.fetch.allowPrivateNetworks).toBe(false);
    expect(userUrlFetchOptions(cfg).allowPrivateNetworks).toBe(false);
  });

  it("行为：开关开启时，请求路径配置仍拒绝环回地址；内部配置则放行", async () => {
    const cfg = cfgWithSwitch(true);
    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    try {
      const port = (server.address() as AddressInfo).port;
      const url = `http://127.0.0.1:${port}/`;
      // 匿名可达入口用的配置：拒绝私网地址（建连前即拦，不发网络包）
      await expect(
        guardedFetch(url, { ...userUrlFetchOptions(cfg), timeoutMs: 1500 }),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
      // 内部任务用的配置（健康巡检等）：开关开启时放行，探活内网站点可用
      const res = await guardedFetch(url, { ...cfg.fetch, timeoutMs: 1500 });
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("源码：请求路径不再把原始 config.fetch 展开进用户可控 URL 的抓取", () => {
    const submissions = readFileSync(resolve(API_SRC, "routes/submissions.ts"), "utf8");
    expect(submissions).toContain("userUrlFetchOptions(ctx.config)");
    expect(submissions).not.toMatch(/guardedFetch\(targetUrl,\s*\{\s*\.\.\.ctx\.config\.fetch/);
    const enrich = readFileSync(resolve(API_SRC, "routes/enrich.ts"), "utf8");
    expect(enrich).not.toContain("guard: ctx.config.fetch");
    const sites = readFileSync(resolve(API_SRC, "routes/sites.ts"), "utf8");
    expect(sites).not.toContain("guard: ctx.config.fetch");
    const archive = readFileSync(resolve(API_SRC, "routes/archive.ts"), "utf8");
    expect(archive).not.toContain("allowPrivateNetworks: ctx.config.fetch.allowPrivateNetworks");
    expect(archive).toContain("allowPrivateNetworks: false");
  });

  it("源码：内部任务调用方有意保留全局开关（健康巡检/元数据刷新/热榜）", () => {
    const health = readFileSync(resolve(API_SRC, "jobs/tasks/health-check.task.ts"), "utf8");
    expect(health).toContain("...ctx.config.fetch");
    const refetch = readFileSync(resolve(API_SRC, "jobs/tasks/metadata-refetch.task.ts"), "utf8");
    expect(refetch).toContain("guard: ctx.config.fetch");
  });
});
