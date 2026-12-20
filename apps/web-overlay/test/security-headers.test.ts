/**
 * 安全响应头（P2-4 第一批）。
 *
 * 真实缺口：`next.config.js` 的安全头只有四项基础头；缺 COOP/CORP，
 * CSP 只有「 enforce 」一档——一上线就可能把需要内联脚本的页面打挂。
 * 因此补两件事：
 *   1. COOP（same-origin-allow-popups，不伤 OAuth 弹窗登录）+ CORP（same-site）；
 *   2. CSP **report-only** 档位：与 enforce 同源的策略但只收集违规，
 *      先跑一周再决定 enforce（方案原话：「必须先 report-only 跑一周」）。
 *      2026-12-07 §6.1 实测证据齐备后默认已切 enforce + nonce 路线默认开，
 *      本文件验构建期 headers() 路径（NAVHUB_CSP_NONCE=0 时的下发口径），
 *      真默认（nonce 开）构建期不下发的断言在「默认档」内显式验证。
 *
 * 这里直接调 `headers()` 验证三种开关组合下的产物，而不是读源码猜。
 */
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

type HeaderEntry = { key: string; value: string };

let savedEnv: NodeJS.ProcessEnv | undefined;

beforeEach(() => {
  savedEnv = { ...process.env };
  // 本文件验构建期 headers() 路径：nonce 路线 2026-12-07 起默认开，构建期
  // 只在 NAVHUB_CSP_NONCE=0 时下发 CSP，故基线显式关 nonce；真默认（nonce
  // 开）构建期不下发的断言在对应 it 内删掉此变量验证。
  process.env.NAVHUB_CSP_NONCE = "0";
});

afterEach(() => {
  if (savedEnv) {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  }
});

function loadHeaders(): Promise<HeaderEntry[]> {
  // 清了缓存再加载，保证读到当前 env
  const path = require.resolve("../next.config.js");
  delete require.cache[path];
  const config = require(path);
  return config.headers().then((rules: Array<{ headers: HeaderEntry[] }>) => rules[0].headers);
}

function find(headers: HeaderEntry[], key: string): HeaderEntry | undefined {
  return headers.find((h) => h.key === key);
}

describe("安全响应头：默认档", () => {
  it("基础四件套 + COOP/CORP 常开", async () => {
    delete process.env.NAVHUB_CSP;
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    delete process.env.NAVHUB_COOP;
    const headers = await loadHeaders();

    expect(find(headers, "X-Content-Type-Options")?.value).toBe("nosniff");
    expect(find(headers, "Referrer-Policy")?.value).toBe("strict-origin-when-cross-origin");
    expect(find(headers, "X-Frame-Options")?.value).toBe("SAMEORIGIN");
    expect(find(headers, "Permissions-Policy")?.value).toBe("geolocation=(), microphone=(), camera=()");
    // COOP 必须是 allow-popups 变体：OAuth 弹窗登录依赖 opener 关系
    expect(find(headers, "Cross-Origin-Opener-Policy")?.value).toBe("same-origin-allow-popups");
    expect(find(headers, "Cross-Origin-Resource-Policy")?.value).toBe("same-site");
    // R33：跨域策略文件一律禁掉
    expect(find(headers, "X-Permitted-Cross-Domain-Policies")?.value).toBe("none");
  });

  it("构建期默认 enforce（NONCE=0）：2026-12-07 默认切 enforce", async () => {
    // 行为变更原因（不是「改断言凑绿」）：R22 时默认 report-only 的理由是
    // 没有满足 §6 门槛的观察数据、直接 enforce 等于跳过路线图；§6.1 实施线
    // 已补齐——nonce 档 enforce 实测零拦截（collect-prod-enforce5：11 页
    // 全 200、cspFailures 0）+ report-only 采集零 CSP 违规，William
    // 2026-12-07 拍板默认 enforce。构建期路径（NONCE=0）同口径：默认下发
    // enforce，观察档改由 NAVHUB_CSP_REPORT_ONLY=1 显式打开（见「CSP 三档
    // 开关」），彻底关闭仍用 NAVHUB_CSP=off。
    delete process.env.NAVHUB_CSP;
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    delete process.env.NAVHUB_CSP_REPORT_URI;
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp).toBeDefined();
    expect(csp!.value).toContain("default-src 'self'");
    expect(csp!.value).toContain("report-uri /api/csp-report");
  });

  it("真默认（nonce 开）：构建期不下发 CSP，proxy 运行时 enforce 下发", async () => {
    delete process.env.NAVHUB_CSP_NONCE;
    delete process.env.NAVHUB_CSP;
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy")).toBeUndefined();
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
    expect(find(headers, "Reporting-Endpoints")).toBeUndefined();
    // 运行时档位口径（默认 enforce + nonce 默认开）由 csp-policy.test 守卫；
    // 基础安全头构建期照常下发，不因 nonce 接管 CSP 而缺失。
    expect(find(headers, "X-Content-Type-Options")?.value).toBe("nosniff");
  });

  it("NAVHUB_CSP=off → 彻底不下发 CSP（个人部署逃生口）", async () => {
    process.env.NAVHUB_CSP = "off";
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy")).toBeUndefined();
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });
});

