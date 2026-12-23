/**
 * 探活口径唯一事实源的契约测试。
 *
 * 锁两件事：
 *   1. **判定本身**：哪些状态码/异常算死，哪些只算「没测准」；
 *   2. **一致性**：同一份结论翻译到候选档位与深检 HTTP 结论时不得互相矛盾
 *      （历史上就是这里漂移，才出现「候选说不可达、深检说服务端异常」）。
 *
 * 全部不触网：policy 是纯函数。
 */
import { describe, expect, it, vi } from "vitest";
import {
  BOT_BLOCKED_STATUSES,
  CONFIRMED_GONE_STATUSES,
  classifyCorporateTerminalRedirect,
  classifyShutdownRedirect,
  classifyProbeError,
  classifyProbeStatus,
  isBotBlockedStatus,
  outcomeToCandidateGrade,
  outcomeToHttpVerdict,
} from "../src/probe-policy.ts";

const TIMEOUT = 2500;

describe("状态码口径：只有页面确定不存在才算死", () => {
  it.each([404, 410, 451])("%i 判 dead", (code) => {
    const o = classifyProbeStatus(code);
    expect(o?.kind).toBe("dead");
    expect(o?.reason).toContain("不存在");
  });

  it.each([500, 502, 503, 504])("%i 判 server-error，不当成已死", (code) => {
    const o = classifyProbeStatus(code);
    expect(o?.kind).toBe("server-error");
    expect(o?.reason).toContain("不等于站点已死");
    // 关键：不能出现「不可达」这种死亡通知
    expect(o?.reason).not.toContain("不可达");
  });

  it.each([401, 403, 405, 412, 418, 429])("%i 判 blocked（活着但拒绝爬虫）", (code) => {
    const o = classifyProbeStatus(code);
    expect(o?.kind).toBe("blocked");
    expect(o?.reason).toContain("拒绝爬虫");
  });

  it("400 无法区分风控与格式错误，只算未能验证", () => {
    const o = classifyProbeStatus(400);
    expect(o?.kind).toBe("unverified");
    expect(o?.reason).toContain("未能确认可用性");
  });

  it("408 是等待超时，不算死", () => {
    expect(classifyProbeStatus(408)?.kind).toBe("unverified");
  });

  it.each([200, 204, 301, 304])("1xx–3xx 不是失败，返回 null（%i）", (code) => {
    expect(classifyProbeStatus(code)).toBeNull();
  });

  it("机器拦截状态码集合与判定函数始终同步", () => {
    for (const code of BOT_BLOCKED_STATUSES) expect(isBotBlockedStatus(code)).toBe(true);
    for (const code of CONFIRMED_GONE_STATUSES) expect(isBotBlockedStatus(code)).toBe(false);
    expect(isBotBlockedStatus(200)).toBe(false);
  });
});

describe("异常口径：慢 ≠ 死", () => {
  it("超时判 unverified，文案写清「慢不等于死」", () => {
    const o = classifyProbeError(new Error("This operation was aborted"), { elapsedMs: TIMEOUT, timeoutMs: TIMEOUT });
    expect(o.kind).toBe("unverified");
    expect(o.reason).toContain("未响应");
    expect(o.reason).toContain("慢不等于死");
  });

  it("耗时逼近上限时，即使异常文本里没有 timeout 也判超时", () => {
    const o = classifyProbeError(new Error("socket hang up"), { elapsedMs: TIMEOUT * 0.99, timeoutMs: TIMEOUT });
    expect(o.kind).toBe("unverified");
  });

  it("连接被重置不判死", () => {
    const o = classifyProbeError(new Error("fetch failed"), { elapsedMs: 120, timeoutMs: TIMEOUT });
    expect(o.kind).toBe("unverified");
    expect(o.reason).toContain("连接中断");
  });

  it("未能判定日志压成单行：url/err 里的换行不能伪造日志行（CodeQL #259）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const o = classifyProbeError(new Error("fetch failed\n[probe-policy] 伪造行"), {
        elapsedMs: 120,
        timeoutMs: TIMEOUT,
        url: "https://example.com/\r\n伪造行",
      });
      expect(o.kind).toBe("unverified");
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0] ?? "");
      expect(line).not.toMatch(/[\r\n]/);
      expect(line).toContain('url="https://example.com/\\r\\n伪造行"'); // 带引号+转义字面量，真实换行已被压掉（上一行 not.toMatch 锁死）
    } finally {
      warn.mockRestore();
    }
  });

  it("域名不解析、端口拒绝、证书无效、跳转成环、SSRF 拒绝才是死", () => {
    const cases: Array<[string, string]> = [
      ["DNS 解析失败: gone.example", "域名无法解析"],
      ["connect ECONNREFUSED 1.2.3.4:443", "连接被拒绝"],
      ["unable to verify the first certificate", "证书无效"],
      ["重定向次数超过 6 次", "重定向次数过多"],
      ["目标是受保护网段: 127.0.0.1", "拒绝探测"],
    ];
    for (const [message, expected] of cases) {
      const o = classifyProbeError(new Error(message), { elapsedMs: 60, timeoutMs: TIMEOUT });
      expect(o.kind).toBe("dead");
      expect(o.reason).toContain(expected);
    }
  });

  it("原始英文错误不外泄（原因必须是可读中文）", () => {
    const o = classifyProbeError(new Error("getaddrinfo ENOTFOUND x"), { elapsedMs: 80, timeoutMs: TIMEOUT });
    expect(o.reason).not.toMatch(/ENOTFOUND|fetch failed|aborted/i);
  });
});

