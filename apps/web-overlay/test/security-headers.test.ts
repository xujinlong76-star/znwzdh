/**
 * 安全响应头（P2-4 第一批）。
 *
 * 真实缺口：`next.config.js` 的安全头只有四项基础头；缺 COOP/CORP，
 * CSP 只有「 enforce 」一档——一上线就可能把需要内联脚本的页面打挂。
 * 因此补两件事：
 *   1. COOP（same-origin-allow-popups，不伤 OAuth 弹窗登录）+ CORP（same-site）；
 *   2. CSP **report-only** 档位：与 enforce 同源的策略但只收集违规，
 *      先跑一周再决定 enforce（方案原话：「必须先 report-only 跑一周」）。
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

/** 按指令名读取完整指令值（含名字），读不到返回空串让断言红。 */
function cspDirective(csp: string, name: string): string {
  return csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) || "";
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

  it("默认下发 enforce（不下发 Report-Only）：2026-12-13 默认档切到拦截", async () => {
    // 行为变更原因（不是「改断言凑绿」）：
    // 旧默认是 report-only——只收不拦，等于没有第二道防线。策略已在 W3 按实测逐条
    // 收敛（script-src 的 unsafe-inline 是 Next 内联脚本的边界，见 next.config.js 注释），
    // 观察期也跑过了，因此把默认档切到 enforce。
    // 回退观察档：NAVHUB_CSP_REPORT_ONLY=1；彻底关闭：NAVHUB_CSP=off
    // （历史写法 NAVHUB_CSP_REPORT_ONLY=0 仍等于关闭，见下一条）。
    delete process.env.NAVHUB_CSP;
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    delete process.env.NAVHUB_CSP_REPORT_URI;
    const headers = await loadHeaders();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp).toBeDefined();
    expect(csp!.value).toContain("default-src 'self'");
    expect(csp!.value).toContain("report-uri /api/csp-report");
    // 只下发一个变体：浏览器对 enforce + report-only 同时存在会各算一份
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });

  it("NAVHUB_CSP=off → 彻底不下发 CSP（个人部署逃生口）", async () => {
    process.env.NAVHUB_CSP = "off";
    delete process.env.NAVHUB_CSP_REPORT_ONLY;
    const headers = await loadHeaders();
    expect(find(headers, "Content-Security-Policy")).toBeUndefined();
    expect(find(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });

  it("历史写法 NAVHUB_CSP_REPORT_ONLY=0 仍等于关闭（不回退成 enforce）", async () => {
    delete process.env.NAVHUB_CSP;
    process.env.NAVHUB_CSP_REPORT_ONLY = "0";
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

  it("R23/R33 收敛：frame-ancestors 在列、connect-src 默认仅同源、media-src 放行 https 直链", async () => {
    process.env.NAVHUB_CSP = "1";
    delete process.env.GA_ID;
    delete process.env.NAVHUB_PUBLIC_URL;
    delete process.env.NAVHUB_HSTS;
    const headers = await loadHeaders();
    const csp = find(headers, "Content-Security-Policy");
    expect(csp).toBeDefined();
    expect(csp!.value).toContain("frame-ancestors 'self'");
    // media-src：原生 <video> 直链是任意第三方 CDN，与 img-src 同口径放行 https
    expect(cspDirective(csp!.value, "media-src")).toBe("media-src 'self' https:");
    // 未配置 GA_ID 时不放行任何 GA 源（脚本与 beacon 都不放）
    expect(cspDirective(csp!.value, "connect-src")).toBe("connect-src 'self'");
    // http 部署不下发 upgrade-insecure-requests：把子资源升到不可达的 https 只会打挂页面
    expect(csp!.value).not.toContain("upgrade-insecure-requests");
    // script-src 的 unsafe-inline 仍在：首屏预涂脚本 + Next 动态内联脚本须走
    // middleware nonce 改造才能去掉（见 next.config.js 注释与 W3 笔记），硬去会打挂首屏
    expect(cspDirective(csp!.value, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
  });

  it("https 部署（NAVHUB_PUBLIC_URL 或 NAVHUB_HSTS）才下发 upgrade-insecure-requests", async () => {
    process.env.NAVHUB_CSP = "1";
    delete process.env.NAVHUB_HSTS;
    process.env.NAVHUB_PUBLIC_URL = "https://nav.example.com";
    const byUrl = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(byUrl).toContain("upgrade-insecure-requests");

    delete process.env.NAVHUB_PUBLIC_URL;
    process.env.NAVHUB_HSTS = "1";
    const byFlag = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(byFlag).toContain("upgrade-insecure-requests");
  });

  it("GA_ID 合法才放行 GA：script-src 与 connect-src 同判据，非法值一律不放", async () => {
    process.env.NAVHUB_CSP = "1";
    process.env.GA_ID = "G-TEST123";
    const withGa = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(cspDirective(withGa, "script-src")).toBe(
      "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
    );
    expect(cspDirective(withGa, "connect-src")).toBe(
      "connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com",
    );

    // 非法值：layout 不会注入 gtag.js，CSP 也不该放行（否则等于白开一条脚本源）
    process.env.GA_ID = "G-<script>";
    const bad = find(await loadHeaders(), "Content-Security-Policy")!.value;
    expect(cspDirective(bad, "script-src")).toBe("script-src 'self' 'unsafe-inline'");
    expect(cspDirective(bad, "connect-src")).toBe("connect-src 'self'");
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

describe("HSTS 只在明确 https 时下发", () => {  it("无 NAVHUB_PUBLIC_URL 时不下发（http 自托管不会被强制升级）", async () => {
    delete process.env.NAVHUB_HSTS;
    delete process.env.NAVHUB_PUBLIC_URL;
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
  delete process.env.NAVHUB_PUBLIC_URL;
  delete process.env.NAVHUB_HSTS;
  delete process.env.NAVHUB_COOP;
  delete process.env.GA_ID;
});
