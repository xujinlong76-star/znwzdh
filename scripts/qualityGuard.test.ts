/**
 * detectProvider 主机判定（CodeQL #331/#332）：按解析后的 hostname
 * 精确匹配，路径/子域里出现渠道域名不得误判。
 */
import { describe, expect, it } from "vitest";
import { detectProvider } from "./qualityGuard.ts";

describe("detectProvider", () => {
  it("真实渠道主机正确识别", () => {
    expect(detectProvider("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x")).toBe("wecom");
    expect(detectProvider("https://oapi.dingtalk.com/robot/send?access_token=x")).toBe("dingtalk");
    expect(detectProvider("https://open.feishu.cn/open-apis/bot/v2/hook/x")).toBe("feishu");
    expect(detectProvider("https://open.larksuite.com/open-apis/bot/v2/hook/x")).toBe("feishu");
  });

  it("仿冒主机不误判（路径/后缀子域/子串）", () => {
    expect(detectProvider("https://evil.example.com/qyapi.weixin.qq.com")).toBe("generic");
    expect(detectProvider("https://qyapi.weixin.qq.com.evil.example.com/hook")).toBe("generic");
    expect(detectProvider("https://evil.example.com/oapi.dingtalk.com")).toBe("generic");
    expect(detectProvider("https://open.feishu.cn.evil.example.com/hook")).toBe("generic");
  });

  it("非法 URL 回 generic", () => {
    expect(detectProvider("not a url")).toBe("generic");
    expect(detectProvider("")).toBe("generic");
  });
});
