/**
 * 百度普通收录推送纯函数层回归测试（#844 收录数据回路）。
 *
 * 钉住的口径：
 * - 只推本站 canonical URL：跨 host/非法/重复逐项计数，绝不静默丢弃
 *   （跨 host 进 not_same_site 还浪费当日配额）；
 * - 单次上限 2000 条分批；
 * - token 出现在推送 URL 的 query 里，任何日志文本必须先打码；
 * - remain 是当日配额唯一可信读数：remain=0 或任一批失败即停。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 .mjs 库无类型声明，与 scripts/lib 其他守卫同口径
import {
  BAIDU_BATCH_LIMIT,
  buildPushUrl,
  chunkUrls,
  filterPushUrls,
  parsePushResponse,
  parseSitemapLocs,
  redactToken,
  summarizeBatches,
} from "./lib/baidu-push.mjs";

const ORIGIN = "https://www.58q8.com";

describe("parseSitemapLocs", () => {
  it("提取 loc 并解码 XML 实体", () => {
    const xml = `<urlset><url><loc>${ORIGIN}/</loc></url><url><loc>${ORIGIN}/search?a=1&amp;b=2</loc></url></urlset>`;
    expect(parseSitemapLocs(xml)).toEqual([`${ORIGIN}/`, `${ORIGIN}/search?a=1&b=2`]);
  });
});

describe("filterPushUrls", () => {
  it("跨 host/非法/重复逐项计数，只留本站 URL", () => {
    const r = filterPushUrls(
      [
        `${ORIGIN}/a`,
        `${ORIGIN}/a`,
        "https://58q8.com/b", // apex 与 canonical www 不同 host，必须丢弃并计数
        "https://example.com/c",
        "not-a-url",
        "ftp://www.58q8.com/d",
        `${ORIGIN}/e`,
      ],
      ORIGIN,
    );
    expect(r.urls).toEqual([`${ORIGIN}/a`, `${ORIGIN}/e`]);
    expect(r.duplicates).toBe(1);
    expect(r.droppedCrossHost).toBe(2);
    expect(r.droppedInvalid).toBe(2);
  });
});

describe("chunkUrls", () => {
  it("按百度单次上限 2000 分批，余数成尾批", () => {
    const urls = Array.from({ length: BAIDU_BATCH_LIMIT * 2 + 3 }, (_, i) => `${ORIGIN}/${i}`);
    const batches = chunkUrls(urls);
    expect(batches.map((b: string[]) => b.length)).toEqual([2000, 2000, 3]);
  });

  it("空清单零批，非法批大小抛错", () => {
    expect(chunkUrls([])).toEqual([]);
    expect(() => chunkUrls(["x"], 0)).toThrow();
  });
});

describe("buildPushUrl / redactToken", () => {
  it("site 取 canonical host，token 进 query 且可打码", () => {
    const url = buildPushUrl(ORIGIN, "secret-token-123");
    expect(url).toBe("http://data.zz.baidu.com/urls?site=www.58q8.com&token=secret-token-123");
    expect(redactToken(`请求失败 ${url}`, "secret-token-123")).not.toContain("secret-token-123");
    expect(redactToken(`请求失败 ${url}`, "secret-token-123")).toContain("<token>");
  });
});

describe("parsePushResponse", () => {
  it("成功响应归一化 success/remain/not_same_site/not_valid", () => {
    const r = parsePushResponse(
      200,
      JSON.stringify({ success: 1998, remain: 8000, not_same_site: ["https://x/"], not_valid: ["bad"] }),
    );
    expect(r).toMatchObject({ ok: true, success: 1998, remain: 8000 });
    expect(r.notSameSite).toHaveLength(1);
    expect(r.notValid).toHaveLength(1);
  });

  it("token 错等失败响应 ok=false 并带 message", () => {
    const r = parsePushResponse(401, JSON.stringify({ error: 401, message: "token is not valid" }));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("token is not valid");
  });

  it("非 JSON 响应 ok=false，不抛错", () => {
    const r = parsePushResponse(502, "<html>bad gateway</html>");
    expect(r.ok).toBe(false);
  });
});

describe("summarizeBatches", () => {
  it("remain=0 即停（当日配额耗尽）", () => {
    const s = summarizeBatches([{ ok: true, success: 2000, remain: 0 }]);
    expect(s.shouldStop).toBe(true);
    expect(s.totalSuccess).toBe(2000);
  });

  it("任一批失败即停，成功数只算成功批", () => {
    const s = summarizeBatches([
      { ok: true, success: 2000, remain: 5000 },
      { ok: false, error: "token is not valid" },
    ]);
    expect(s.shouldStop).toBe(true);
    expect(s.failed).toBe(true);
    expect(s.totalSuccess).toBe(2000);
  });

  it("全部成功且 remain>0 继续", () => {
    const s = summarizeBatches([{ ok: true, success: 10, remain: 9990 }]);
    expect(s.shouldStop).toBe(false);
  });
});

describe("parsePushResponse 严格校验（脏值 fail-closed，防假成功）", () => {
  it("非 2xx 即使带 success 也不算成功", () => {
    expect(parsePushResponse(500, JSON.stringify({ success: 10, remain: 5 })).ok).toBe(false);
    expect(parsePushResponse(401, JSON.stringify({ success: 10 })).ok).toBe(false);
  });

  it("success 负数/小数/非数字/布尔一律 ok=false，不归一为 0 假成功", () => {
    for (const success of [-1, 1.5, "abc", "10", true, null]) {
      expect(parsePushResponse(200, JSON.stringify({ success, remain: 5 })).ok).toBe(false);
    }
  });

  it("remain 负数/小数/字符串 ok=false；缺失或 null 仍可成功且 remain=null", () => {
    for (const remain of [-5, 2.5, "100"]) {
      expect(parsePushResponse(200, JSON.stringify({ success: 1, remain })).ok).toBe(false);
    }
    expect(parsePushResponse(200, JSON.stringify({ success: 1 })).remain).toBeNull();
    expect(parsePushResponse(200, JSON.stringify({ success: 1, remain: null })).ok).toBe(true);
  });

  it("not_same_site/not_valid 非字符串数组 ok=false，不静默当空", () => {
    expect(parsePushResponse(200, JSON.stringify({ success: 1, not_valid: "bad" })).ok).toBe(false);
    expect(parsePushResponse(200, JSON.stringify({ success: 1, not_same_site: [42] })).ok).toBe(false);
  });

  it("success=0 的合法响应仍 ok（整批被拒由计数呈现，不误判失败）", () => {
    const r = parsePushResponse(200, JSON.stringify({ success: 0, remain: 0, not_valid: ["x"] }));
    expect(r.ok).toBe(true);
    expect(r.success).toBe(0);
  });
});

describe("summarizeBatches remain 防御", () => {
  it("remain 负数也停推（不继续烧配额）", () => {
    expect(summarizeBatches([{ ok: true, success: 1, remain: -1 }]).shouldStop).toBe(true);
  });
});
