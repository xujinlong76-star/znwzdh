/**
 * 渲染口径图标守卫（scripts/check-icon-render-caliber.mjs）的坏夹具自测。
 *
 * 这道守卫要终结的是旧守卫（check-icon-coverage.mjs）的虚报：远程 raw
 * favicon 只要 URL 可解析就记「有图标」，但渲染层（site-favicon.tsx
 * isRemoteRawFavicon / isThirdPartyIcon）会拦截这类引用、改走
 * LOCAL_LOGO_MAP / 代理抓取，抓不到就是字母。旧口径下主源报「有图标
 * 1639」，真保证有图的本地引用只有 1140，499 站是代理依赖。
 *
 * 每条坏夹具在旧口径下是绿、在新口径下必须红（R7 先红后绿，证明守卫
 * 抓的是真实旧错，不是自造规则）：
 *   1. 虚报回放：仅 1 站 raw favicon（即旧守卫自测的 GOOD 样本
 *      https://good.example/favicon.ico）+ 基线 maxProxyDependentMain=0
 *      → 新守卫红且报 proxy-dependent；同夹具旧守卫 exit 0（虚报实证）。
 *   2. 第三方图标服务（icon.horse / Google s2）→ proxy-dependent 判红。
 *   3. 本地引用 magic 不符（文本写 .png）/ 零字节 → broken 红。
 *   4. 本地引用 /../ 越界指向 public 外存在文件 → broken 红。
 *   5. 远程直连 CDN icon + maxRemoteDirect=0 → 红。
 *   6. proxy-dependent 超基线 → 红（棘轮只降不升）；基线缺字段 → 红
 *      （fail-closed 按 0）；default 源 proxy 超其基线 → 红（分源）。
 *   7. 真实仓库 → 绿，--json 数字与 main 实况复算一致（常驻执法）。
 * 另：local-ok 真图 + missing（只报告不执法）→ 绿；--update 确定性。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-icon-render-caliber.mjs");
const OLD_SCRIPT = join(REPO_ROOT, "scripts/check-icon-coverage.mjs");

let dir: string;

function runScript(script: string, args: string[]) {
  try {
    const out = execFileSync(process.execPath, [script, ...args], {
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

const run = (root?: string, extra: string[] = []) =>
  runScript(SCRIPT, [...(root ? ["--root", root] : []), ...extra]);

type Site = { id: string; title: string; href: string; icon?: string };

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

/** 在夹具根下铺最小仓库结构：三源数据 + 新旧两份基线 + public 图标目录 */
function fixture(
  name: string,
  opts: {
    navSites: Site[];
    defaultSites?: Site[];
    seedSites?: { url: string; title: string; icon?: string }[];
    baseline: object;
    publicFiles?: (string | [string, string | Buffer])[];
    /** public 外的文件（越界夹具用），路径相对夹具根 */
    outsideFiles?: [string, string | Buffer][];
  },
) {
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
  writeFileSync(join(scriptsDir, "icon-render-caliber-baseline.json"), JSON.stringify(opts.baseline), "utf8");
  // 旧守卫基线（宽松）：让同一夹具能跑旧守卫，留「旧口径绿」的虚报实证。
  writeFileSync(
    join(scriptsDir, "icon-coverage-baseline.json"),
    JSON.stringify({ maxMissing: 100, maxMissingDefault: 100, maxRemote: 100, pendingQueue: [] }),
    "utf8",
  );
  for (const f of opts.publicFiles ?? []) {
    const [name, content] = Array.isArray(f) ? f : [f, PNG_BYTES];
    mkdirSync(dirname(join(publicDir, name)), { recursive: true });
    writeFileSync(join(publicDir, name), content);
  }
  for (const [rel, content] of opts.outsideFiles ?? []) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const ZERO = { maxProxyDependentMain: 0, maxProxyDependentDefault: 0, maxRemoteDirect: 0 };
/** 旧守卫自测的 GOOD 样本本身：raw favicon，旧口径「有图标」、渲染层被拦截 */
const RAW: Site = { id: "nav-good", title: "好站", href: "https://good.example", icon: "https://good.example/favicon.ico" };
const LOCAL: Site = { id: "nav-local", title: "本地站", href: "https://local.example", icon: "/brand-icons/local.png" };
const NOICON: Site = { id: "nav-noicon", title: "无图标站", href: "https://noicon.example" };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "icon-render-caliber-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-icon-render-caliber 坏夹具自测（先红 7 条）", () => {
  it("1. 虚报回放：raw favicon 旧守卫绿、新守卫红且报 proxy-dependent", () => {
    const root = fixture("false-report", { navSites: [RAW], baseline: ZERO });
    // 虚报实证：同一夹具旧口径 exit 0（远程可解析即「有图标」）
    expect(runScript(OLD_SCRIPT, ["--root", root]).status).toBe(0);
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("proxy-dependent");
    expect(r.out).toContain("maxProxyDependentMain");
  });

  it("2. 第三方图标服务（icon.horse / Google s2）→ proxy-dependent 判红", () => {
    const root = fixture("third-party", {
      navSites: [
        { id: "nav-horse", title: "马站", href: "https://horse.example", icon: "https://icon.horse/icon/horse.example" },
        { id: "nav-s2", title: "谷歌站", href: "https://s2.example", icon: "https://www.google.com/s2/favicons?domain=s2.example" },
      ],
      baseline: ZERO,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("proxy-dependent 2");
  });

  it("3a. 本地引用 magic 不符（文本内容写 .png）→ broken 红", () => {
    const root = fixture("magic-mismatch", {
      navSites: [LOCAL],
      baseline: ZERO,
      publicFiles: [["brand-icons/local.png", "this is not a png"]],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("broken");
    expect(r.out).toContain("magic");
  });

  it("3b. 本地引用零字节文件 → broken 红", () => {
    const root = fixture("zero-byte", {
      navSites: [LOCAL],
      baseline: ZERO,
      publicFiles: [["brand-icons/local.png", ""]],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("broken");
    expect(r.out).toContain("零字节");
  });

  it("4. 本地引用 /../ 越界指向 public 外存在文件 → broken 红", () => {
    const root = fixture("escape", {
      navSites: [{ id: "nav-esc", title: "越界站", href: "https://esc.example", icon: "/../outside.png" }],
      baseline: ZERO,
      outsideFiles: [["apps/web-overlay/outside.png", PNG_BYTES]],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("broken");
    expect(r.out).toContain("越界");
  });

  it("5. 远程直连 CDN icon + maxRemoteDirect=0 → 红", () => {
    const root = fixture("remote-direct", {
      navSites: [{ id: "nav-cdn", title: "CDN站", href: "https://cdn.example", icon: "https://cdn.example/assets/logo.png" }],
      baseline: ZERO,
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("remote-direct");
    expect(r.out).toContain("maxRemoteDirect");
  });

  it("6a. proxy-dependent 已登记但超基线 → 红（棘轮只降不升）", () => {
    const root = fixture("over-baseline", {
      navSites: [RAW, { id: "nav-raw2", title: "远程站2", href: "https://raw2.example", icon: "https://raw2.example/favicon.png" }],
      baseline: { maxProxyDependentMain: 1, maxProxyDependentDefault: 0, maxRemoteDirect: 0 },
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("proxy-dependent 2");
    expect(r.out).toContain("maxProxyDependentMain 1");
  });

  it("6b. 基线缺字段 → 红（fail-closed 按 0，不静默放行）", () => {
    const root = fixture("missing-field", { navSites: [RAW], baseline: {} });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("proxy-dependent");
  });

  it("6c. default 源 proxy-dependent 超其分源基线 → 红（不借主源额度）", () => {
    const root = fixture("default-over", {
      navSites: [LOCAL],
      defaultSites: [RAW],
      baseline: { maxProxyDependentMain: 10, maxProxyDependentDefault: 0, maxRemoteDirect: 0 },
      publicFiles: ["brand-icons/local.png"],
    });
    const r = run(root);
    expect(r.status).toBe(1);
    expect(r.out).toContain("navigation-default");
    expect(r.out).toContain("maxProxyDependentDefault");
  });

  it("7. 真实仓库全绿（常驻执法），--json 数字与实况复算一致", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.out).toContain("local-ok");
    expect(r.out).toContain("proxy-dependent");
    // 禁止把 proxy-dependent 并入「有图标」合计：成功行不许出现该合计口径
    expect(r.out).not.toMatch(/有图标\s*\d/);
    const j = run(undefined, ["--json"]);
    expect(j.status).toBe(0);
    const data = JSON.parse(j.out);
    expect(data.main).toEqual({
      total: 1792,
      localOk: 1140,
      proxyDependent: 499,
      remoteDirect: 0,
      missing: 153,
      broken: 0,
    });
    expect(data.default).toEqual({
      total: 1635,
      localOk: 1132,
      proxyDependent: 350,
      remoteDirect: 0,
      missing: 153,
      broken: 0,
    });
    expect(data.baseline).toEqual({
      maxProxyDependentMain: 499,
      maxProxyDependentDefault: 350,
      maxRemoteDirect: 0,
    });
    expect(data.problems).toEqual([]);
  });

  it("local-ok 真图 + missing（只报告、棘轮归旧守卫）→ 绿", () => {
    const root = fixture("local-and-missing", {
      navSites: [LOCAL, NOICON],
      baseline: ZERO,
      publicFiles: ["brand-icons/local.png"],
    });
    const r = run(root);
    expect(r.status).toBe(0);
    expect(r.out).toContain("local-ok（真有图）1");
    expect(r.out).toContain("missing 1");
  });

  it("--update 两次逐字节一致，且不写运行日期（确定性生成）", async () => {
    const root = fixture("determinism", { navSites: [RAW, LOCAL], baseline: ZERO, publicFiles: ["brand-icons/local.png"] });
    expect(run(root, ["--update"]).status).toBe(0);
    const first = readFileSync(join(root, "scripts", "icon-render-caliber-baseline.json"), "utf8");
    await new Promise((r) => setTimeout(r, 1100));
    expect(run(root, ["--update"]).status).toBe(0);
    const second = readFileSync(join(root, "scripts", "icon-render-caliber-baseline.json"), "utf8");
    expect(second).toBe(first);
    expect(first).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(JSON.parse(first).maxProxyDependentMain).toBe(1);
  });
});
