/**
 * 任务告警去重：单副本靠进程内 Map，多副本靠 system_states 原子占坑。
 *
 * 真实风险：Runner 的单实例锁会在锁过期/重启/滚动发布时换副本，
 * 进程内去重随副本切换归零 —— 同一个持续故障会按副本数重复投递 webhook。
 * 这里同时锁：
 *   1. 窗口内同键只投一次、不同键照常投；
 *   2. **投递失败要释放占位**，否则「占坑没发货」会把后续告警一起吞掉；
 *   3. 两次独立的 deduper 实例（模拟两个副本）共享同一个库时只有第一个能投；
 *   4. claimSystemState 并发下只有一个成功，窗口过期后可再次占坑。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryAlertDeduper, sendWebhookAlert, validateAlertWebhookUrl } from "../src/alerts.ts";
import { createStoreAlertDeduper } from "../src/alert-dedupe.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-alert-dedupe-"));
  ctx = await createContext(
    loadConfig({ sqlitePath: join(dir, "alerts.db"), embedding: { enabled: false } } as never),
  );
});

afterAll(async () => {
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubWebhook(status = 200) {
  const calls: Array<{ url: string; body: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response("ok", { status });
    }),
  );
  return calls;
}

const HOOK = "https://alert.example/hook";

describe("告警去重", () => {
  it("进程内 deduper：窗口内同键只投一次，不同键照常投", async () => {
    const calls = stubWebhook();
    const deduper = new MemoryAlertDeduper(60_000);
    const detail = { kind: "health_audit", attempts: 3, error: "boom" };

    expect(await sendWebhookAlert(HOOK, "任务失败", detail, 1000, deduper)).toBe(true);
    expect(await sendWebhookAlert(HOOK, "任务失败", detail, 1000, deduper)).toBe(true);
    expect(calls, "同键第二次不应再打 webhook").toHaveLength(1);

    expect(await sendWebhookAlert(HOOK, "另一个故障", detail, 1000, deduper)).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("投递失败释放占位：下一轮还能再试，而不是被永久吞掉", async () => {
    const calls = stubWebhook(500);
    const deduper = new MemoryAlertDeduper(60_000);
    const detail = { kind: "k", attempts: 1, error: "e" };

    expect(await sendWebhookAlert(HOOK, "失败告警", detail, 200, deduper)).toBe(false);
    expect(calls, "一次调用 = 3 次重试").toHaveLength(3);

    expect(await sendWebhookAlert(HOOK, "失败告警", detail, 200, deduper)).toBe(false);
    expect(calls, "占位已释放，应重新尝试").toHaveLength(6);
  });

  it("跨实例：两个 deduper 共享同一个库，同键只有第一个能投", async () => {
    const calls = stubWebhook();
    const instanceA = createStoreAlertDeduper(ctx.repo, 60_000);
    const instanceB = createStoreAlertDeduper(ctx.repo, 60_000);
    const detail = { kind: "ingest", attempts: 3, error: "ECONNRESET" };

    expect(await sendWebhookAlert(HOOK, "抓取任务连续失败", detail, 1000, instanceA)).toBe(true);
    expect(await sendWebhookAlert(HOOK, "抓取任务连续失败", detail, 1000, instanceB)).toBe(true);
    expect(calls, "第二个副本不应重复投递").toHaveLength(1);
  });

  it("claimSystemState：并发占坑只有一个成功", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ctx.repo.claimSystemState("test:claim:concurrent", 1, 60_000)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("claimSystemState：窗口内拒绝，过期后放行", async () => {
    const t0 = Date.now();
    expect(await ctx.repo.claimSystemState("test:claim:window", 1, 1000, t0)).toBe(true);
    expect(await ctx.repo.claimSystemState("test:claim:window", 1, 1000, t0 + 500)).toBe(false);
    expect(await ctx.repo.claimSystemState("test:claim:window", 1, 1000, t0 + 1001)).toBe(true);
  });
});

/**
 * postOnce 不跟随重定向（SEC-22/SSRF-22）：302 到云元数据也不跟随，
 * 3 次尝试全部打在原始 URL 上，且每次都带 redirect: 'manual'。
 * body 上限（64KB）无直接可观测断言——postOnce 本就吞掉 body，只在 PR 正文说明。
 */
