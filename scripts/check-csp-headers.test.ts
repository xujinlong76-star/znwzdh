/**
 * CSP 双档位契约（scripts/check-csp-headers.mjs）的坏夹具自测。
 *
 * 脚本以 process.cwd() 为仓库根（读 apps/web/next.config.js 与
 * docker/docker-compose.yml），自测在临时目录铺最小契约夹具并以该目录
 * 为 cwd 运行。判红方向逐个证明：
 *   1. enforce 档不下发 CSP → 红；2. report-only 与 enforce 不同源 → 红；
 *   3. 基础安全头缺失 → 红；4. compose 缺 NAVHUB_CSP* 构建参数 → 红；
 *   5. nonce 默认关（旧口径，默认档构建期下发 CSP）→ 红；
 *   6. 完整契约夹具 → 绿。
 *
 * 夹具 configSource 实现与真实 next.config.js 同口径的档位语义（2026-12-07
 * 默认 enforce + nonce 默认开）：nonce 未关时构建期不下发；NONCE=0 时
 * off 全关、CSP=1 enforce、REPORT_ONLY=1 观察档、dev 默认观察档、其余
 * 默认 enforce；指令清单含 §6.1 补全项与 report-to/Reporting-Endpoints。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-csp-headers.mjs");

let dir: string;

function run(cwd: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

const BASE = [
  ["x-content-type-options", "nosniff"],
  ["referrer-policy", "strict-origin-when-cross-origin"],
  ["x-frame-options", "SAMEORIGIN"],
  ["permissions-policy", "camera=()"],
  ["cross-origin-opener-policy", "same-origin"],
  ["cross-origin-resource-policy", "same-origin"],
];

/** 生成满足契约的 next.config.js；mutate 可注入破坏点 */
function configSource(mutate: { enforce?: boolean; diverge?: boolean; dropBase?: string; nonceDefaultOff?: boolean } = {}) {
  const base = BASE.filter(([k]) => k !== mutate.dropBase)
    .map(([k, v]) => `{ key: "${k}", value: "${v}" }`)
    .join(", ");
  return `
const CSP = "default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src-attr 'unsafe-inline'; img-src 'self' blob:; connect-src 'self' https://region1.google-analytics.com https://us.i.posthog.com; media-src 'self' https: blob:; frame-src 'self' https:; worker-src 'self'; manifest-src 'self'";
module.exports = {
  async headers() {
    const headers = [${base}];
    const reportUri = process.env.NAVHUB_CSP_REPORT_URI || "/api/csp-report";
    const value = CSP + "; report-uri " + reportUri + "; report-to csp-endpoint";
    const nonceMode = ${mutate.nonceDefaultOff ? 'process.env.NAVHUB_CSP_NONCE === "1"' : 'process.env.NAVHUB_CSP_NONCE !== "0" || process.env.NAVHUB_CSP_HASH === "1"'};
    const off = process.env.NAVHUB_CSP === "off";
    const reportOnly = process.env.NAVHUB_CSP !== "1" && (process.env.NAVHUB_CSP_REPORT_ONLY === "1" || process.env.NODE_ENV === "development");
    if (!nonceMode && !off && !reportOnly && ${mutate.enforce !== false}) {
      headers.push({ key: "Content-Security-Policy", value });
      headers.push({ key: "Reporting-Endpoints", value: 'csp-endpoint="' + reportUri + '"' });
    } else if (!nonceMode && !off && reportOnly) {
      headers.push({ key: "Content-Security-Policy-Report-Only", value: ${mutate.diverge ? `"default-src 'none'; report-uri " + reportUri + "; report-to csp-endpoint"` : "value"} });
      headers.push({ key: "Reporting-Endpoints", value: 'csp-endpoint="' + reportUri + '"' });
    }
    return [{ source: "/:path*", headers }];
  },
};
`;
}

const COMPOSE_OK = ["services:", "  web:", "    build:", "      args:", "        NAVHUB_CSP: ${NAVHUB_CSP:-}", "        NAVHUB_CSP_REPORT_ONLY: ${NAVHUB_CSP_REPORT_ONLY:-}", "        NAVHUB_CSP_REPORT_URI: ${NAVHUB_CSP_REPORT_URI:-}", "        NAVHUB_CSP_NONCE: ${NAVHUB_CSP_NONCE:-}", "        NAVHUB_CSP_HASH: ${NAVHUB_CSP_HASH:-}", ""].join("\n");

function fixture(name: string, opts: { config: string; compose: string }) {
  const root = join(dir, name);
  mkdirSync(join(root, "apps/web"), { recursive: true });
  mkdirSync(join(root, "docker"), { recursive: true });
  writeFileSync(join(root, "apps/web/next.config.js"), opts.config, "utf8");
  writeFileSync(join(root, "docker/docker-compose.yml"), opts.compose, "utf8");
  return root;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "check-csp-headers-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-csp-headers 坏夹具自测", () => {
  it("完整契约 → 绿", () => {
    const root = fixture("ok", { config: configSource(), compose: COMPOSE_OK });
    const r = run(root);
    expect(r.out).toContain("13/13 通过"); // 2026-12-25 hash 档新增构建期不下发检查
    expect(r.status).toBe(0);
  });

  it("nonce 默认关（旧口径，默认档构建期下发 CSP）→ 红", () => {
    const root = fixture("nonce-default-off", { config: configSource({ nonceDefaultOff: true }), compose: COMPOSE_OK });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("默认档构建期不下发");
  });

  it("enforce 档不下发 CSP → 红", () => {
    const root = fixture("no-enforce", { config: configSource({ enforce: false }), compose: COMPOSE_OK });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("enforce 档下发");
  });

  it("report-only 与 enforce 不同源 → 红", () => {
    const root = fixture("diverge", { config: configSource({ diverge: true }), compose: COMPOSE_OK });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("逐字同源");
  });

  it("基础安全头缺失 → 红", () => {
    const root = fixture("drop-base", { config: configSource({ dropBase: "x-frame-options" }), compose: COMPOSE_OK });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("基础安全头");
  });

  it("compose 缺构建参数 → 红", () => {
    const root = fixture("compose-missing", { config: configSource(), compose: "services:\n  web:\n    build: .\n" });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("compose");
  });
});
