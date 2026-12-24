/**
 * data-loader 的 videoConfig 字段裁剪（2026-12-17 首屏 payload 瘦身）。
 *
 * 根因：`processNavigationSubItem` 此前对 videoConfig **无条件写满 23 个键**
 * （type 必填 + 22 个可选键），而导航条目里这些键绝大多数为 undefined——
 * React Flight 对显式写出的 undefined 序列化成 `"key":"$undefined"`
 * （11–25 字节/条），几千条视频条目合计几十 KB 纯噪音进首屏 flight。
 *
 * 这里锁三件事：
 *   1. videoConfig 只写「有值」的键——raw 里 undefined 的键一个都不出现
 *      （Object.keys 恰好等于有值键集合，不含任何 `$undefined` 序列化噪音）；
 *   2. type 必填且永远写出（平台注册表校验，非法类型回退 custom 的语义不变）；
 *   3. 有值的字段照常透传（含 stats/chapters/mirrors/danmaku/transcript
 *      这些有消费方的字段），消费方按可选链 / `??` / `|| []` 兜底读取。
 *
 * 消费方兜底口径见 types/navigation.ts VideoConfig 注释；本测试只锁
 * loader 侧「缺省即省略」，不改任何业务源码语义。
 */
import { describe, expect, it } from "vitest";

import { processNavigationSubItem } from "../src/lib/data-loader";

describe("processNavigationSubItem：videoConfig 缺省即省略", () => {
  it("raw 里 undefined 的键一律不写出（只留有值键）", () => {
    const out = processNavigationSubItem({
      id: "v1",
      title: "视频站",
      href: "https://example.com",
      videoConfig: { type: "youtube", videoId: "dQw4w9WgXcQ" },
    });
    // 恰好两个键：type（必填）+ videoId（有值）；其余 21 个可选键全部省略
    expect(Object.keys(out.videoConfig ?? {})).toEqual(["type", "videoId"]);
    expect(out.videoConfig).toEqual({ type: "youtube", videoId: "dQw4w9WgXcQ" });
  });

  it("全字段有值时全部透传（含有消费方的数组字段）", () => {
    const out = processNavigationSubItem({
      id: "v2",
      title: "全字段视频站",
      href: "https://example.com",
      videoConfig: {
        type: "bilibili",
        videoId: "BV1xx",
        bvid: "BV1xx411c7mD",
        author: "某UP主",
        durationSec: 600,
        stats: { views: 100 },
        chapters: [{ title: "第一节", startSec: 0 }],
        mirrors: [{ url: "https://mirror.example.com", quality: "1080p" }],
        danmaku: [{ timeSec: 5, text: "好" }],
        transcript: [{ startSec: 0, text: "hello" }],
      },
    });
    expect(out.videoConfig).toEqual({
      type: "bilibili",
      videoId: "BV1xx",
      bvid: "BV1xx411c7mD",
      author: "某UP主",
      durationSec: 600,
      stats: { views: 100 },
      chapters: [{ title: "第一节", startSec: 0 }],
      mirrors: [{ url: "https://mirror.example.com", quality: "1080p" }],
      danmaku: [{ timeSec: 5, text: "好" }],
      transcript: [{ startSec: 0, text: "hello" }],
    });
  });

  it("videoConfig 为空对象时只写回退后的 type", () => {
    const out = processNavigationSubItem({
      id: "v3",
      title: "坏类型",
      href: "https://example.com",
      videoConfig: { type: "toutube" },
    });
    // 非法类型回退 custom（既有语义保留）；其余键省略
    expect(Object.keys(out.videoConfig ?? {})).toEqual(["type"]);
    expect(out.videoConfig?.type).toBe("custom");
  });

  it("没有 videoConfig 时保持 undefined（不硬造空对象）", () => {
    const out = processNavigationSubItem({
      id: "v4",
      title: "普通站点",
      href: "https://example.com",
    });
    expect(out.videoConfig).toBeUndefined();
  });

  it("其余字段行为不变（tags/health 等既有放行语义不被顺手破坏）", () => {
    const out = processNavigationSubItem({
      id: "v5",
      title: "混合条目",
      href: "https://example.com",
      tags: ["大模型"],
      videoConfig: { type: "youtube", videoId: "v5" },
    });
    expect(out.tags).toEqual(["大模型"]);
    expect(out.videoConfig).toEqual({ type: "youtube", videoId: "v5" });
  });
});
