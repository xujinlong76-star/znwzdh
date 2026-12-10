/**
 * CSP 双档位契约（scripts/check-csp-headers.mjs）的坏夹具自测。
 *
 * 脚本以 process.cwd() 为仓库根（读 apps/web/next.config.js 与
 * docker/docker-compose.yml、docker/Dockerfile.web），自测在临时目录铺最小
 * 契约夹具并以该目录为 cwd 运行。判红方向逐个证明：
 *   1. enforce 档不下发 CSP → 红；2. report-only 与 enforce 不同源 → 红；
 *   3. 基础安全头缺失 → 红；4. media-src 缺失 → 红；
 *   5. compose 缺 NAVHUB_CSP* / GA_ID 构建参数 → 红；
 *   6. Dockerfile.web 缺 GA_ID → 红；7. 完整契约夹具 → 绿。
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

const CSP_HEADERS = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "media-src 'self' https:",
  "connect-src 'self'",
  "object-src 'none'",
];

/** 生成满足本脚本契约的 next.config.js；mutate 可注入破坏点 */
function configSource(mutate: {
  enforce?: boolean;
  diverge?: boolean;
  dropBase?: string;
  dropMedia?: boolean;
  alwaysUpgrade?: boolean;
  ignoreGa?: boolean;
} = {}) {
  const base = BASE.filter(([k]) => k !== mutate.dropBase)
    .map(([k, v]) => `{ key: "${k}", value: "${v}" }`)
    .join(", ");
  const dirs = CSP_HEADERS.filter((d) => !(mutate.dropMedia && d.startsWith("media-src ")));
  return `
const BASE_DIRS = ${JSON.stringify(dirs)};
const uri = process.env.NAVHUB_CSP_REPORT_URI || "/api/csp-report";
const ga = ${mutate.ignoreGa ? "false" : "/^G-[A-Z0-9]+$/.test(process.env.GA_ID || '')"};
const https = ${mutate.alwaysUpgrade ? "true" : `process.env.NAVHUB_HSTS === "1" || (process.env.NAVHUB_PUBLIC_URL || "").startsWith("https://")`};
const dirs = BASE_DIRS.map((d) => {
  if (!ga) return d;
  if (d.startsWith("script-src ")) return d + " https://www.googletagmanager.com";
  if (d.startsWith("connect-src ")) return d + " https://www.googletagmanager.com https://www.google-analytics.com";
  return d;
});
if (https) dirs.push("upgrade-insecure-requests");
const CSP = dirs.join("; ");
module.exports = {
  async headers() {
    const headers = [${base}];
    const csp = CSP + "; report-uri " + uri;
    if (process.env.NAVHUB_CSP === "1" && ${mutate.enforce !== false}) {
      headers.push({ key: "Content-Security-Policy", value: csp });
    } else if (process.env.NAVHUB_CSP !== "off" && process.env.NAVHUB_CSP_REPORT_ONLY !== "0") {
      headers.push({ key: "Content-Security-Policy-Report-Only", value: (${mutate.diverge ? `"default-src 'none'"` : "csp"}) });
    }
    return [{ source: "/:path*", headers }];
  },
};
`;
}

const COMPOSE_OK = [
  "services:",
  "  web:",
  "    build:",
  "      args:",
  "        NAVHUB_CSP: ${NAVHUB_CSP:-}",
  "        NAVHUB_CSP_REPORT_ONLY: ${NAVHUB_CSP_REPORT_ONLY:-}",
  "        NAVHUB_CSP_REPORT_URI: ${NAVHUB_CSP_REPORT_URI:-}",
  "        GA_ID: ${GA_ID:-}",
  "",
].join("\n");

const DOCKERFILE_OK = [
  "ARG NAVHUB_CSP=",
  "ARG NAVHUB_CSP_REPORT_ONLY=",
  "ARG NAVHUB_CSP_REPORT_URI=",
  "ARG GA_ID=",
  "",
  "RUN NAVHUB_CSP=\"$NAVHUB_CSP\" \\",
  "    NAVHUB_CSP_REPORT_ONLY=\"$NAVHUB_CSP_REPORT_ONLY\" \\",
  "    NAVHUB_CSP_REPORT_URI=\"$NAVHUB_CSP_REPORT_URI\" \\",
  "    GA_ID=\"$GA_ID\" \\",
  "    pnpm build",
  "",
].join("\n");

function fixture(name: string, opts: { config: string; compose: string; dockerfile: string }) {
  const root = join(dir, name);
  mkdirSync(join(root, "apps/web"), { recursive: true });
  mkdirSync(join(root, "docker"), { recursive: true });
  writeFileSync(join(root, "apps/web/next.config.js"), opts.config, "utf8");
  writeFileSync(join(root, "docker/docker-compose.yml"), opts.compose, "utf8");
  writeFileSync(join(root, "docker/Dockerfile.web"), opts.dockerfile, "utf8");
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
    const root = fixture("ok", { config: configSource(), compose: COMPOSE_OK, dockerfile: DOCKERFILE_OK });
    const r = run(root);
    expect(r.out).toContain("16/16 通过");
    expect(r.status).toBe(0);
  });

  it("enforce 档不下发 CSP → 红", () => {
    const root = fixture("no-enforce", {
      config: configSource({ enforce: false }),
      compose: COMPOSE_OK,
      dockerfile: DOCKERFILE_OK,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("enforce 档下发");
  });

  it("report-only 与 enforce 不同源 → 红", () => {
    const root = fixture("diverge", {
      config: configSource({ diverge: true }),
      compose: COMPOSE_OK,
      dockerfile: DOCKERFILE_OK,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("逐字同源");
  });

  it("基础安全头缺失 → 红", () => {
    const root = fixture("drop-base", {
      config: configSource({ dropBase: "x-frame-options" }),
      compose: COMPOSE_OK,
      dockerfile: DOCKERFILE_OK,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("基础安全头");
  });

  it("media-src 缺失 → 红", () => {
    const root = fixture("drop-media", {
      config: configSource({ dropMedia: true }),
      compose: COMPOSE_OK,
      dockerfile: DOCKERFILE_OK,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("media-src");
  });

  it("compose 缺构建参数 → 红", () => {
    const root = fixture("compose-missing", {
      config: configSource(),
      compose: "services:\n  web:\n    build:\n      args:\n        NAVHUB_CSP: ${NAVHUB_CSP:-}\n",
      dockerfile: DOCKERFILE_OK,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("compose");
  });

  it("Dockerfile.web 缺 GA_ID → 红", () => {
    const root = fixture("dockerfile-missing", {
      config: configSource(),
      compose: COMPOSE_OK,
      dockerfile: ["ARG NAVHUB_CSP=", "ARG NAVHUB_CSP_REPORT_ONLY=", "ARG NAVHUB_CSP_REPORT_URI=", "", "RUN pnpm build", ""].join("\n"),
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("GA_ID");
  });
});
