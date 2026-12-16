/**
 * `check-public-asset-size.mjs` 的判据用例。
 *
 * 这枚门禁锁的是「多大算超限」，与 prepush-gates.test.ts 锁的「跑不跑 / 脏了跳不跳」
 * 是两个层面：前者是阈值判定本身，后者是调度决策。判据零覆盖时，把 `brandIconSvgKb`
 * 从 50 改成 500 或把比较写成 `kb > 5000`，门禁照样「跑起来、退出 0」，看起来一切正常。
 *
 * 关键约束：脚本 `:18` 把扫描根写死成 `resolve(process.cwd(), "apps/web-overlay/public")`，
 * 不读参数也不读环境变量。所以每个用例都在 mkdtemp 出来的临时目录里造出同构的
 * `apps/web-overlay/public/...`，再用**绝对脚本路径** + `cwd: tmpdir` 起子进程
 * （cwd 变了，相对路径就找不到脚本了）。这样测的是仓库里那份真脚本，不复制、不 mock。
 *
 * 阈值口径（脚本 `:24-29`，本文件只读不改）：
 *   brandIconSvgKb 50 / brandIconAnyKb 120 / minJsGzipKb 50 / jsonKb 250
 *   contentJsonKb 3072（src/navsphere/content/*.json，PERF-NEW-04）
 *   余量告警比 WARN_RATIO 0.9（PERF-NEW-02）：超上限 90% 即警告，只提示不拦截
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// 在模块加载时取仓库根（此时 cwd 还是仓库根，后面的用例只改子进程的 cwd）。
const REPO_ROOT = process.cwd();
const SCRIPT = resolve(REPO_ROOT, "scripts", "check-public-asset-size.mjs");
const SOURCE = readFileSync(SCRIPT, "utf8");
const PUBLIC_REL = join("apps", "web-overlay", "public");

const KB = 1024;
const tempDirs: string[] = [];
const CONTENT_REL = join("apps", "web-overlay", "src", "navsphere", "content");

/** 在 makePublic 造出的工作区里再补内容 JSON；键是相对 content/ 的 POSIX 路径。 */
function makeContent(cwd: string, files: Record<string, Buffer>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(cwd, CONTENT_REL, ...rel.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows 上偶发 EBUSY（文件句柄未释放）：临时目录留给系统清理，不影响断言
    }
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "navhub-public-asset-"));
  tempDirs.push(dir);
  return dir;
}

/** 造一个只含指定文件的 public/ 目录；键是相对 public/ 的 POSIX 路径。 */
function makePublic(files: Record<string, Buffer>): string {
  const cwd = tempDir();
  const pub = join(cwd, PUBLIC_REL);
  mkdirSync(pub, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(pub, ...rel.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return cwd;
}

function run(cwd: string): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("通过路径", () => {
  it("空 public 目录：exit 0，报出扫描 0 个文件", () => {
    const { code, out } = run(makePublic({}));
    expect(code, out).toBe(0);
    expect(out).toContain("已扫描 0 个文件");
    expect(out).toContain("0 项超限");
  });

  it("只有合规小文件：exit 0，扫描数按实际文件数报（不虚报）", () => {
    const { code, out } = run(
      makePublic({
        "logo.svg": Buffer.alloc(10 * KB, 0x41),
        "nested/deep/note.json": Buffer.alloc(20 * KB, 0x42),
        "app.min.js": Buffer.from("a".repeat(10 * KB)),
      }),
    );
    expect(code, out).toBe(0);
    expect(out).toContain("已扫描 3 个文件");
    expect(out).toContain("0 项超限");
  });
});

describe("brand-icons 阈值", () => {
  it("brand-icons 下的 SVG 超过 50 KB：exit 1，报 SVG 图标上限", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.svg": Buffer.alloc(60 * KB, 0x3c) }));
    expect(code, out).toBe(1);
    expect(out).toContain("SVG 图标上限");
    expect(out).toContain("brand-icons/x.svg");
    expect(out).toContain("50 KB");
  });

  it("brand-icons 下的 SVG 49 KB：在阈值内，exit 0", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.svg": Buffer.alloc(49 * KB, 0x3c) }));
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });

  it("brand-icons 下的非 SVG 超过 120 KB：exit 1，报品牌图标上限", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(130 * KB, 0x89) }));
    expect(code, out).toBe(1);
    expect(out).toContain("品牌图标上限");
    expect(out).toContain("120 KB");
    // 非 SVG 不该走 50 KB 那条分支
    expect(out).not.toContain("SVG 图标上限");
  });

  it("brand-icons 下的非 SVG 110 KB：在阈值内，exit 0", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(110 * KB, 0x89) }));
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });

  it("SVG 同时超过 50 KB 和 120 KB 时只报一条（else if 语义，不重复计数）", () => {
    const { code, out } = run(makePublic({ "brand-icons/huge.svg": Buffer.alloc(200 * KB, 0x3c) }));
    expect(code, out).toBe(1);
    expect(out).toContain("SVG 图标上限");
    expect(out).not.toContain("品牌图标上限");
    expect(out.split("\n").filter((l) => l.includes("huge.svg"))).toHaveLength(1);
  });
});