describe("口径一致性：候选档位与深检结论不得互相矛盾", () => {
  const statuses = [200, 301, 400, 401, 403, 404, 405, 408, 410, 412, 418, 429, 451, 500, 502, 503, 504];

  it("同一状态码在两个消费方的翻译保持对应关系", () => {
    for (const status of statuses) {
      const outcome = classifyProbeStatus(status);
      const grade = outcome ? outcomeToCandidateGrade(outcome.kind) : "verified";
      const verdict = outcome ? outcomeToHttpVerdict(outcome.kind) : null;

      if (verdict === "server-error") {
        // 5xx：两边界都必须说「未能验证」，绝不能说死
        expect(grade).toBe("unverified");
        expect(outcome?.kind).toBe("server-error");
      }
      if (verdict === "bot-blocked") {
        expect(grade).toBe("blocked");
      }
      if (verdict === "http-error") {
        expect(["dead", "unverified"]).toContain(grade);
      }
      if (verdict === null) {
        expect(grade).toBe("verified");
      }
      // 反向：判死的档位必须能给出 http-error（否则深检会说「健康」）
      if (grade === "dead") expect(verdict).toBe("http-error");
    }
  });

  it("只有 dead 这一档代表「确认失效」，其余非 verified 档都不得使用死亡措辞", () => {
    for (const status of statuses) {
      const outcome = classifyProbeStatus(status);
      if (!outcome) continue;
      const grade = outcomeToCandidateGrade(outcome.kind);
      if (grade === "dead") continue;
      expect(outcome.reason).not.toContain("不可达");
      expect(outcome.reason).not.toContain("已下线");
    }
  });
});

describe("企业站终点（U-429）：301/302 落到 corporate 域名不算存活", () => {
  it("真实旧错：www.jd.com 301 到 corporate.jd.com/home、终点 200，记未证实而非存活", () => {
    const o = classifyCorporateTerminalRedirect("https://www.jd.com", "https://corporate.jd.com/home", 200);
    expect(o?.kind).toBe("unverified");
    expect(o?.status).toBe(200);
    expect(o?.reason).toContain("未证实");
    expect(o?.reason).toContain("corporate.jd.com");
    expect(o?.reason).toContain("浏览器层复核");
    // 未证实翻成候选档位仍是 unverified，绝不能是 verified（存活）
    expect(outcomeToCandidateGrade(o!.kind)).toBe("unverified");
  });

  it("终点换成同站 corporate 子域也算：跨域即触发，不只认 jd.com", () => {
    const o = classifyCorporateTerminalRedirect("https://www.example.com", "https://corporate.example.com/", 200);
    expect(o?.kind).toBe("unverified");
  });

  it("终点与原站同域不算（corporate.example.com 本就是该站官网时）", () => {
    expect(
      classifyCorporateTerminalRedirect("https://corporate.example.com/", "https://corporate.example.com/home", 200),
    ).toBeNull();
  });

  it("跨域但终点不是企业站域名不算", () => {
    expect(classifyCorporateTerminalRedirect("https://www.example.com", "https://www.other.com/", 200)).toBeNull();
    // corporate 只出现在路径里也不算：看的是终点域名，不是 URL 文本
    expect(classifyCorporateTerminalRedirect("https://www.example.com", "https://www.other.com/corporate", 200)).toBeNull();
  });

  it("无重定向（终点即原站）不算", () => {
    expect(classifyCorporateTerminalRedirect("https://www.jd.com", "https://www.jd.com/", 200)).toBeNull();
  });

  it("域名大小写不影响判定，非法 URL 不抛错只返回 null", () => {
    expect(classifyCorporateTerminalRedirect("https://www.jd.com", "https://CORPORATE.JD.COM/home", 200)?.kind).toBe(
      "unverified",
    );
    expect(classifyCorporateTerminalRedirect("not-a-url", "https://corporate.jd.com/home", 200)).toBeNull();
    expect(classifyCorporateTerminalRedirect("https://www.jd.com", "not-a-url", 200)).toBeNull();
  });
});

