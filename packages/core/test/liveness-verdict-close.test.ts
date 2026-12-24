/**
 * 149 存活判定收口守卫（159 线）：bot-blocked 六码不判死、计数清零；
 * 连续≥2 还须硬条件才 broken，单次 5xx/超时/unverified 不定性。
 * 先红证据：修复前 405/412/418 无 botBlocked 标记时计数 +1、
 * 且无硬条件判定函数（shouldBreak 只看计数，超时两次即 broken）。
 */
import { describe, expect, it } from "vitest";
import { auditPageHealth, computeConsecutiveFailures } from "../src/health-sentinel.ts";
import {
  BOT_BLOCKED_STATUSES,
  classifyProbeStatus,
  isHardBrokenEvidence,
} from "../src/probe-policy.ts";

const NOW = 1794000000000;

describe("bot-blocked 六码（401/403/405/412/418/429）", () => {
  it("classifyProbeStatus 全判 blocked，永不 dead", () => {
    expect([...BOT_BLOCKED_STATUSES]).toEqual([401, 403, 405, 412, 418, 429]);
    for (const code of BOT_BLOCKED_STATUSES) {
      expect(classifyProbeStatus(code)?.kind).toBe("blocked");
    }
  });

  it("计数清零不依赖调用方标记：状态码命中即打断链", () => {
    for (const code of BOT_BLOCKED_STATUSES) {
      expect(
        computeConsecutiveFailures(2, { ok: false, httpStatus: code, checkedAt: NOW }),
      ).toEqual({ consecutiveFailures: 0, state: "ok" });
    }
  });
});

describe("硬条件（连续≥2 之外还须满足）", () => {
  it("失效语义码 404/410/451 与 5xx 是硬条件（单次仍不定性，靠计数阈值）", () => {
    for (const code of [404, 410, 451, 500, 502, 503]) {
      expect(isHardBrokenEvidence({ httpStatus: code })).toBe(true);
    }
  });

  it("bot-blocked / 其余 4xx / 408 / 无状态码（超时断连）不是硬条件", () => {
    for (const code of [...BOT_BLOCKED_STATUSES, 400, 408, 200, 301]) {
      expect(isHardBrokenEvidence({ httpStatus: code })).toBe(false);
    }
    expect(isHardBrokenEvidence({ httpStatus: null })).toBe(false);
    expect(isHardBrokenEvidence({})).toBe(false);
  });

  it("audit 高置信（≥0.9）软404/停放是硬条件，低置信不是", () => {
    expect(isHardBrokenEvidence({ auditStatus: "SOFT_404", auditConfidence: 0.9 })).toBe(true);
    expect(isHardBrokenEvidence({ auditStatus: "SUSPICIOUS_PARKED", auditConfidence: 0.95 })).toBe(true);
    expect(isHardBrokenEvidence({ auditStatus: "SOFT_404", auditConfidence: 0.75 })).toBe(false);
    expect(isHardBrokenEvidence({ auditStatus: "THIN_CONTENT", auditConfidence: 0.99 })).toBe(false);
  });

  it("SOFT_404 产出置信恰为 0.9 压边界：钉住产出值，下调即红（170 订正 159 误归）", () => {
    // 159 曾称「SOFT_404 置信现行最高 0.75」系误归——0.75/0.4 是
    // THIN_CONTENT；SOFT_404 唯一产出点（关键词路径）置信恰为 0.9，
    // 满足 ≥0.9 硬条件但零余量。此断言钉死产出值：任何下调都会让
    // 软404 静默失去 broken 资格，必须先在这里显式改口径。
    const soft = auditPageHealth(
      "https://soft404.example/",
      "<html><head><title>404 not found</title></head><body><p>页面未找到，您访问的内容不存在。</p></body></html>",
    );
    expect(soft.status).toBe("SOFT_404");
    expect(soft.confidence).toBe(0.9);
    expect(isHardBrokenEvidence({ auditStatus: soft.status, auditConfidence: soft.confidence })).toBe(true);

    const parkedKeyword = auditPageHealth(
      "https://parked.example/",
      "<html><body><p>domain for sale, buy this domain now</p></body></html>",
    );
    expect(parkedKeyword.status).toBe("SUSPICIOUS_PARKED");
    expect(parkedKeyword.confidence).toBe(0.9);

    // 低熵停放 0.7 与 THIN_CONTENT 0.75/0.4 永不达硬条件，只计数。
    const parkedLow = auditPageHealth("https://parked-low.example/", "<html><body>" + "ab ".repeat(80) + "</body></html>");
    expect(parkedLow.status).toBe("SUSPICIOUS_PARKED");
    expect(parkedLow.confidence).toBe(0.7);
    expect(isHardBrokenEvidence({ auditStatus: parkedLow.status, auditConfidence: parkedLow.confidence })).toBe(false);
    const thin = auditPageHealth("https://thin.example/", "<html><body>hi</body></html>");
    expect(thin.status).toBe("THIN_CONTENT");
    expect(thin.confidence).toBe(0.75);
  });

  it("探活异常 dead 档（DNS/拒连/证书）是硬条件，unverified 不是", () => {
    expect(isHardBrokenEvidence({ outcomeKind: "dead" })).toBe(true);
    expect(isHardBrokenEvidence({ outcomeKind: "unverified" })).toBe(false);
    expect(isHardBrokenEvidence({ outcomeKind: "blocked" })).toBe(false);
    expect(isHardBrokenEvidence({ outcomeKind: "server-error" })).toBe(true);
  });
});
