/**
 * CSP 双档位契约（scripts/check-csp-headers.mjs）的坏夹具自测。
 *
 * 脚本以 process.cwd() 为仓库根（读 apps/web/next.config.js 与
 * docker/docker-compose.yml），自测在临时目录铺最小契约夹具并以该目录
 * 为 cwd 运行。判红方向逐个证明：
 *   1. enforce 档不下发 CSP → 红；2. report-only 与 enforce 不同源 → 红；
 *   3. 基础安全头缺失 → 红；4. compose 缺 NAVHUB_CSP* 构建参数 → 红；
 *   5. 完整契约夹具 → 绿。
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
function configSource(mutate: { enforce?: boolean; diverge?: boolean; dropBase?: string } = {}) {
  const base = BASE.filter(([k]) => k !== mutate.dropBase)
    .map(([k, v]) => `{ key: "${k}", value: "${v}" }`)
    .join(", ");
  return `
const CSP = "default-src 'self'; script-src 'self'";
module.exports = {
  async headers() {
    const headers = [${base}];
    const uri = process.env.NAVHUB_CSP_REPORT_URI ? "; report-uri " + process.env.NAVHUB_CSP_REPORT_URI : "";
    if (process.env.NAVHUB_CSP === "1" && ${mutate.enforce !== false}) {
      headers.push({ key: "Content-Security-Policy", value: CSP + uri });
    } else if (process.env.NAVHUB_CSP_REPORT_ONLY === "1") {
      headers.push({ key: "Content-Security-Policy-Report-Only", value: (${mutate.diverge ? `"default-src 'none'"` : "CSP"}) + uri });
    }
    return [{ source: "/:path*", headers }];
  },
};
`;
}

const COMPOSE_OK = ["services:", "  web:", "    build:", "      args:", "        NAVHUB_CSP: ${NAVHUB_CSP:-}", "        NAVHUB_CSP_REPORT_ONLY: ${NAVHUB_CSP_REPORT_ONLY:-}", "        NAVHUB_CSP_REPORT_URI: ${NAVHUB_CSP_REPORT_URI:-}", ""].join("\n");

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
    expect(r.out).toContain("7/7 通过");
    expect(r.status).toBe(0);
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
