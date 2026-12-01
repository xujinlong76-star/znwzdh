/**
 * data-loader 的 hubId 透传（03 §2.3 步骤 2、§8 第 20 项）。
 *
 * 白名单静默丢字段是活链打通最容易踩的坑：navigation.json 的条目带 hubId，
 * 但 processNavigationSubItem / slimNavigationItem 任一处忘加都会把它裁掉，
 * 且无报错。这里锁三件事：
 *   1. hubId 条件透传：与 id 相同时省略、不同时原样透传（2026-12-01 首屏瘦身契约）；
 *   2. 没有 hubId 时保持 undefined，不硬造值；缺省消费按 `hubId ?? id`；
 *   3. 其余字段行为不变（health / tags / videoConfig 既有语义不被顺手破坏）。
 */
import { describe, expect, it } from "vitest";

import { processNavigationSubItem } from "@/lib/data-loader";

describe("processNavigationSubItem：hubId 透传", () => {
  it("hubId 原样透传（12 位与 16 位 id 同款）", () => {
    const out12 = processNavigationSubItem({
      id: "nav-da02af4f6414",
      title: "ChatGPT",
      href: "https://chatgpt.com",
      enabled: true,
      hubId: "nav-da02af4f6414",
    });
    // hubId === id → 新契约省略（不再重复写一份 UUID）
    expect(out12.hubId).toBeUndefined();
    // 语义断言：消费方按 ?? id 取仍然拿到正确 id
    expect(out12.hubId ?? out12.id).toBe("nav-da02af4f6414");

    // 16 位 hex id（Portainer 等 6 站）不得被格式假设误杀
    const out16 = processNavigationSubItem({
      id: "nav-037d194bcc9a5df7",
      title: "Portainer",
      href: "https://www.portainer.io",
      enabled: true,
      hubId: "nav-037d194bcc9a5df7",
    });
    expect(out16.hubId).toBeUndefined();
    expect(out16.hubId ?? out16.id).toBe("nav-037d194bcc9a5df7");
  });

  it("没有 hubId 时保持 undefined（不硬造值、不拿 id 补）", () => {
    const out = processNavigationSubItem({
      id: "nav-aaaaaaaaaaaa",
      title: "示例站",
      href: "https://example.com/",
      enabled: true,
    });
    expect(out.hubId).toBeUndefined();
  });

  it("hubId 与 id 不同时透传（分片场景，双向钉住分支）", () => {
    const out = processNavigationSubItem({
      id: "nav-111111111111",
      hubId: "nav-222222222222", // 刻意不同
      title: "分片站", href: "https://example.com/", enabled: true,
    });
    expect(out.hubId).toBe("nav-222222222222");
    expect(out.hubId ?? out.id).toBe("nav-222222222222");
  });

  it("其余字段行为不变（health / tags 仍透传）", () => {
    const out = processNavigationSubItem({
      id: "nav-bbbbbbbbbbbb",
      title: "带健康站",
      href: "https://example.com/",
      enabled: true,
      hubId: "nav-bbbbbbbbbbbb",
      tags: ["测试"],
      health: { ok: true, latencyMs: 120, httpStatus: 200, lastCheckedAt: 1700000000000 },
    });
    expect(out.tags).toEqual(["测试"]);
    expect(out.health).toEqual({ ok: true, latencyMs: 120, httpStatus: 200, lastCheckedAt: 1700000000000 });
    expect(out.hubId).toBeUndefined();
    expect(out.hubId ?? out.id).toBe("nav-bbbbbbbbbbbb");
  });
});
