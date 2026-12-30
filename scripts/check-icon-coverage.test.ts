/**
 * 图标覆盖门禁（scripts/check-icon-coverage.mjs）的坏夹具自测。
 *
 * 这道门禁要防的是「新站入库没图标、字母兜底悄悄回升」。若判定逻辑有 bug
 * 静默放行，等于没有门禁——所以每个判红方向都要用派生坏夹具证明它会红：
 *   1. 新增无图标站（回放「新增无图标站」旧错）→ 红；
 *   2. 本地图标引用悬空（文件不存在）→ 红（坏引用不进队列豁免）；
 *   3. 无图标站已登记进队列但总数超 maxMissing → 红（棘轮只降不升）；
 *   4. 队列陈旧登记（站已有图标却还挂在队列）→ 红；
 *   5. 队列条目缺理由 → 红；
 *   6. 真实仓库数据 → 绿（这条同时是 CI 里的常驻执法：有人往种子数据加
 *      无图标站，test 作业即红，不依赖 ci.yml 专用作业是否已接线）。
 *   7. 同内容图标棘轮（2026-12-19 深测 N1：202 个文件同为 octocat 占位图
 *      过了「文件存在」检查）：未登记同内容组 → 红；已登记组再添副本 → 红；
 *      登记与实况一致 → 绿；登记陈旧（已换真图标未收紧基线）→ 红。
 *   8. navigation-default 第三源 + 分源棘轮（2026-12-24 增量）：default
 *      无图标未登记 → 红；已登记但超 maxMissingDefault → 红（不许借主源
 *      额度）；主源远程引用超 maxRemote → 红。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-icon-coverage.mjs");

let dir: string;

function run(root?: string) {
  const args = [SCRIPT];
  if (root) args.push("--root", root);
  try {
    const out = execFileSync(process.execPath, args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

type Site = { id: string; title: string; href: string; icon?: string };

/** 在夹具根下铺最小仓库结构：navigation + navigation-default + seed-data + 基线 + public 图标目录 */
function fixture(name: string, opts: { navSites: Site[]; defaultSites?: Site[]; seedSites?: { url: string; title: string; icon?: string }[]; baseline: object; publicFiles?: (string | [string, string])[] }) {
  const root = join(dir, name);
  const navDir = join(root, "apps/web-overlay/src/navsphere/content");
  const apiDir = join(root, "apps/api/src");
  const scriptsDir = join(root, "scripts");
  const publicDir = join(root, "apps/web-overlay/public");
  for (const d of [navDir, apiDir, scriptsDir, publicDir]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(navDir, "navigation.json"),
    JSON.stringify({ navigationItems: [{ id: "cat", title: "类", items: opts.navSites.map((s) => ({ enabled: true, ...s })) }] }),
    "utf8",
  );
  writeFileSync(
    join(navDir, "navigation-default.json"),
    JSON.stringify({ navigationItems: [{ id: "cat", title: "类", items: (opts.defaultSites ?? []).map((s) => ({ enabled: true, ...s })) }] }),
    "utf8",
  );
  writeFileSync(join(apiDir, "seed-data.json"), JSON.stringify({ categories: [], sites: opts.seedSites ?? [], collections: [] }), "utf8");
  // 旧夹具不写 maxMissingDefault/maxRemote：夹具层给宽松缺省（default 空源 0、
  // 远程 100），新棘轮的判红由下方显式传值的用例覆盖；脚本本身缺字段按 0 fail-closed。
  writeFileSync(join(scriptsDir, "icon-coverage-baseline.json"), JSON.stringify({ maxMissingDefault: 0, maxRemote: 100, ...opts.baseline }), "utf8");
  for (const f of opts.publicFiles ?? []) {
    const [name, content] = Array.isArray(f) ? f : [f, "x"];
    mkdirSync(dirname(join(publicDir, name)), { recursive: true });
    writeFileSync(join(publicDir, name), content, "utf8");
  }
  return root;
}

