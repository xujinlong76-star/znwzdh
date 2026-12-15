#!/usr/bin/env node
/**
 * CSP 双档位契约测试（不依赖 Docker / 不启动容器）。
 *
 * 背景（2026-11-07 九维评审 · 问题卡 2-1）：
 * `apps/web/next.config.js` 的 headers() 在 `next build` 时求值并写入
 * routes-manifest，NAVHUB_CSP 是**构建期**变量，运行时改 env 无效。
 * 原验收方案要求 `docker build --build-arg NAVHUB_CSP=1` 后 curl 响应头，
 * 但本机无 Docker（非管理员 + WSL2 被安全策略禁用），无法执行镜像契约测试。
 *
 * 本脚本直接加载同一份 next.config.js，在隔离的 env 档位下调用 headers()，
 * 断言与镜像测试等价的契约：
 *   1. 默认档构建期不下发 CSP（2026-12-07 William 拍板默认 enforce + nonce
 *      路线默认开：CSP 由 proxy 运行时按请求 nonce 下发 enforce 头，构建期
 *      只下发基础安全头；旧断言「默认下发 Report-Only」为 R22 观察期口径，
 *      §6.1 实测证据齐备后按新行为改写）
 *   2. NAVHUB_CSP_NONCE=0 构建期默认 enforce 下发 Content-Security-Policy
 *   3. report-only 档下发 Content-Security-Policy-Report-Only，且与 enforce **逐字同源**
 *   4. 两个开关同时打开时 enforce 优先，不下发双份
 *   5. NAVHUB_CSP_REPORT_URI 在两个档位都追加 report-uri
 *   6. 基础安全头（nosniff / Referrer-Policy / X-Frame-Options / COOP / CORP）在所有档位始终下发
 *   7. docker/docker-compose.yml 暴露 NAVHUB_CSP* 构建参数（保证镜像链路可透传）
 *   8. §6.1 补全指令在列（media-src/frame-src 'self'/worker-src/manifest-src/
 *      img-src blob:/script-src GA 精确域名/report-to + Reporting-Endpoints）
 *   9. NAVHUB_CSP_NONCE 未设或 =1 时构建期不下发 CSP（nonce 默认开，proxy 按请求 nonce 下发）
 *  10. dev 默认观察档（NONCE=0 + NODE_ENV=development → Report-Only，HMR 依赖 eval 不被拦）
 *
 * 用法：node scripts/check-csp-headers.mjs
 * 退出码：0 = 契约通过；1 = 契约破坏（CI 可直接判定）。
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const ROOT = resolve(process.cwd());
const CONFIG_PATH = resolve(ROOT, "apps/web/next.config.js");
const COMPOSE_PATH = resolve(ROOT, "docker/docker-compose.yml");
const DOCKERFILE_PATH = resolve(ROOT, "docker/Dockerfile.web");

const CSP_KEYS = [
  "NAVHUB_CSP",
  "NAVHUB_CSP_REPORT_ONLY",
  "NAVHUB_CSP_REPORT_URI",
  "GA_ID",
  "NAVHUB_CSP_NONCE",
  "NEXT_PUBLIC_POSTHOG_HOST",
  "NAVHUB_HSTS",
  "NAVHUB_PUBLIC_URL",
  "NODE_ENV",
];

const BASE_HEADERS = [
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
  "permissions-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

/** 在隔离 env 下重新 require 配置（清 cache）并取 headers() 的扁平映射 */
async function headersFor(env = {}) {
  const saved = new Map(CSP_KEYS.map((k) => [k, process.env[k]]));
  for (const k of CSP_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  try {
    delete require.cache[require.resolve(CONFIG_PATH)];
    const config = require(CONFIG_PATH);
    assert.equal(typeof config.headers, "function", "next.config.js 未导出 headers()");
    const rules = await config.headers();
    const flat = rules.flatMap((rule) => rule.headers || []);
    return Object.fromEntries(flat.map((h) => [h.key.toLowerCase(), h.value]));
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete require.cache[require.resolve(CONFIG_PATH)];
  }
}

const checks = [];
// 跑一项 CSP 检查：成功记 ok，抛错记失败信息
function check(name, fn) {
  try {
    fn();
    checks.push({ name, ok: true });
  } catch (err) {
    checks.push({ name, ok: false, message: err.message });
  }
}

const defaultMode = await headersFor();
const buildEnforce = await headersFor({ NAVHUB_CSP_NONCE: "0" });
const enforce = await headersFor({ NAVHUB_CSP_NONCE: "0", NAVHUB_CSP: "1" });
const reportOnly = await headersFor({ NAVHUB_CSP_NONCE: "0", NAVHUB_CSP_REPORT_ONLY: "1" });
const both = await headersFor({ NAVHUB_CSP_NONCE: "0", NAVHUB_CSP: "1", NAVHUB_CSP_REPORT_ONLY: "1" });
const withUri = await headersFor({ NAVHUB_CSP_NONCE: "0", NAVHUB_CSP: "1", NAVHUB_CSP_REPORT_URI: "https://example.invalid/csp-report" });
const nonceMode = await headersFor({ NAVHUB_CSP_NONCE: "1" });
const cspOff = await headersFor({ NAVHUB_CSP_NONCE: "0", NAVHUB_CSP: "off" });
const devMode = await headersFor({ NAVHUB_CSP_NONCE: "0", NODE_ENV: "development" });

check("默认档构建期不下发 CSP（nonce 默认开，proxy 运行时 enforce 下发）", () => {
  assert.equal(defaultMode["content-security-policy"], undefined);
  assert.equal(defaultMode["content-security-policy-report-only"], undefined);
  assert.equal(defaultMode["reporting-endpoints"], undefined);
  assert.ok(defaultMode["x-content-type-options"], "默认档基础安全头不得缺失");
});
check("NONCE=0 构建期默认 enforce（2026-12-07 默认切 enforce）", () => {
  assert.match(buildEnforce["content-security-policy"] || "", /default-src 'self'/);
  assert.match(buildEnforce["content-security-policy"] || "", /report-uri \/api\/csp-report/);
  assert.equal(buildEnforce["content-security-policy-report-only"], undefined);
});
check("NAVHUB_CSP=off 彻底不下发 CSP（逃生口）", () => {
  assert.equal(cspOff["content-security-policy"], undefined);
  assert.equal(cspOff["content-security-policy-report-only"], undefined);
});
check("enforce 档下发 Content-Security-Policy", () => {
  assert.match(enforce["content-security-policy"] || "", /default-src 'self'/);
  assert.equal(enforce["content-security-policy-report-only"], undefined);
});
check("report-only 档下发 Report-Only 且与 enforce 逐字同源", () => {
  assert.equal(reportOnly["content-security-policy"], undefined);
  assert.ok(reportOnly["content-security-policy-report-only"], "缺少 Report-Only 头");
  assert.equal(
    reportOnly["content-security-policy-report-only"],
    enforce["content-security-policy"],
    "观察策略与拦截策略不一致（CSP_DIRECTIVES 唯一事实源被破坏）",
  );
});
check("双开关同时打开时 enforce 优先、不下发双份", () => {
  assert.ok(both["content-security-policy"], "enforce 头缺失");
  assert.equal(both["content-security-policy-report-only"], undefined);
});
check("NAVHUB_CSP_REPORT_URI 追加到策略", () => {
  assert.match(withUri["content-security-policy"] || "", /report-uri https:\/\/example\.invalid\/csp-report/);
});
check("基础安全头在所有档位始终下发", () => {
  for (const [label, headers] of [["默认", defaultMode], ["构建期 enforce", buildEnforce], ["report-only", reportOnly]]) {
    for (const key of BASE_HEADERS) {
      assert.ok(headers[key], `${label} 档缺少 ${key}`);
    }
  }
});
check("compose 暴露 NAVHUB_CSP* 构建参数", () => {
  assert.ok(existsSync(COMPOSE_PATH), "docker/docker-compose.yml 不存在");
  const src = readFileSync(COMPOSE_PATH, "utf8");
  for (const key of ["NAVHUB_CSP", "NAVHUB_CSP_REPORT_ONLY", "NAVHUB_CSP_REPORT_URI", "NAVHUB_CSP_NONCE", "GA_ID"]) {
    assert.ok(new RegExp(`^\\s+${key}:`, "m").test(src), `compose build.args 缺少 ${key}`);
  }
});
check("Dockerfile.web 声明并传入 GA_ID 构建参数", () => {
  assert.ok(existsSync(DOCKERFILE_PATH), "docker/Dockerfile.web 不存在");
  const src = readFileSync(DOCKERFILE_PATH, "utf8");
  assert.ok(/^\s*ARG GA_ID=/m.test(src), "Dockerfile.web 缺少 ARG GA_ID");
  assert.ok(/^\s*GA_ID="\$GA_ID"\s*\\$/m.test(src), "Dockerfile.web 未把 GA_ID 传入 pnpm build");
});
check("§6.1 补全指令在列（media/frame/worker/manifest/blob/GA/report-to）", () => {
  const csp = enforce["content-security-policy"] || "";
  const directive = (name) =>
    csp.split(";").map((d) => d.trim()).find((d) => d === name || d.startsWith(name + " ")) || "";
  const tokens = (name) => directive(name).split(/\s+/).filter(Boolean);
  assert.equal(directive("media-src"), "media-src 'self' https: blob:");
  assert.ok(tokens("frame-src").includes("'self'"), "frame-src 缺 'self'");
  assert.equal(directive("worker-src"), "worker-src 'self'");
  assert.equal(directive("manifest-src"), "manifest-src 'self'");
  assert.ok(tokens("img-src").includes("blob:"), "img-src 缺 blob:");
  // 主机来源一律按 token 精确匹配：子串匹配会让 evil 前后缀域名蒙混过关
  //（CodeQL js/incomplete-url-substring-sanitization 亦拦此写法）。
  assert.ok(tokens("script-src").some((t) => t === "https://www.googletagmanager.com"), "script-src 缺 GA 精确域名");
  assert.ok(!tokens("script-src").includes("https:"), "script-src 不许 https: 通配");
  assert.ok(tokens("connect-src").some((t) => t === "https://region1.google-analytics.com"), "connect-src 缺 GA 区域端点");
  assert.ok(tokens("connect-src").some((t) => t === "https://us.i.posthog.com"), "connect-src 缺 PostHog 端点");
  assert.equal(directive("style-src-attr"), "style-src-attr 'unsafe-inline'");
  assert.match(csp, /report-to csp-endpoint/);
  assert.match(enforce["reporting-endpoints"] || "", /csp-endpoint="\/api\/csp-report"/);
});
check("NAVHUB_CSP_NONCE=1 时构建期不下发 CSP（proxy 按请求 nonce 下发）", () => {
  assert.equal(nonceMode["content-security-policy"], undefined);
  assert.equal(nonceMode["content-security-policy-report-only"], undefined);
  assert.equal(nonceMode["reporting-endpoints"], undefined);
  assert.ok(nonceMode["x-content-type-options"], "nonce 档基础安全头不得缺失");
});
check("dev 默认观察档（NONCE=0 + NODE_ENV=development → Report-Only，不打挂 HMR）", () => {
  assert.equal(devMode["content-security-policy"], undefined);
  assert.match(devMode["content-security-policy-report-only"] || "", /default-src 'self'/);
});

console.log("[csp-contract] CSP 双档位契约测试（无需 Docker）");
for (const c of checks) {
  console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : ` — ${c.message}`}`);
}
const failed = checks.filter((c) => !c.ok);
console.log(`[csp-contract] ${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length > 0) process.exit(1);