describe("CSP 三档开关", () => {
  it("NAVHUB_CSP=1 → enforce 档", async () => {
    process.env.NAVHUB_CSP = "1";
    const headers = await loadHeaders();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp).toBeDefined();
    expect(csp!.value).toContain("default-src 'self'");
    expect(csp!.value).toContain("object-src 'none'");
    // 投机算式的 new Function 已移除，生产不再需要 unsafe-eval
    expect(csp!.value).not.toContain("unsafe-eval");
    // 没有 report-only 时不应同时下发两个变体（浏览器会都执行）
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });

  it("NAVHUB_CSP_REPORT_ONLY=1 → 只收集不拦截，且不与 enforce 同时下发", async () => {
    delete process.env.NAVHUB_CSP;
    process.env.NAVHUB_CSP_REPORT_ONLY = "1";
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy")).toBeUndefined();
    const ro = find(headers, "Content-Security-Policy-Report-Only");
    expect(ro).toBeDefined();
    expect(ro!.value).toContain("default-src 'self'");
  });

  it("NAVHUB_CSP_REPORT_URI 指定时追加 report-uri", async () => {
    process.env.NAVHUB_CSP_REPORT_ONLY = "1";
    process.env.NAVHUB_CSP_REPORT_URI = "https://csp.example.com/report";
    const headers = await loadHeaders();
    const ro = find(headers, "Content-Security-Policy-Report-Only");
    expect(ro!.value).toContain("report-uri https://csp.example.com/report");
  });

  it("R23/R33 收敛：frame-ancestors + upgrade-insecure-requests 在列，connect-src 已收窄", async () => {
    process.env.NAVHUB_CSP = "1";
    const headers = await loadHeaders();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp).toBeDefined();
    expect(csp!.value).toContain("frame-ancestors 'self'");
    expect(csp!.value).toContain("upgrade-insecure-requests");
    // connect-src 不再是 https:/wss:/ws: 通配：同源 + GA 端点（按指令精确比对，
    // 不能用子串匹配——"https://www.googletagmanager.com" 本身就含 "https:" 前缀）。
    // 2026-12-07 §6.1 行为变更（非凑绿）：精确值新增 region1 区域端点（GA4
    // 部分区域 beacon 走该域）与 PostHog 成长埋点端点（growth-analytics 直发
    // us.i.posthog.com，旧值会把埋点在 enforce 下拦掉）；仍是逐域名白名单，
    // 通配禁令不变。
    const connectSrc = csp!.value
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("connect-src"));
    expect(connectSrc).toBe(
      "connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com https://region1.google-analytics.com https://us.i.posthog.com",
    );
    // script-src 的 unsafe-inline 仍在：首屏预涂脚本 + Next 动态内联脚本须走
    // middleware nonce 改造才能去掉（见 next.config.js 注释与 W3 笔记），硬去会打挂首屏
    expect(csp!.value).toContain("script-src 'self' 'unsafe-inline'");
  });

  it("enforce 档同样支持 report-uri（上线后继续收集违规）", async () => {
    process.env.NAVHUB_CSP = "1";
    process.env.NAVHUB_CSP_REPORT_URI = "https://csp.example.com/report";
    const headers = await loadHeaders();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp!.value).toContain("report-uri https://csp.example.com/report");
  });

  it("两个开关同时打开时 enforce 优先，不重复下发 Report-Only", async () => {
    process.env.NAVHUB_CSP = "1";
    process.env.NAVHUB_CSP_REPORT_ONLY = "1";
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy")).toBeDefined();
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });

  it("enforce 与 report-only 的指令逐字一致（单一事实源，防策略漂移）", async () => {
    process.env.NAVHUB_CSP = "1";
    const enforced = find(await loadHeaders(), "Content-Security-Policy")!.value;
    delete process.env.NAVHUB_CSP;
    process.env.NAVHUB_CSP_REPORT_ONLY = "1";
    const observed = find(await loadHeaders(), "Content-Security-Policy-Report-Only")!.value;
    expect(observed).toBe(enforced);
  });
});

