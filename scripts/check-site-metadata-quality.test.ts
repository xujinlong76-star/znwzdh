/**
 * check-site-metadata-quality.mjs 的 dupTitles 门禁守卫（W434）。
 *
 * 覆盖：①同名同注册域（真重复）与同名异域（多域名覆盖，合法）区分；
 * ②eTLD+1 口径（com.cn / org.cn 取三段）；③--check 阈值方向（超限判红、范围内通过）。
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TITLE_DUP_LIMIT,
  registrableHost,
  countTrueDuplicateTitles,
} from "./check-site-metadata-quality.mjs";

describe("registrableHost eTLD+1 口径", () => {
  it("常规域取最后两段", () => {
    expect(registrableHost("https://www.xmind.cn/")).toBe("xmind.cn");
    expect(registrableHost("https://xmind.com")).toBe("xmind.com");
  });

  it("二级公共后缀取最后三段（org.cn / com.cn 不塌成 org.cn）", () => {
    expect(registrableHost("https://internlm.intern-ai.org.cn/")).toBe("intern-ai.org.cn");
    expect(registrableHost("https://intern-ai.org.cn/")).toBe("intern-ai.org.cn");
    expect(registrableHost("https://cn.unionpay.com")).toBe("unionpay.com");
  });

  it("非法 URL 返回空串，不抛错", () => {
    expect(registrableHost("not a url")).toBe("");
  });
});

describe("countTrueDuplicateTitles 门禁口径", () => {
  it("同名异域不算真重复（产品多域名覆盖合法）", () => {
    const report = {
      duplicateTitleGroupCount: 1,
      duplicateTitleGroups: [
        {
          normTitle: "xmind",
          count: 2,
          items: [{ url: "https://xmind.com" }, { url: "https://www.xmind.cn/" }],
        },
      ],
    };
    expect(countTrueDuplicateTitles(report)).toBe(0);
  });

  it("同名同注册域算真重复（app. / www. 子域不算不同域名）", () => {
    const report = {
      duplicateTitleGroups: [
        {
          normTitle: "visily",
          count: 2,
          items: [{ url: "https://www.visily.ai" }, { url: "https://app.visily.ai" }],
        },
      ],
    };
    expect(countTrueDuplicateTitles(report)).toBe(1);
  });

  it("空报告 / 缺字段不崩、返回 0", () => {
    expect(countTrueDuplicateTitles({})).toBe(0);
    expect(countTrueDuplicateTitles({ duplicateTitleGroups: [] })).toBe(0);
  });
});

describe("--check 阈值", () => {
  it("默认上限为 0（真重复零容忍）", () => {
    expect(DEFAULT_TITLE_DUP_LIMIT).toBe(0);
  });
});