describe(".min.js 按 gzip 后体积判定", () => {
  it("高重复内容：体积 60 KB 但 gzip 后极小，exit 0", () => {
    const { code, out } = run(makePublic({ "app.min.js": Buffer.from("a".repeat(60 * KB)) }));
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });

  it("不可压缩内容：gzip 后仍超 50 KB，exit 1 并报压缩脚本上限", () => {
    const { code, out } = run(makePublic({ "heavy.min.js": randomBytes(60 * KB) }));
    expect(code, out).toBe(1);
    expect(out).toContain("压缩脚本上限");
    expect(out).toContain("heavy.min.js");
    expect(out).toContain("gzip");
  });
});

describe("JSON 阈值", () => {
  it("260 KB：exit 1，报 JSON 资源上限", () => {
    const { code, out } = run(makePublic({ "data.json": Buffer.alloc(260 * KB, 0x20) }));
    expect(code, out).toBe(1);
    expect(out).toContain("JSON 资源上限");
    expect(out).toContain("250 KB");
  });

  it("240 KB：在阈值内，exit 0", () => {
    const { code, out } = run(makePublic({ "data.json": Buffer.alloc(240 * KB, 0x20) }));
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });
});

describe("screenshots 阈值（U-5：截图资产单图上限与品牌图标同口径 120KB）", () => {
  // R7 证伪记录：本组用例先于脚本规则落地时全红（旧 judge 无 screenshots 分支，
  // 320KB 截图 exit 0 静默放行——正是 #302 图标超限那类事故的截图版）。
  it("320 KB 截图：exit 1，报截图上限", () => {
    const { code, out } = run(makePublic({ "screenshots/site-a-12345678.jpg": randomBytes(320 * KB) }));
    expect(code, out).toBe(1);
    expect(out).toContain("截图上限");
    expect(out).toContain("120 KB");
  });

  it("40 KB 截图：在阈值内，exit 0", () => {
    const { code, out } = run(makePublic({ "screenshots/site-a-12345678.jpg": Buffer.alloc(40 * KB, 0x41) }));
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });

  it("screenshots 目录外的大图不受截图规则约束（规则只管 screenshots/）", () => {
    const { code, out } = run(makePublic({ "photos/big.jpg": Buffer.alloc(40 * KB, 0x41) }));
    expect(code, out).toBe(0);
  });
});

describe("根目录缺失", () => {
  it("public/ 不存在时 exit 1，明说目录不存在（不退化成「没文件=通过」）", () => {
    const cwd = tempDir();
    const { code, out } = run(cwd);
    expect(code, out).toBe(1);
    expect(out).toContain("目录不存在");
    expect(out).toContain("apps");
    expect(out).not.toContain("0 项超限");
  });
});

describe("内容 JSON 门禁（PERF-NEW-04）", () => {
  it("videos.json 2.9 MB（上限 3 MB 内）：exit 0，但过了 90% 线要告警", () => {
    const cwd = makePublic({});
    makeContent(cwd, { "videos.json": Buffer.alloc(2900 * KB, 0x7b) });
    const { code, out } = run(cwd);
    expect(code, out).toBe(0);
    expect(out).toContain("已扫描 1 个文件");
    expect(out).toContain("0 项超限");
    expect(out).toContain("接近内容 JSON 上限");
    // public/ 的 250 KB JSON 上限不套到内容 JSON 上：2.9 MB 在 public 里会红
    expect(out).not.toContain("JSON 资源上限");
  });

  it("内容 JSON 3.2 MB：exit 1，报内容 JSON 上限", () => {
    const cwd = makePublic({});
    makeContent(cwd, { "videos.json": Buffer.alloc(3200 * KB, 0x7b) });
    const { code, out } = run(cwd);
    expect(code, out).toBe(1);
    expect(out).toContain("内容 JSON 上限");
    expect(out).toContain("3072 KB");
  });

  it("内容目录里的非 JSON 文件不归本门禁管（5 MB 文本也不红）", () => {
    const cwd = makePublic({});
    makeContent(cwd, { "notes.txt": Buffer.alloc(5 * 1024 * KB, 0x41) });
    const { code, out } = run(cwd);
    expect(code, out).toBe(0);
    expect(out).toContain("0 项超限");
  });
});