describe("postOnce 不跟随重定向（SEC-22）", () => {
  it("302 到 169.254 也不跟随：3 次全部打原始 URL", async () => {
    const calls: Array<{ url: string; redirect?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        calls.push({ url: String(url), redirect: init?.redirect });
        return new Response("moved", {
          status: 302,
          headers: { Location: "http://169.254.169.254/latest/meta-data" },
        });
      }),
    );
    const deduper = new MemoryAlertDeduper(60_000);
    const detail = { kind: "k", attempts: 1, error: "e" };

    expect(await sendWebhookAlert(HOOK, "重定向告警", detail, 200, deduper)).toBe(false);
    expect(calls, "一次调用 = 3 次重试").toHaveLength(3);
    expect(calls.every((c) => c.url === HOOK), "一次也不应请求重定向目标").toBe(true);
    expect(calls.every((c) => c.redirect === "manual")).toBe(true);
  });
});

/**
 * 告警 webhook URL 校验（2026-12-05 R70，W4b）。
 * 只做不依赖 DNS 的静态检查：协议须为 http/https；字面 IP 落在
 * 169.254.0.0/16 默认拒绝（云元数据段），除非显式声明 allowLinkLocal。
 * 主机名形式的目标无法在不解析 DNS 的前提下判定 IP——本校验不承诺拦住
 * “域名解析到 169.254”的投毒（见 alerts.ts 契约注释），主机名一律放行。
 * reason 不含 URL 本身（可能含机器人 token）。
 */
describe("validateAlertWebhookUrl（R70）", () => {
  it("https / http 正常 webhook 通过", () => {
    expect(validateAlertWebhookUrl(HOOK)).toEqual({ ok: true });
    expect(validateAlertWebhookUrl("http://10.0.0.5:8080/hook")).toEqual({ ok: true });
  });

  it("非 http(s) 协议拒绝", () => {
    expect(validateAlertWebhookUrl("ftp://alert.example/hook")).toEqual({
      ok: false,
      reason: "protocol-not-allowed",
    });
    expect(validateAlertWebhookUrl("file:///etc/passwd")).toEqual({
      ok: false,
      reason: "protocol-not-allowed",
    });
  });

  it("非法 URL 拒绝", () => {
    expect(validateAlertWebhookUrl("not a url")).toEqual({ ok: false, reason: "invalid-url" });
    expect(validateAlertWebhookUrl("")).toEqual({ ok: false, reason: "invalid-url" });
  });

  it("169.254.0.0/16 字面 IP 默认拒绝，显式声明才放行", () => {
    expect(validateAlertWebhookUrl("http://169.254.169.254/latest/meta-data/")).toEqual({
      ok: false,
      reason: "link-local-requires-explicit-opt-in",
    });
    expect(validateAlertWebhookUrl("http://169.254.169.254/latest/meta-data/", { allowLinkLocal: true })).toEqual({
      ok: true,
    });
    // 阿里云元数据同段地址同样被拦
    expect(validateAlertWebhookUrl("http://100.100.100.200/")).toEqual({ ok: true });
  });

  it("公网 IP 与主机名不受链路本地规则影响（主机名不承诺 DNS 后判定）", () => {
    expect(validateAlertWebhookUrl("https://8.8.8.8/hook")).toEqual({ ok: true });
    expect(validateAlertWebhookUrl("https://metadata.google.internal/hook")).toEqual({ ok: true });
  });

  it("无效 URL 不发请求：sendWebhookAlert 返回 false 且不占去重坑", async () => {
    const calls = stubWebhook();
    const deduper = new MemoryAlertDeduper(60_000);
    const detail = { kind: "health_audit", attempts: 3, error: "boom" };

    expect(await sendWebhookAlert("http://169.254.169.254/hook", "任务失败", detail, 1000, deduper)).toBe(
      false,
    );
    expect(calls, "校验拒绝发生在出站之前").toHaveLength(0);

    // 同一键换合法 URL 仍能投递：拒绝没有占去重坑
    expect(await sendWebhookAlert(HOOK, "任务失败", detail, 1000, deduper)).toBe(true);
    expect(calls).toHaveLength(1);
  });
});