const GOOD: Site = { id: "nav-good", title: "好站", href: "https://good.example", icon: "https://good.example/favicon.ico" };
const LOCAL: Site = { id: "nav-local", title: "本地站", href: "https://local.example", icon: "/brand-icons/local.png" };
const NOICON: Site = { id: "nav-noicon", title: "无图标站", href: "https://noicon.example" };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "icon-coverage-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-icon-coverage 坏夹具自测", () => {
  it("真实仓库数据全绿（常驻执法）", () => {
    const r = run();
    expect(r.out).toContain("坏引用 0");
    expect(r.status).toBe(0);
  });

  it("全站有图标（含本地引用存在）→ 绿", () => {
    const root = fixture("good", { navSites: [GOOD, LOCAL], baseline: { maxMissing: 0, pendingQueue: [] }, publicFiles: ["brand-icons/local.png"] });
    expect(run(root).status).toBe(0);
  });

  it("新增无图标站未登记 → 红（回放旧错）", () => {
    const root = fixture("new-noicon", { navSites: [GOOD, NOICON], baseline: { maxMissing: 0, pendingQueue: [] } });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未登记的无图标站");
  });

  it("本地图标引用悬空 → 红（坏引用不豁免）", () => {
    const root = fixture("broken-local", { navSites: [LOCAL], baseline: { maxMissing: 0, pendingQueue: [] } });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("坏引用");
  });

  it("已登记但总数超 maxMissing → 红（棘轮只降不升）", () => {
    const root = fixture("over-max", {
      navSites: [GOOD, NOICON],
      baseline: {
        maxMissing: 0,
        pendingQueue: [{ source: "navigation", id: "nav-noicon", title: "无图标站", url: "https://noicon.example", reason: "站点被墙待重试" }],
      },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("字母兜底回升");
  });

  it("队列陈旧登记（站已有图标）→ 红", () => {
    const root = fixture("stale", {
      navSites: [GOOD],
      baseline: {
        maxMissing: 1,
        pendingQueue: [{ source: "navigation", id: "nav-good", title: "好站", url: "https://good.example", reason: "旧登记" }],
      },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("队列陈旧登记");
  });

  it("队列条目缺理由 → 红", () => {
    const root = fixture("no-reason", {
      navSites: [NOICON],
      baseline: {
        maxMissing: 1,
        pendingQueue: [{ source: "navigation", id: "nav-noicon", title: "无图标站", url: "https://noicon.example", reason: "" }],
      },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("缺理由");
  });

  it("navigation-default 无图标站未登记 → 红（第三源，2026-12-24）", () => {
    const root = fixture("default-noicon", {
      navSites: [GOOD],
      defaultSites: [NOICON],
      baseline: { maxMissing: 0, maxMissingDefault: 0, pendingQueue: [] },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未登记的无图标站");
    expect(r.out).toContain("navigation-default");
  });

  it("default 已登记但超 maxMissingDefault → 红（分源棘轮不借主源额度）", () => {
    const root = fixture("default-over-max", {
      navSites: [GOOD],
      defaultSites: [NOICON],
      baseline: {
        maxMissing: 10,
        maxMissingDefault: 0,
        pendingQueue: [{ source: "navigation-default", id: "nav-noicon", title: "无图标站", url: "https://noicon.example", reason: "默认模板待同步回填" }],
      },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("字母兜底回升（navigation-default）");
  });

  it("主源远程引用超 maxRemote → 红（远程猜测式 favicon 不许回升）", () => {
    const root = fixture("remote-over-max", {
      navSites: [GOOD, { id: "nav-remote2", title: "远程站2", href: "https://remote2.example", icon: "https://remote2.example/favicon.ico" }],
      baseline: { maxMissing: 0, maxRemote: 1, pendingQueue: [] },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("远程图标引用回升");
  });

  it("seed-data 无图标站同样拦截", () => {
    const root = fixture("seed-noicon", {
      navSites: [GOOD],
      seedSites: [{ url: "https://seed.example", title: "种子站" }],
      baseline: { maxMissing: 0, pendingQueue: [] },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未登记的无图标站");
  });

  const PLACEHOLDER = "octocat-placeholder-bytes";
  const placeholderSha = createHash("sha256").update(PLACEHOLDER).digest("hex");

  it("未登记的同内容图标组 → 红（回放 202 个 octocat 占位图旧错）", () => {
    const root = fixture("dup-unregistered", {
      navSites: [GOOD],
      baseline: { maxMissing: 0, pendingQueue: [] },
      publicFiles: [
        ["brand-icons/a.png", PLACEHOLDER],
        ["brand-icons/b.png", PLACEHOLDER],
      ],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未登记的同内容图标组");
  });

  it("已登记组再添同内容副本 → 红（新增占位图不许借存量额度）", () => {
    const root = fixture("dup-new-copy", {
      navSites: [GOOD],
      baseline: {
        maxMissing: 0,
        pendingQueue: [],
        duplicateIcons: { maxDuplicateFiles: 2, groups: [{ sha256: placeholderSha, files: ["a.png", "b.png"] }] },
      },
      publicFiles: [
        ["brand-icons/a.png", PLACEHOLDER],
        ["brand-icons/b.png", PLACEHOLDER],
        ["brand-icons/c.png", PLACEHOLDER],
      ],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未登记的新增同内容图标");
    expect(r.out).toContain("同内容图标回升");
  });

  it("同内容登记与实况一致 → 绿", () => {
    const root = fixture("dup-registered", {
      navSites: [GOOD],
      baseline: {
        maxMissing: 0,
        pendingQueue: [],
        duplicateIcons: { maxDuplicateFiles: 2, groups: [{ sha256: placeholderSha, files: ["a.png", "b.png"] }] },
      },
      publicFiles: [
        ["brand-icons/a.png", PLACEHOLDER],
        ["brand-icons/b.png", PLACEHOLDER],
        ["brand-icons/unique.png", "unique-bytes"],
      ],
    });
    expect(run(root).status).toBe(0);
  });

  it("同内容登记陈旧（已换真图标未收紧基线）→ 红", () => {
    const root = fixture("dup-stale", {
      navSites: [GOOD],
      baseline: {
        maxMissing: 0,
        pendingQueue: [],
        duplicateIcons: { maxDuplicateFiles: 2, groups: [{ sha256: placeholderSha, files: ["a.png", "b.png"] }] },
      },
      publicFiles: [
        ["brand-icons/a.png", "real-icon-a"],
        ["brand-icons/b.png", PLACEHOLDER],
      ],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("同内容登记陈旧");
  });
});

function runUpdate(root: string): { status: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, "--root", root, "--update"], { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("基线确定性（C 项：去运行时间戳）", () => {
  it("--update 两次逐字节一致，且 updatedAt 不写运行日期", async () => {
    const root = fixture("determinism", { navSites: [GOOD], baseline: { maxMissing: 0, pendingQueue: [] } });
    expect(runUpdate(root).status).toBe(0);
    const first = readFileSync(join(root, "scripts", "icon-coverage-baseline.json"), "utf8");
    await new Promise((r) => setTimeout(r, 1100));
    expect(runUpdate(root).status).toBe(0);
    const second = readFileSync(join(root, "scripts", "icon-coverage-baseline.json"), "utf8");
    expect(second).toBe(first);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("基线读写竞态修复（CodeQL #358 js/file-system-race）", () => {
  it("--update 时基线不存在 → 按首次生成写入（ENOENT 不判红）", () => {
    const root = fixture("update-no-baseline", { navSites: [GOOD, NOICON], baseline: { maxMissing: 0, pendingQueue: [] } });
    rmSync(join(root, "scripts", "icon-coverage-baseline.json"));
    const r = runUpdate(root);
    expect(r.status).toBe(0);
    const written = JSON.parse(readFileSync(join(root, "scripts", "icon-coverage-baseline.json"), "utf8")) as {
      maxMissing: number;
      pendingQueue: { id: string; reason: string }[];
    };
    expect(written.maxMissing).toBe(1);
    expect(written.pendingQueue.map((q) => q.id)).toEqual(["nav-noicon"]);
    expect(written.pendingQueue[0].reason).toContain("待取图标");
  });

  it("--update 时基线损坏 → exit 2 且不覆盖原文件", () => {
    const root = fixture("update-corrupt-baseline", { navSites: [GOOD], baseline: { maxMissing: 0, pendingQueue: [] } });
    const baselinePath = join(root, "scripts", "icon-coverage-baseline.json");
    writeFileSync(baselinePath, "{损坏的基线", "utf8");
    const r = runUpdate(root);
    expect(r.status).toBe(2);
    expect(r.out).toContain("不覆盖原基线");
    expect(readFileSync(baselinePath, "utf8")).toBe("{损坏的基线");
  });

  it("校验模式基线不存在 → exit 2（不做文件不在就跳过的推断）", () => {
    const root = fixture("check-no-baseline", { navSites: [GOOD], baseline: { maxMissing: 0, pendingQueue: [] } });
    rmSync(join(root, "scripts", "icon-coverage-baseline.json"));
    const r = run(root);
    expect(r.status).toBe(2);
    expect(r.out).toContain("找不到图标覆盖基线");
  });
});