describe("§6.1 策略补全（2026-12-07 实施线）", () => {
  // 缺口来源：fix-61-csp-assessment 评估报告 §5.1/§5.3 逐指令判定。
  // 每条断言对应一个真实加载面（不是为凑绿放宽）：
  //   - media-src：video-bilibili-hd-player direct 阶段用外部 https streamUrl，
  //     缺 media-src 时回落 default-src 'self' 会把直链视频全拦；
  //   - frame-src 'self'：同源/相对 iframe（沙盒 harness、预览）须放行；
  //   - worker-src/manifest-src：显式化，避免回落语义不清；
  //   - img-src blob:：marketplace 详情校验允许 blob: 预览图；
  //   - script-src GA 精确域名：GA 外链脚本在 enforce 下须可加载
  //     （只加精确域名，不加 https: 通配）；
  //   - connect-src region1 + PostHog：GA4 区域端点与成长埋点直发端点；
  //   - style-src-elem/attr 拆分：内联 style 属性单独成策（nonce 管不到属性）；
  //   - report-to + Reporting-Endpoints：现代浏览器结构化上报通道，
  //     与 report-uri 并存（report-uri 保留兼容旧浏览器）。
  function directive(csp: string, name: string): string {
    return (
      csp
        .split(";")
        .map((d) => d.trim())
        .find((d) => d === name || d.startsWith(name + " ")) ?? ""
    );
  }

  it("media-src 放行 https 直链与 blob（direct 视频不回落 default-src）", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(directive(csp, "media-src")).toBe("media-src 'self' https: blob:");
  });

  it("frame-src 含 'self'（同源 iframe 不被拦）", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(directive(csp, "frame-src")).toContain("'self'");
    expect(directive(csp, "frame-src")).toContain("https:");
  });

  it("worker-src 与 manifest-src 显式化", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(directive(csp, "worker-src")).toBe("worker-src 'self'");
    expect(directive(csp, "manifest-src")).toBe("manifest-src 'self'");
  });

  it("img-src 放行 blob: 预览图", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(directive(csp, "img-src")).toContain("blob:");
  });

  it("script-src 给 GA 精确域名（enforce 下 GA 不被拦，且不引入 https: 通配）", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    const scriptSrc = directive(csp, "script-src");
    expect(scriptSrc).toContain("https://www.googletagmanager.com");
    // 精确域名之外的 https: 通配不许出现（按 token 比对，避免子串误判）
    expect(scriptSrc.split(/\s+/)).not.toContain("https:");
  });

  it("connect-src 含 GA 区域端点与 PostHog 默认端点", async () => {
    process.env.NAVHUB_CSP = "1";
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    const connectSrc = directive(csp, "connect-src");
    expect(connectSrc).toContain("https://region1.google-analytics.com");
    expect(connectSrc).toContain("https://us.i.posthog.com");
  });

  it("connect-src 跟随 NEXT_PUBLIC_POSTHOG_HOST 自定义端点（构建期同源）", async () => {
    process.env.NAVHUB_CSP = "1";
    process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://eu.i.posthog.com";
    try {
      const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
      expect(directive(csp, "connect-src")).toContain("https://eu.i.posthog.com");
    } finally {
      delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    }
  });

  it("style 策略拆分：elem 与 attr 单独成策", async () => {
    process.env.NAVHUB_CSP = "1";
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(directive(csp, "style-src-elem")).toBe("style-src-elem 'self' 'unsafe-inline'");
    expect(directive(csp, "style-src-attr")).toBe("style-src-attr 'unsafe-inline'");
  });

  it("report-to 与 Reporting-Endpoints 并存（结构化上报通道）", async () => {
    delete process.env.NAVHUB_CSP;
    delete process.env.NAVHUB_CSP_REPORT_URI;
    const headers = await loadHeaders();
    // 默认 enforce 后上报双通道随 enforce 头下发（enforce 后仍持续收集违规，
    // 回滚判定靠它）；断言对象由旧默认的 Report-Only 头改为 enforce 头。
    const csp = find(headers, "Content-Security-Policy")!.value;
    expect(csp).toContain("report-uri /api/csp-report");
    expect(csp).toContain("report-to csp-endpoint");
    const endpoints = find(headers, "Reporting-Endpoints");
    expect(endpoints?.value).toContain('csp-endpoint="/api/csp-report"');
  });

  it("NAVHUB_CSP_NONCE=1 → 构建期不下发 CSP（proxy 按请求 nonce 下发）", async () => {
    process.env.NAVHUB_CSP_NONCE = "1";
    try {
      const headers = await loadHeaders();
      expect(find(headers, "Content-Security-Policy")).toBeUndefined();
      expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
      // Reporting-Endpoints 也由 proxy 在 nonce 模式下发，构建期不重复
      expect(find(headers, "Reporting-Endpoints")).toBeUndefined();
      // 基础安全头不受影响
      expect(find(headers, "X-Content-Type-Options")?.value).toBe("nosniff");
    } finally {
      delete process.env.NAVHUB_CSP_NONCE;
    }
  });

  it("构建期指令与 lib/csp-policy 逐字同源（防双份策略漂移）", async () => {
    const { buildCspDirectives } = await import("../src/lib/csp-policy");
    process.env.NAVHUB_CSP = "1";
    delete process.env.NAVHUB_CSP_REPORT_URI;
    const csp = find(await loadHeaders(), "Content-Security-Policy")!.value;
    const withoutReporting = csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => !d.startsWith("report-uri") && !d.startsWith("report-to"))
      .join("; ");
    expect(withoutReporting).toBe(buildCspDirectives());
  });
});