describe("余量告警（PERF-NEW-02，90% 线，只提示不红灯）", () => {
  it("110 KB 图标：在 120 KB 上限内，exit 0，但告警余量只剩 10 KB", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(110 * KB, 0x89) }));
    expect(code, out).toBe(0);
    expect(out).toContain("接近品牌图标上限");
    expect(out).toContain("余量 10.0 KB");
  });

  it("119 KB 图标（实测最大 119.1 KB 的同口径）：exit 0，告警余量只剩 1 KB", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(119 * KB, 0x89) }));
    expect(code, out).toBe(0);
    expect(out).toContain("接近品牌图标上限");
    expect(out).toContain("余量 1.0 KB");
  });

  it("100 KB 图标：离 90% 线还远，不告警", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(100 * KB, 0x89) }));
    expect(code, out).toBe(0);
    expect(out).not.toContain("接近上限");
  });

  it("46 KB SVG：过了 45 KB 告警线，exit 0 并报接近 SVG 图标上限", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.svg": Buffer.alloc(46 * KB, 0x3c) }));
    expect(code, out).toBe(0);
    expect(out).toContain("接近 SVG 图标上限");
  });

  it("已超限的文件只报超限、不重复告警（130 KB 图标 exit 1，无「接近」行）", () => {
    const { code, out } = run(makePublic({ "brand-icons/x.png": Buffer.alloc(130 * KB, 0x89) }));
    expect(code, out).toBe(1);
    expect(out).toContain("品牌图标上限");
    expect(out).not.toContain("接近品牌图标上限");
  });
});

describe("阈值锁（源码级钉子）", () => {
  // 用正则锚数字而不是 toContain：本仓已有教训——toContain("brandIconSvgKb: 50")
  // 在把值改成「50 后面加后缀」时仍然绿，钉不住真正的数。
  it("五条阈值数字与脚本里的一致", () => {
    expect(SOURCE).toMatch(/brandIconSvgKb:\s*50\b/);
    expect(SOURCE).toMatch(/brandIconAnyKb:\s*120\b/);
    expect(SOURCE).toMatch(/screenshotKb:\s*120\b/);
    expect(SOURCE).toMatch(/minJsGzipKb:\s*50\b/);
    expect(SOURCE).toMatch(/jsonKb:\s*250\b/);
  });

  it("五条判定真的引用 LIMITS（不是各写一份字面量，否则改 LIMITS 不会红）", () => {
    expect(SOURCE).toMatch(/kb > LIMITS\.brandIconSvgKb/);
    expect(SOURCE).toMatch(/kb > LIMITS\.brandIconAnyKb/);
    expect(SOURCE).toMatch(/kb > LIMITS\.screenshotKb/);
    expect(SOURCE).toMatch(/gzKb > LIMITS\.minJsGzipKb/);
    expect(SOURCE).toMatch(/kb > LIMITS\.jsonKb/);
  });

  it("内容 JSON 阈值与余量告警比钉死（PERF-NEW-04 / PERF-NEW-02）", () => {
    expect(SOURCE).toMatch(/contentJsonKb:\s*3072\b/);
    expect(SOURCE).toMatch(/kb > LIMITS\.contentJsonKb/);
    expect(SOURCE).toMatch(/WARN_RATIO\s*=\s*0\.9/);
    expect(SOURCE).toMatch(/kb > LIMITS\.brandIconSvgKb \* WARN_RATIO/);
    expect(SOURCE).toMatch(/kb > LIMITS\.brandIconAnyKb \* WARN_RATIO/);
    expect(SOURCE).toMatch(/kb > LIMITS\.contentJsonKb \* WARN_RATIO/);
  });
});
