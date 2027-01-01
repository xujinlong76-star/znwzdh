/**
 * 短链中枢 fetch 有界超时守卫（2026-12-26 fixall 轮）。
 *
 * `/s/<code>` 是对外分享入口，解析走中枢 GET /api/shortlinks/:code。
 * 此前该 fetch 无 signal，绕过了 lib/server/hub.ts 的
 * DEFAULT_READ_TIMEOUT_MS=10_000 口径：中枢 degraded/半开（TCP 连上
 * 但不回包）时请求无限挂起，route 里的 catch → 302 invalid 兜底
 * 永远触发不了。钉住 signal 存在且与 hub 层同为 10_000，改口径
 * 必须两处一起改。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  readFileSync(new URL("../../../" + rel, import.meta.url), "utf8");

describe("短链 /s/[code] 中枢 fetch 有界超时", () => {
  it("fetch 带 AbortSignal.timeout，且与 hub 层 DEFAULT_READ_TIMEOUT_MS 同值", () => {
    const route = read("apps/web-overlay/src/app/s/[code]/route.ts");
    const hub = read("apps/web-overlay/src/lib/server/hub.ts");
    const hubMs = hub.match(/DEFAULT_READ_TIMEOUT_MS = ([\d_]+)/)?.[1];
    expect(hubMs).toBeTruthy();
    expect(route).toContain(`signal: AbortSignal.timeout(${hubMs})`);
  });
});