describe("COOP 可关：性能审计构建用", () => {
  // 2026-11-22 实测：COOP 让导航提交时切 browsing context group，Chromium 丢掉
  // 真实导航的 navigationStart trace 事件 → Lighthouse 全部性能审计报
  // NO_NAVSTART（受控实验：同一份 HTML，只改这一个头，去掉即恢复出分）。
  // OAuth 弹窗登录仍需要它，故默认保持开，只给审计构建留一个关闭位。
  it("NAVHUB_COOP=off → 不下发 COOP，其余安全头一个不少", async () => {
    process.env.NAVHUB_COOP = "off";
    const headers = await loadHeaders();

    expect(find(headers, "Cross-Origin-Opener-Policy")).toBeUndefined();
    // 只关 COOP：CORP 与基础头不能被顺手带走
    expect(find(headers, "Cross-Origin-Resource-Policy")?.value).toBe("same-site");
    expect(find(headers, "X-Content-Type-Options")?.value).toBe("nosniff");
    expect(find(headers, "X-Frame-Options")?.value).toBe("SAMEORIGIN");
    expect(find(headers, "Permissions-Policy")?.value).toBe("geolocation=(), microphone=(), camera=()");
    expect(find(headers, "Referrer-Policy")?.value).toBe("strict-origin-when-cross-origin");
  });

  it("其它取值（on / 1 / 空）都按默认开处理，不给脏值开口子", async () => {
    for (const raw of ["on", "1", "", "same-origin"]) {
      process.env.NAVHUB_COOP = raw;
      const headers = await loadHeaders();
      expect(find(headers, "Cross-Origin-Opener-Policy")?.value, `NAVHUB_COOP=${JSON.stringify(raw)}`).toBe(
        "same-origin-allow-popups",
      );
    }
  });
});

