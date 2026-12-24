/**
 * 导入体检端点 POST /api/import/health-probe（2026-11-30 commit 2）。
 *
 * 映射与隐私门是纯函数，离线单测；端点本身用 buildServer + probeOverride
 *（verify.ts 的 probeOverride 同款模式）注入假探活，不触网。
 *
 * 锁的三条口径（侦察报告 §4.2 + 任务书，经组装裁决核对项 3 调整）：
 *  1. 死链 = 跑过巡检 + ok === false + 404/410/451；5xx 与无状态码不算死链
 *     （5xx 按 core probe-policy 落 anomaly——「5xx 判死」是其记载过的两次事故；
 *     无状态码按任务书与总线一致落 anomaly；见 isImportDeadLinkStatus 注释）。
 *  2. 私密 URL 跳过服务端探针并标「未检·私密」，绝不出端——假探活会
 *     记录每一次调用，私密 URL 一次都不能出现。
 *  3. 慢 ≠ 死：超时/预算用尽落 unchecked/anomaly，不进 dead。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImportHealthProbeResponse } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  IMPORT_HEALTH_PROBE_MAX_ITEMS,
  isImportDeadLinkStatus,
  isPrivateImportUrl,
  privateImportHealth,
  probeResultToImportHealth,
  setImportHealthProbeOverride,
} from "../src/routes/import-health.ts";
import type { CandidateProbe, StructuredReplacementCandidate } from "../src/candidate-probe.ts";

const CHECKED_AT = 1_792_581_464_978;

function probed(
  url: string,
  extra: Partial<StructuredReplacementCandidate> = {},
): StructuredReplacementCandidate {
  return { title: url, url, reason: "输入", ...extra };
}

function probeOf(
  grade: CandidateProbe["grade"],
  extra: Partial<CandidateProbe> = {},
): CandidateProbe {
  return { grade, ok: grade === "verified", latencyMs: 120, reason: "实测结论", checkedAt: CHECKED_AT, ...extra };
}

describe("导入体检分档映射（组装裁决口径）", () => {
  it("死链状态码：404/410/451 才算死链；5xx 与无状态码不算", () => {
    for (const status of [404, 410, 451]) {
      expect(isImportDeadLinkStatus(status), `HTTP ${status}`).toBe(true);
    }
    for (const status of [200, 301, 400, 401, 403, 408, 429, 500, 502, 503, 599, null, undefined]) {
      expect(isImportDeadLinkStatus(status), `HTTP ${String(status)}`).toBe(false);
    }
  });

  it("verified → 可访问，reason 为空串", () => {
    expect(probeResultToImportHealth("bm-0", "https://ok.example/", probed("https://ok.example/", {
      grade: "verified", verified: true, gradeReason: "内容检测通过", status: 200, checkedAt: CHECKED_AT, latencyMs: 87,
    }))).toEqual({
      id: "bm-0", url: "https://ok.example/", state: "accessible",
      httpStatus: 200, latencyMs: 87, checkedAt: CHECKED_AT, reason: "",
    });
  });

  it("blocked → 疑似反爬；suspicious → 疑似停放", () => {
    const bot = probeResultToImportHealth("bm-1", "https://waf.example/", probed("https://waf.example/", {
      grade: "blocked", gradeReason: "HTTP 403：拒绝爬虫，无法验证内容", status: 403, checkedAt: CHECKED_AT,
    }));
    expect(bot.state).toBe("suspect-bot");
    expect(bot.httpStatus).toBe(403);
    const parked = probeResultToImportHealth("bm-2", "https://parked.example/", probed("https://parked.example/", {
      grade: "suspicious", gradeReason: "疑似停放页", status: 200, checkedAt: CHECKED_AT,
    }));
    expect(parked.state).toBe("suspect-parked");
    expect(parked.reason).toBe("疑似停放页");
  });

  it("单次 404/410/451 是死链；5xx 按裁决口径落疑似（不算死链）", () => {
    for (const status of [404, 410, 451]) {
      const r = probeResultToImportHealth("bm-x", `https://s${status}.example/`, probed(`https://s${status}.example/`, {
        grade: "dead", gradeReason: `HTTP ${status}`, status, checkedAt: CHECKED_AT,
      }));
      expect(r.state, `HTTP ${status}`).toBe("dead");
      expect(r.httpStatus).toBe(status);
      expect(r.checkedAt).toBe(CHECKED_AT);
    }
    for (const status of [500, 503]) {
      const r = probeResultToImportHealth("bm-x", `https://s${status}.example/`, probed(`https://s${status}.example/`, {
        grade: "unverified", gradeReason: `HTTP ${status}`, status, checkedAt: CHECKED_AT,
      }));
      expect(r.state, `HTTP ${status}`).toBe("anomaly");
      expect(r.httpStatus).toBe(status);
    }
  });

  it("无状态码不算死链：DNS 失败 / 超时 / 其它 4xx 落检测异常（疑似档）", () => {
    const dns = probeResultToImportHealth("bm-d", "https://nx.example/", probed("https://nx.example/", {
      grade: "dead", gradeReason: "域名无法解析（域名可能已过期或不存在）", checkedAt: CHECKED_AT,
    }));
    expect(dns.state).toBe("anomaly");
    expect(dns.httpStatus).toBeNull();
    expect(dns.reason).toContain("域名无法解析");
    const timeout = probeResultToImportHealth("bm-t", "https://slow.example/", probed("https://slow.example/", {
      grade: "unverified", gradeReason: "2.5 秒内未响应（慢不等于死，建议稍后复检）", checkedAt: CHECKED_AT,
    }));
    expect(timeout.state).toBe("anomaly");
    const other4xx = probeResultToImportHealth("bm-4", "https://r.example/", probed("https://r.example/", {
      grade: "unverified", gradeReason: "HTTP 400：请求被目标拒绝", status: 400, checkedAt: CHECKED_AT,
    }));
    expect(other4xx.state).toBe("anomaly");
  });

  it("预算用尽 → 未检：checkedAt 为 null，reason 原文保留", () => {
    const r = probeResultToImportHealth("bm-p", "https://slow.example/", probed("https://slow.example/", {
      grade: "unverified", gradeReason: "未在 20 秒探活预算内给出结论（慢 ≠ 死，需人工复核）",
      probePending: true, latencyMs: 20_000,
    }));
    expect(r.state).toBe("unchecked");
    expect(r.checkedAt).toBeNull();
    expect(r.reason).toContain("预算");
    expect(r.reason).toContain("慢 ≠ 死");
  });

  it("私密跳过结果：未检·私密 + 具体原因，checkedAt 为 null", () => {
    expect(privateImportHealth("bm-s", "http://192.168.1.10:8080/admin", "内网 / 本地地址")).toEqual({
      id: "bm-s", url: "http://192.168.1.10:8080/admin", state: "unchecked",
      httpStatus: null, latencyMs: null, checkedAt: null, reason: "未检·私密：内网 / 本地地址",
    });
  });
});

describe("服务端隐私门（与前端 inspectPrivacy 同口径）", () => {
  it("私密 URL 全拦下：内网 / 凭证 / 后台 / 协作文档 / 非标准端口 / 非网页协议", () => {
    const blocked: Array<[string, string]> = [
      ["http://192.168.1.10:8080/admin?token=xxx", "内网"],
      ["http://localhost:3000/", "本地"],
      ["http://router/", "单标签"],
      ["https://user:pass@example.com/", "账号密码"],
      ["https://example.com/?token=abc", "鉴权凭证"],
      ["https://example.com/admin/dashboard", "后台"],
      ["https://docs.google.com/document/d/xyz", "协作文档"],
      ["https://example.com:8443/", "非标准端口"],
      ["ftp://example.com/file", "非网页协议"],
      ["not a url", "无法解析"],
    ];
    for (const [url, hint] of blocked) {
      const v = isPrivateImportUrl(url);
      expect(v.blocked, url).toBe(true);
      expect(v.reason.length, url).toBeGreaterThan(0);
      void hint;
    }
  });

  it("公开 URL 放行", () => {
    for (const url of [
      "https://example.com/",
      "https://www.bilibili.com/video/BV1xx",
      "http://blog.example.org/post?utm_source=x",
    ]) {
      expect(isPrivateImportUrl(url), url).toEqual({ blocked: false, reason: "" });
    }
  });
});

describe("POST /api/import/health-probe（注入端到端）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  const calls: string[] = [];
  let active = 0;
  let maxActive = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-import-health-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "probe.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubImportHealthTest/0.1" },
      corsOrigins: ["*"],
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
    setImportHealthProbeOverride(async (url) => {
      calls.push(url);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (url.includes("gone")) return probeOf("dead", { status: 404, reason: "HTTP 404：页面不存在或已下线" });
        if (url.includes("waf")) return probeOf("blocked", { status: 403, reason: "HTTP 403：拒绝爬虫，无法验证内容" });
        if (url.includes("parked")) return probeOf("suspicious", { status: 200, reason: "疑似停放页" });
        if (url.includes("down")) return probeOf("unverified", { status: 503, reason: "HTTP 503：服务端暂时不可用" });
        if (url.includes("slow")) return probeOf("unverified", { reason: "2.5 秒内未响应（慢不等于死，建议稍后复检）" });
        return probeOf("verified", { status: 200, reason: "内容检测通过" });
      } finally {
        active -= 1;
      }
    });
  });

  afterAll(async () => {
    setImportHealthProbeOverride(null);
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("混合批次：分档正确、结果与输入同序、汇总计数与 zod 契约一致", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/import/health-probe",
      payload: {
        items: [
          { id: "bm-ok", url: "https://ok.example/" },
          { id: "bm-gone", url: "https://gone.example/" },
          { id: "bm-waf", url: "https://waf.example/" },
          { id: "bm-parked", url: "https://parked.example/" },
          { id: "bm-down", url: "https://down.example/" },
          { id: "bm-slow", url: "https://slow.example/" },
          { id: "bm-private", url: "http://192.168.1.10:8080/admin?token=xxx" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as unknown;
    // 真实响应必须满足响应契约（与 response-contracts.test.ts 同一份 schema）
    const parsed = ImportHealthProbeResponse.safeParse(body);
    expect(parsed.success, JSON.stringify(body).slice(0, 500)).toBe(true);
    const data = body as {
      ok: boolean; received: number; probed: number; privateSkipped: number;
      results: Array<{ id: string; state: string; httpStatus: number | null; checkedAt: number | null; reason: string }>;
      summary: Record<string, number>;
    };
    expect(data.ok).toBe(true);
    expect(data.received).toBe(7);
    expect(data.probed).toBe(6);
    expect(data.privateSkipped).toBe(1);
    expect(data.results.map((r) => r.id)).toEqual([
      "bm-ok", "bm-gone", "bm-waf", "bm-parked", "bm-down", "bm-slow", "bm-private",
    ]);
    expect(data.results.map((r) => r.state)).toEqual([
      // bm-down 是 503：组装裁决口径下 5xx 不算死链，落 anomaly（与 bm-slow 同档）
      "accessible", "dead", "suspect-bot", "suspect-parked", "anomaly", "anomaly", "unchecked",
    ]);
    const priv = data.results[6]!;
    expect(priv.checkedAt).toBeNull();
    expect(priv.httpStatus).toBeNull();
    expect(priv.reason).toContain("未检·私密");
    expect(data.summary).toMatchObject({
      received: 7, probed: 6, privateSkipped: 1,
      accessible: 1, dead: 1, suspect: 3, bot: 1, unchecked: 1,
    });
    // 私密 URL 一次都没进探针：假探活的调用记录里没有它
    expect(calls).not.toContain("http://192.168.1.10:8080/admin?token=xxx");
    expect(calls.filter((u) => u.includes("ok.example")).length).toBe(1);
  });

  it("并发上限：10 条同时出站不超过 5 路", async () => {
    calls.length = 0;
    maxActive = 0;
    const res = await app.inject({
      method: "POST",
      url: "/api/import/health-probe",
      payload: { items: Array.from({ length: 10 }, (_, i) => ({ id: `bm-${i}`, url: `https://ok${i}.example/` })) },
    });
    expect(res.statusCode).toBe(200);
    expect(calls.length).toBe(10);
    expect(maxActive).toBeLessThanOrEqual(5);
    expect(maxActive).toBeGreaterThan(1);
  });

  it("批内重复 URL 只探一次，但每条输入都有结果", async () => {
    calls.length = 0;
    const res = await app.inject({
      method: "POST",
      url: "/api/import/health-probe",
      payload: {
        items: [
          { id: "bm-a", url: "https://ok.example/" },
          { id: "bm-b", url: "https://ok.example/" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(calls.filter((u) => u === "https://ok.example/").length).toBe(1);
    const data = res.json() as { results: Array<{ id: string; state: string }> };
    expect(data.results.map((r) => r.id)).toEqual(["bm-a", "bm-b"]);
    expect(data.results.map((r) => r.state)).toEqual(["accessible", "accessible"]);
  });

  it("空列表与超限批次都回 400", async () => {
    const empty = await app.inject({ method: "POST", url: "/api/import/health-probe", payload: { items: [] } });
    expect(empty.statusCode).toBe(400);
    const over = await app.inject({
      method: "POST",
      url: "/api/import/health-probe",
      payload: { items: Array.from({ length: IMPORT_HEALTH_PROBE_MAX_ITEMS + 1 }, (_, i) => ({ id: `bm-${i}`, url: `https://ok${i}.example/` })) },
    });
    expect(over.statusCode).toBe(400);
    expect(over.json().message).toContain("30");
  });
});
