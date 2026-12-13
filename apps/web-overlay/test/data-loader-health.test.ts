import { describe, expect, it } from "vitest";
import { processNavigationData, processNavigationSubItem } from "@/lib/data-loader";

/**
 * health 透传口径（2026-11-25 首屏瘦身；2026-12-12 深测登记项收紧）。
 *
 * 背景一：navigation.json 的 4823 条站点记录里，每条都带一个全空的 health 对象
 * {ok:false, httpStatus:null, latencyMs:null, redirectTo:null, error:null, lastCheckedAt:null}，
 * 合计 527KB，占首页 RSC flight（2.03MB）的 26%。
 *
 * 背景二（深测登记）：生产首页 RSC 含 2473 个有巡检事实的 health 对象，
 * 原样透传把内部巡检细节一起下发给访客——error 长文（如 BOT_BLOCKED 前缀的
 * 判定说明）与 redirectTo（巡检跟随到的最终地址）。卡片/徽标/速览的全部
 * 消费方只读 ok / httpStatus / latencyMs / lastCheckedAt 四字段
 * （siteHealthState / siteHealthTitle 亦然），error 与 redirectTo 是
 * 巡检内部事实，不进公开载荷。
 *
 * 依据：siteHealthState()（lib/site-health.ts）对 lastCheckedAt 为空的输入
 * 直接返回 null——无徽标、无 title、不进「只看失效」筛选。即「未巡检的 health」
 * 在所有消费方眼里等价于「没有 health」。因此只透传真有巡检事实的那一份，
 * 且只透传公开四字段。
 */
describe("processNavigationSubItem：health 只在真有巡检事实时透传", () => {
  const base = { id: "s1", title: "站", href: "https://a.com", enabled: true };

  it("全空 health（lastCheckedAt 为空）被裁掉：与 siteHealthState(null) 等价", () => {
    const out = processNavigationSubItem({
      ...base,
      health: { ok: false, httpStatus: null, latencyMs: null, redirectTo: null, error: null, lastCheckedAt: null },
    });
    expect(out.health).toBeUndefined();
  });

  it("完全缺省 health 时仍是 undefined（不被凭空造出）", () => {
    const out = processNavigationSubItem(base);
    expect(out.health).toBeUndefined();
  });

  it("有巡检事实时只保留公开四字段，内部 error/redirectTo 被剥离", () => {
    const out = processNavigationSubItem({
      ...base,
      health: {
        ok: false,
        httpStatus: 403,
        latencyMs: 321,
        redirectTo: "https://a.com/final-landing",
        error: "BOT_BLOCKED: 第 1 层 HTTP 403，站点在线但拒绝巡检抓取，不等于已死，需浏览器层复核",
        lastCheckedAt: 1795000000000,
      },
    });
    expect(out.health).toEqual({
      ok: false,
      httpStatus: 403,
      latencyMs: 321,
      lastCheckedAt: 1795000000000,
    });
    const payload = JSON.stringify(out);
    expect(payload).not.toContain("BOT_BLOCKED");
    expect(payload).not.toContain("redirectTo");
    expect(payload).not.toContain('"error"');
  });

  it("公开载荷守卫：整份导航投影序列化后无内部巡检字段", () => {
    const out = processNavigationData({
      navigationItems: [
        {
          id: "c1",
          title: "分类",
          enabled: true,
          items: [
            {
              ...base,
              health: {
                ok: true,
                httpStatus: 200,
                latencyMs: 88,
                redirectTo: "https://a.com/elsewhere",
                error: "BOT_BLOCKED: 内部判定长文",
                lastCheckedAt: 1795000000000,
              },
            },
          ],
          subCategories: [
            {
              id: "c1-1",
              title: "子分类",
              enabled: true,
              items: [
                {
                  id: "s2",
                  title: "站二",
                  href: "https://b.com",
                  enabled: true,
                  health: {
                    ok: false,
                    httpStatus: null,
                    latencyMs: null,
                    redirectTo: "https://b.com/elsewhere",
                    error: "connection refused: 内部错误长文",
                    lastCheckedAt: 1795000000000,
                  },
                },
              ],
            },
          ],
        },
      ],
    } as never);
    const payload = JSON.stringify(out);
    expect(payload).not.toContain("BOT_BLOCKED");
    expect(payload).not.toContain("connection refused");
    expect(payload).not.toContain("redirectTo");
    expect(payload).not.toContain('"error"');
    // 公开四字段仍在（徽标事实不丢）
    expect(payload).toContain('"httpStatus":200');
    expect(payload).toContain('"lastCheckedAt":1795000000000');
  });

  it("裁剪前后 siteHealthState 结论一致（回归锚点：不许因裁剪改变任何徽标）", async () => {
    const { siteHealthState } = await import("@/lib/site-health");
    const empty = { ok: false, httpStatus: null, latencyMs: null, redirectTo: null, error: null, lastCheckedAt: null };
    expect(siteHealthState(processNavigationSubItem({ ...base, health: empty }).health)).toBe(
      siteHealthState(empty),
    );
    const checked = {
      ok: false,
      httpStatus: 403,
      latencyMs: 321,
      redirectTo: "https://a.com/final",
      error: "BOT_BLOCKED: 内部判定长文",
      lastCheckedAt: 1795000000000,
    };
    expect(siteHealthState(processNavigationSubItem({ ...base, health: checked }).health)).toEqual(
      siteHealthState(checked),
    );
  });
});

describe("processNavigationSubItem：视频平台类型按注册表保留（R1/S6）", () => {
  const base = { id: "v1", title: "视频", href: "https://example.com/v", enabled: true };
  const typeOf = (type: string) =>
    processNavigationSubItem({ ...base, videoConfig: { type } }).videoConfig?.type;

  it("非 B站/YouTube 的注册平台如实保留，不改写成 bilibili", () => {
    expect(typeOf("vimeo")).toBe("vimeo");
    expect(typeOf("ted")).toBe("ted");
    expect(typeOf("bilibili")).toBe("bilibili");
    expect(typeOf("youtube")).toBe("youtube");
  });

  it("未知与原型名回退 custom（hasOwn 防原型链穿透）", () => {
    expect(typeOf("constructor")).toBe("custom");
    expect(typeOf("__proto__")).toBe("custom");
    expect(typeOf("no-such-platform")).toBe("custom");
  });
});