describe("HSTS 下发口径（2026-12-18 深测 N1 修订）", () => {
  // 行为变更原因（不是「改断言凑绿」）：旧口径「只在 NAVHUB_HSTS=1 或
  // NAVHUB_PUBLIC_URL=https 时下发」在宝塔生产构建上两个 env 都没设，
  // 应用层 HTML 响应实测无 HSTS（nginx 侧有、Next 侧没有）。生产构建
  // 默认下发、显式 http 公开地址或 NAVHUB_HSTS=0 才关，http 自托管仍有
  // 明确逃生门；非生产（dev/test）维持旧口径不下发。
  it("非生产且无 NAVHUB_PUBLIC_URL 时不下发（dev 不被强制升级）", async () => {
    delete process.env.NAVHUB_HSTS;
    delete process.env.NAVHUB_PUBLIC_URL;
    (process.env as Record<string, string>).NODE_ENV = "development";
    const headers = await loadHeaders();
    expect(find(headers, "Strict-Transport-Security")).toBeUndefined();
  });

  it("生产构建默认下发（env 全缺也不裸奔，与 nginx 口径一致）", async () => {
    delete process.env.NAVHUB_HSTS;
    delete process.env.NAVHUB_PUBLIC_URL;
    (process.env as Record<string, string>).NODE_ENV = "production";
    const headers = await loadHeaders();
    expect(find(headers, "Strict-Transport-Security")?.value).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it("生产 + NAVHUB_HSTS=0 显式关闭（http 自托管逃生门）", async () => {
    process.env.NAVHUB_HSTS = "0";
    delete process.env.NAVHUB_PUBLIC_URL;
    (process.env as Record<string, string>).NODE_ENV = "production";
    const headers = await loadHeaders();
    expect(find(headers, "Strict-Transport-Security")).toBeUndefined();
  });

  it("生产 + 显式 http 公开地址不下发（明确 http 形态不强制升级）", async () => {
    delete process.env.NAVHUB_HSTS;
    process.env.NAVHUB_PUBLIC_URL = "http://nav.example.com";
    (process.env as Record<string, string>).NODE_ENV = "production";
    const headers = await loadHeaders();
    expect(find(headers, "Strict-Transport-Security")).toBeUndefined();
  });

  it("https 公开地址时下发", async () => {
    delete process.env.NAVHUB_HSTS;
    process.env.NAVHUB_PUBLIC_URL = "https://nav.example.com";
    const headers = await loadHeaders();
    // R24：与中枢取值对齐为 1 年 + includeSubDomains（旧值 180 天、无 includeSubDomains）
    expect(find(headers, "Strict-Transport-Security")?.value).toBe("max-age=31536000; includeSubDomains");
  });
});

// env 卫生（D2）：恢复本文件改写的环境变量，避免驻留同 worker 的后续文件
afterAll(() => {
  delete process.env.NAVHUB_CSP;
  delete process.env.NAVHUB_CSP_REPORT_ONLY;
  delete process.env.NAVHUB_CSP_REPORT_URI;
  delete process.env.NAVHUB_CSP_NONCE;
  delete process.env.NAVHUB_PUBLIC_URL;
  delete process.env.NAVHUB_COOP;
});
