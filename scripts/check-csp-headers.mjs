#!/usr/bin/env node
/**
 * CSP 两档位契约测试（不依赖 Docker / 不启动容器）。
 *
 * 背景（2026-11-07 九维评审 · 问题卡 2-1）：
 * `apps/web/next.config.js` 的 headers() 在 `next build` 时求值并写入
 * routes-manifest，NAVHUB_CSP 是**构建期**变量，运行时改 env 无效。
 * 原验收方案要求 `docker build --build-arg NAVHUB_CSP=1` 后 curl 响应头，
 * 但本机无 Docker（非管理员 + WSL2 被安全策略禁用），无法执行镜像契约测试。
 *
 * 本脚本直接加载同一份 next.config.js，在隔离的 env 档位下调用 headers()，
 * 断言与镜像测试等价的契约（2026-12-05 R22 起默认档改为 Report-Only）：
 *   1. 默认档只下发 Report-Only，不下发 enforce；NAVHUB_CSP=off（或
 *      NAVHUB_CSP_REPORT_ONLY=0）时彻底不下发任何 CSP
 *   2. enforce 档下发 Content-Security-Policy
 *   3. report-only 档下发 Content-Security-Policy-Report-Only，且与 enforce **逐字同源**
 *      （含 GA/https 条件项，防止条件分支造成策略漂移）
 *   4. 两个开关同时打开时 enforce 优先，不下发双份
 *   5. NAVHUB_CSP_REPORT_URI 在两个档位都追加 report-uri
 *   6. 基础安全头（nosniff / Referrer-Policy / X-Frame-Options / COOP / CORP）在所有档位始终下发
 *   7. media-src 放行同源 + https（<video> 直链为任意第三方 CDN）
 *   8. GA 源只在 GA_ID 通过 /^G-[A-Z0-9]+$/ 时放行（与 layout.tsx 注入判据一致）
 *   9. upgrade-insecure-requests 只在明确 https（NAVHUB_HSTS=1 或 NAVHUB_PUBLIC_URL=https://）时下发
 *  10. docker/docker-compose.yml 与 docker/Dockerfile.web 透传 CSP* 与 GA_ID 构建参数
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
  "NAVHUB_HSTS",
  "NAVHUB_PUBLIC_URL",
  "GA_ID",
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

/** 按指令名取完整指令值（含名字）；读不到返回空串，让断言直接红。 */
function directive(policy, name) {
  return (policy || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `)) || "";
}

const checks = [];
// 跑一项 CSP 检查：成功记 ok，抛错记失败信息；async 检查由 awaitCheck 收口
async function awaitCheck(name, fn) {
  try {
    await fn();
    checks.push({ name, ok: true });
  } catch (err) {
    checks.push({ name, ok: false, message: err.message });
  }
}

const off = await headersFor();
const killed = await headersFor({ NAVHUB_CSP: "off" });
const reportOnlyOff = await headersFor({ NAVHUB_CSP_REPORT_ONLY: "0" });
const enforce = await headersFor({ NAVHUB_CSP: "1" });
const reportOnly = await headersFor({ NAVHUB_CSP_REPORT_ONLY: "1" });
const both = await headersFor({ NAVHUB_CSP: "1", NAVHUB_CSP_REPORT_ONLY: "1" });
const withUri = await headersFor({ NAVHUB_CSP: "1", NAVHUB_CSP_REPORT_URI: "https://example.invalid/csp-report" });
const withGa = await headersFor({ NAVHUB_CSP: "1", GA_ID: "G-TEST123" });
const badGa = await headersFor({ NAVHUB_CSP: "1", GA_ID: "G-<script>" });
const httpsEnforce = await headersFor({ NAVHUB_CSP: "1", NAVHUB_PUBLIC_URL: "https://nav.example.com" });
const hstsEnforce = await headersFor({ NAVHUB_CSP: "1", NAVHUB_HSTS: "1" });
const condEnforce = await headersFor({
  NAVHUB_CSP: "1",
  GA_ID: "G-TEST123",
  NAVHUB_PUBLIC_URL: "https://nav.example.com",
});
const condReportOnly = await headersFor({
  NAVHUB_CSP_REPORT_ONLY: "1",
  GA_ID: "G-TEST123",
  NAVHUB_PUBLIC_URL: "https://nav.example.com",
});

await awaitCheck("默认档只下发 Report-Only（R22 默认值，不拦截）", () => {
  assert.equal(off["content-security-policy"], undefined, "默认档不应下发 enforce 头");
  const ro = off["content-security-policy-report-only"];
  assert.ok(ro, "默认档缺少 Report-Only 头");
  assert.match(ro, /default-src 'self'/);
  assert.match(ro, /report-uri \/api\/csp-report/);
});
await awaitCheck("NAVHUB_CSP=off 彻底不下发 CSP（个人部署逃生口）", () => {
  assert.equal(killed["content-security-policy"], undefined);
  assert.equal(killed["content-security-policy-report-only"], undefined);
});
await awaitCheck("NAVHUB_CSP_REPORT_ONLY=0 同样关掉默认观察档", () => {
  assert.equal(reportOnlyOff["content-security-policy"], undefined);
  assert.equal(reportOnlyOff["content-security-policy-report-only"], undefined);
});
await awaitCheck("enforce 档下发 Content-Security-Policy", () => {
  assert.match(enforce["content-security-policy"] || "", /default-src 'self'/);
  assert.equal(enforce["content-security-policy-report-only"], undefined);
});
await awaitCheck("report-only 档下发 Report-Only 且与 enforce 逐字同源", () => {
  assert.equal(reportOnly["content-security-policy"], undefined);
  assert.ok(reportOnly["content-security-policy-report-only"], "缺少 Report-Only 头");
  assert.equal(
    reportOnly["content-security-policy-report-only"],
    enforce["content-security-policy"],
    "观察策略与拦截策略不一致（CSP_DIRECTIVES 唯一事实源被破坏）",
  );
});
await awaitCheck("GA/https 条件项下两档仍逐字同源", () => {
  assert.equal(
    condReportOnly["content-security-policy-report-only"],
    condEnforce["content-security-policy"],
    "条件项让观察策略与拦截策略分叉",
  );
});
await awaitCheck("双开关同时打开时 enforce 优先、不下发双份", () => {
  assert.ok(both["content-security-policy"], "enforce 头缺失");
  assert.equal(both["content-security-policy-report-only"], undefined);
});
await awaitCheck("NAVHUB_CSP_REPORT_URI 追加到策略", () => {
  assert.match(withUri["content-security-policy"] || "", /report-uri https:\/\/example\.invalid\/csp-report/);
});
await awaitCheck("基础安全头在所有档位始终下发", () => {
  for (const [label, headers] of [["默认", off], ["enforce", enforce], ["report-only", reportOnly]]) {
    for (const key of BASE_HEADERS) {
      assert.ok(headers[key], `${label} 档缺少 ${key}`);
    }
  }
});
await awaitCheck("media-src 放行同源 + https 直链（两档一致）", () => {
  for (const [label, policy] of [
    ["enforce", enforce["content-security-policy"]],
    ["report-only", reportOnly["content-security-policy-report-only"]],
  ]) {
    assert.equal(directive(policy, "media-src"), "media-src 'self' https:", `${label} 档 media-src 不符`);
  }
});
await awaitCheck("未配置 GA_ID 时不放行任何 GA 源", () => {
  assert.equal(directive(enforce["content-security-policy"], "script-src"), "script-src 'self' 'unsafe-inline'");
  assert.equal(directive(enforce["content-security-policy"], "connect-src"), "connect-src 'self'");
});
await awaitCheck("GA_ID 合法时放行 GA 脚本与收集端点", () => {
  const csp = withGa["content-security-policy"] || "";
  assert.equal(
    directive(csp, "script-src"),
    "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
  );
  assert.equal(
    directive(csp, "connect-src"),
    "connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com",
  );
});
await awaitCheck("GA_ID 非法时不放行 GA（与 layout 注入判据一致）", () => {
  const csp = badGa["content-security-policy"] || "";
  assert.equal(directive(csp, "script-src"), "script-src 'self' 'unsafe-inline'");
  assert.equal(directive(csp, "connect-src"), "connect-src 'self'");
});
await awaitCheck("upgrade-insecure-requests 只在明确 https 时下发", () => {
  const httpDirs = (enforce["content-security-policy"] || "").split(";").map((d) => d.trim());
  assert.ok(!httpDirs.includes("upgrade-insecure-requests"), "http 部署不应下发 upgrade-insecure-requests");
  for (const [label, headers] of [["NAVHUB_PUBLIC_URL", httpsEnforce], ["NAVHUB_HSTS", hstsEnforce]]) {
    const dirs = (headers["content-security-policy"] || "").split(";").map((d) => d.trim());
    assert.ok(dirs.includes("upgrade-insecure-requests"), `${label}=https 时缺少 upgrade-insecure-requests`);
    assert.deepEqual(
      dirs.filter((d) => d !== "upgrade-insecure-requests"),
      httpDirs,
      `${label} 只应追加 upgrade-insecure-requests，其余指令不得变化`,
    );
  }
});
await awaitCheck("compose 暴露 NAVHUB_CSP* 与 GA_ID 构建参数", () => {
  assert.ok(existsSync(COMPOSE_PATH), "docker/docker-compose.yml 不存在");
  const src = readFileSync(COMPOSE_PATH, "utf8");
  for (const key of ["NAVHUB_CSP", "NAVHUB_CSP_REPORT_ONLY", "NAVHUB_CSP_REPORT_URI", "GA_ID"]) {
    assert.ok(new RegExp(`^\\s+${key}:`, "m").test(src), `compose build.args 缺少 ${key}`);
  }
});
await awaitCheck("Dockerfile.web 声明并传入 GA_ID 构建参数", () => {
  assert.ok(existsSync(DOCKERFILE_PATH), "docker/Dockerfile.web 不存在");
  const src = readFileSync(DOCKERFILE_PATH, "utf8");
  assert.ok(/^\s*ARG GA_ID=/m.test(src), "Dockerfile.web 缺少 ARG GA_ID");
  assert.ok(/^\s*GA_ID="\$GA_ID"\s*\\$/m.test(src), "Dockerfile.web 未把 GA_ID 传入 pnpm build");
});

console.log("[csp-contract] CSP 双档位契约测试（无需 Docker）");
for (const c of checks) {
  console.log(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : ` — ${c.message}`}`);
}
const failed = checks.filter((c) => !c.ok);
console.log(`[csp-contract] ${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length > 0) process.exit(1);