describe("A-15 停服公告终点：重定向到停服页不算存活", () => {
  const soraShutdownHtml = `<!doctype html><html><head><title>Sora is shutting down</title></head>
    <body><h1>Thank you for creating with Sora</h1>
    <p>We have made the difficult decision to discontinue Sora. The service has ended and is no longer available.</p></body></html>`;

  it("真实旧错：openai.com/sora 重定向到停服公告页、终点 200，记未证实而非存活", () => {
    const o = classifyShutdownRedirect(
      "https://openai.com/sora",
      "https://openai.com/index/sora-shutdown/",
      soraShutdownHtml,
      200,
    );
    expect(o?.kind).toBe("unverified");
    expect(o?.reason).toContain("停服");
    expect(o?.reason).toContain("未证实");
    expect(outcomeToCandidateGrade(o!.kind)).toBe("unverified");
  });

  it("中文停服公告同样触发", () => {
    const html = `<html><head><title>服务停止公告</title></head><body><h1>停服公告</h1><p>本产品已停止服务，感谢多年陪伴。</p></body></html>`;
    const o = classifyShutdownRedirect("https://example.com/app", "https://example.com/notice/end", html, 200);
    expect(o?.kind).toBe("unverified");
  });

  it("无重定向时正文提及停服不触发（新闻/帮助页不是停服终点）", () => {
    const html = `<html><head><title>行业新闻</title></head><body><p>某竞品宣布 shutting down，用户迁移指南……</p></body></html>`;
    expect(classifyShutdownRedirect("https://example.com/news", "https://example.com/news", html, 200)).toBeNull();
  });

  it("重定向到正常页面不触发", () => {
    const html = `<html><head><title>产品首页</title></head><body><h1>欢迎使用</h1><p>功能介绍与定价。</p></body></html>`;
    expect(classifyShutdownRedirect("https://example.com/old", "https://example.com/new", html, 200)).toBeNull();
  });

  it("仅正文单处弱信号（无标题命中、不足两处）不触发，避免误杀", () => {
    const html = `<html><head><title>更新日志</title></head><body><p>旧版 API 已下线，请迁移到 v2。</p><p>其余功能正常。</p></body></html>`;
    expect(classifyShutdownRedirect("https://example.com/v1", "https://example.com/v2", html, 200)).toBeNull();
  });

  it("script 正文里的停服词不算信号，</script > 带空格结束标签也不漏", () => {
    // 旧正则剥离匹配不到 </script >，脚本里的停服词会漏进正文判定（误杀）；
    // 线性扫描按结束标签名定位，带空格/属性都整段跳过。
    const html = `<html><head><title>产品首页</title><script>var a="shutting down";var b="service has ended";</script ></head><body><h1>欢迎使用</h1><p>功能介绍与定价。</p></body></html>`;
    expect(classifyShutdownRedirect("https://example.com/old", "https://example.com/new", html, 200)).toBeNull();
  });

  it("未闭合 script 洪泛不挂死且不误判（线性扫描无回溯）", () => {
    const html = `<html><head><title>产品首页</title></head><body><h1>欢迎</h1>${"<script".repeat(20000)}`;
    expect(classifyShutdownRedirect("https://example.com/old", "https://example.com/new", html, 200)).toBeNull();
  });
});
