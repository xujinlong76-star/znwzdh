/**
 * 配置面登记棘轮（scripts/check-env-surface.mjs）的坏夹具自测。
 *
 * 判红方向（夹具经 --root/--config 注入，不碰真实清单）：
 *   1. 代码新读未登记变量（不在登记面、不在基线）→ 红；
 *   2. 历史未登记变量在基线内 → 绿；变量补进登记面后基线提示可移出（仍绿）；
 *   3. 清单形状非法 / 清单缺失 → exit 2。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-env-surface.mjs");

let dir: string;

function run(root: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, `--root=${root}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** 最小仓库：apps/api/src 扫描面 + .env.example 登记面 + scripts/env-surface.json */
function fixture(name: string, opts: { code: string; envExample: string; knownUnregistered: string[] }) {
  const root = join(dir, name);
  mkdirSync(join(root, "apps/api/src"), { recursive: true });
  mkdirSync(join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "apps/api/src/config.ts"), opts.code, "utf8");
  writeFileSync(join(root, ".env.example"), opts.envExample, "utf8");
  writeFileSync(
    join(root, "scripts/env-surface.json"),
    JSON.stringify({ scan: ["apps/api/src"], registeredIn: [".env.example"], knownUnregistered: opts.knownUnregistered }),
    "utf8",
  );
  return root;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "check-env-surface-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-env-surface 坏夹具自测", () => {
  it("变量已登记 → 绿", () => {
    const root = fixture("registered", {
      code: "const p = process.env.NAVHUB_PORT;",
      envExample: "NAVHUB_PORT=8787",
      knownUnregistered: [],
    });
    expect(run(root).status).toBe(0);
  });

  it("新读未登记变量 → 红（回放「代码读了但没登记」旧错）", () => {
    const root = fixture("brand-new", {
      code: "const s = process.env.NAVHUB_SECRET_NEW_THING;",
      envExample: "NAVHUB_PORT=8787",
      knownUnregistered: [],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("NAVHUB_SECRET_NEW_THING");
  });

  it("历史未登记在基线内 → 绿", () => {
    const root = fixture("known", {
      code: "const s = process.env.NAVHUB_LEGACY_FLAG;",
      envExample: "",
      knownUnregistered: ["NAVHUB_LEGACY_FLAG"],
    });
    expect(run(root).status).toBe(0);
  });

  it("基线变量已补进登记面 → 绿且提示可移出", () => {
    const root = fixture("now-registered", {
      code: "const s = process.env.NAVHUB_LEGACY_FLAG;",
      envExample: "NAVHUB_LEGACY_FLAG=1",
      knownUnregistered: ["NAVHUB_LEGACY_FLAG"],
    });
    const r = run(root);
    expect(r.status).toBe(0);
    expect(r.out).toContain("可从 knownUnregistered 移出");
  });

  it("清单缺失 → exit 2", () => {
    const root = join(dir, "no-config");
    mkdirSync(root, { recursive: true });
    expect(run(root).status).toBe(2);
  });
});
