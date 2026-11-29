/**
 * `check-public-asset-size.mjs` 的用例。
 *
 * 这枚门禁的来历：379782c 在 ci.yml 与 gates.json 里登记了它，却漏提交了脚本
 * 本身——仓库里只有「步骤 + 清单」，没有执行体，test-web 一旦跑到这一步就会
 * 倒在文件不存在上。这里用真实文件与真实 git 仓库钉住它的行为，包括它最容易
 * 退化成空转的三个地方：
 *   1) LIMITS 只有一份：CI 全量档与 pre-push --unpushed 档共用同一张表——
 *      两档判据分裂时，一档收紧另一档还在放行，没人看得出来；
 *   2) .min.js 量的是 gzip 后大小，不是磁盘大小（可压缩内容再大也传不出去多少）；
 *   3) --unpushed 只判未推送 blob：已推送的大文件每次 push 都报一遍，
 *      只会把钩子变成噪音（与 check-large-files.mjs 同一条口径）。
 * 另外钉住「不在 LIMITS 里的类型不判」：239 KB 的普通 .js（xiaomaomao.js
 * 前例）不是 .min.js，扩口径要先补 LIMITS 与测试，不要悄悄加规则。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  LIMITS,
  PUBLIC_REL,
  checkEntries,
  limitFor,
} from "./check-public-asset-size.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "check-public-asset-size.mjs");
const KB = 1024;

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows 上偶发 EBUSY（git 句柄未释放）：临时目录留给系统清理，不影响断言
    }
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function run(args: string[], cwd = ROOT) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
  });
  return { status: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** 在临时目录里搭一个带 public/ 布局的真实 git 仓库（无 remote = 全部未推送）。 */
function makeRepo(): string {
  const dir = tempDir("navhub-public-asset-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "guard@test.local"]);
  git(dir, ["config", "user.name", "guard-test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, PUBLIC_REL, "brand-icons"), { recursive: true });
  writeFileSync(join(dir, "README.md"), "seed\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

function commitFile(repo: string, rel: string, content: string | Buffer): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  git(repo, ["add", rel]);
  git(repo, ["commit", "-q", "-m", `add ${rel}`]);
}

/** 磁盘档夹具：按给定文件表建一个 public/ 目录（相对路径 → 内容）。 */
function publicFixture(files: Record<string, string | Buffer>): string {
  const dir = tempDir("navhub-public-asset-disk-");
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("public-asset-size：LIMITS（CI 全量档与 --unpushed 档共用一份）", () => {
  it("四档阈值与 ci.yml 注释一致：SVG 50 KB / 品牌图标 120 KB / .min.js gzip 50 KB / JSON 250 KB", () => {
    expect(LIMITS.svgBytes).toBe(50 * KB);
    expect(LIMITS.brandIconsBytes).toBe(120 * KB);
    expect(LIMITS.minJsGzipBytes).toBe(50 * KB);
    expect(LIMITS.jsonBytes).toBe(250 * KB);
  });

  it("品牌目录规则优先于扩展名规则：brand-icons 下的 svg 按 120 KB 判，不按 50 KB", () => {
    expect(limitFor("brand-icons/w3c.svg")).toEqual({
      limitBytes: 120 * KB,
      rule: "品牌图标 120 KB",
      measured: "size",
    });
    expect(limitFor("logo.svg")).toEqual({
      limitBytes: 50 * KB,
      rule: "SVG 图标 50 KB",
      measured: "size",
    });
    expect(limitFor("app.min.js")).toEqual({
      limitBytes: 50 * KB,
      rule: ".min.js gzip 50 KB",
      measured: "gzip",
    });
    expect(limitFor("data.json")).toEqual({
      limitBytes: 250 * KB,
      rule: "JSON 250 KB",
      measured: "size",
    });
  });

  it("不在 LIMITS 里的类型不判：png / 普通 .js / ico 都返回 null", () => {
    expect(limitFor("og-default.png")).toBeNull();
    expect(limitFor("xiaomaomao.js")).toBeNull();
    expect(limitFor("favicon.ico")).toBeNull();
  });

  it("checkEntries：恰好等于阈值通过，超 1 字节才红；.min.js 看 gzip 不看磁盘大小", () => {
    expect(checkEntries([{ path: "a.svg", sizeBytes: 50 * KB }])).toEqual([]);
    expect(checkEntries([{ path: "a.svg", sizeBytes: 50 * KB + 1 }]).length).toBe(1);
    // 磁盘 60 KB 但 gzip 只有 1 KB 的 .min.js 必须通过（传的是压缩后体积）
    expect(
      checkEntries([{ path: "a.min.js", sizeBytes: 60 * KB, gzipBytes: 1 * KB }]),
    ).toEqual([]);
    expect(
      checkEntries([{ path: "a.min.js", sizeBytes: 60 * KB, gzipBytes: 50 * KB + 1 }]),
    ).toHaveLength(1);
  });
});

describe("public-asset-size：磁盘档（CI 全量扫）", () => {
  it("仓库现状：真实 public/ 全量扫通过、0 违例", () => {
    const res = run([]);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("0 违例");
  });

  it("四类违例都真抓：超限 svg / JSON / 品牌图标 / gzip 超限 .min.js 各点名", () => {
    const dir = publicFixture({
      "ok.svg": "<svg>" + "x".repeat(1000) + "</svg>",
      "big.svg": "<svg>" + "x".repeat(60 * KB) + "</svg>",
      "big.json": "[" + "1".repeat(300 * KB) + "]",
      "brand-icons/big.png": Buffer.concat([Buffer.from("\x89PNG"), Buffer.alloc(130 * KB)]),
      // 随机内容压不下去：gzip 后仍 > 50 KB，才是真超限；可压缩内容不算
      "big.min.js": Buffer.concat([Buffer.from('var a="'), randomBytes(60 * KB), Buffer.from('";')]),
      "small.min.js": 'var a="' + "y".repeat(60 * KB) + '";',
    });
    const res = run(["--root", dir]);
    expect(res.status, res.out).toBe(1);
    for (const name of ["big.svg", "big.json", "brand-icons/big.png", "big.min.js"]) {
      expect(res.out).toContain(name);
    }
    expect(res.out).not.toContain("ok.svg");
    expect(res.out).not.toContain("small.min.js");
  });

  it("普通 .js 再大也不判：239 KB 的 xiaomaomao.js 前例必须通过", () => {
    const dir = publicFixture({ "plain.js": "// " + "z".repeat(300 * KB) });
    const res = run(["--root", dir]);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("0 违例");
  });

  it("参数错误与目录不存在 ⇒ rc 2（取证失败不等同于通过）", () => {
    expect(run(["--bogus"]).status).toBe(2);
    expect(run(["--root", join(tempDir("navhub-public-asset-missing-"), "nope")]).status).toBe(2);
  });
});

describe("public-asset-size：--unpushed 档（pre-push 只判未推送 blob）", () => {
  it("未推送提交里的超限 svg 被拦住，输出点名文件", () => {
    const repo = makeRepo();
    commitFile(repo, `${PUBLIC_REL}/big.svg`, "<svg>" + "x".repeat(60 * KB) + "</svg>");
    const res = run(["--unpushed"], repo);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("big.svg");
    expect(res.out).toContain("未推送 blob");
  });

  it("同一文件被 remote 覆盖后不再拦：已推送的大文件不是本次推送的账", () => {
    const repo = makeRepo();
    commitFile(repo, `${PUBLIC_REL}/big.svg`, "<svg>" + "x".repeat(60 * KB) + "</svg>");
    // 模拟已推送：给 HEAD 挂一个 remote-tracking ref，rev-list --not --remotes 即覆盖它
    git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const res = run(["--unpushed"], repo);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("0 违例");
  });

  it("未推送提交里 public/ 之外的超限文件不判：只看 public/ 前缀", () => {
    const repo = makeRepo();
    commitFile(repo, "docs/big.svg", "<svg>" + "x".repeat(60 * KB) + "</svg>");
    const res = run(["--unpushed"], repo);
    expect(res.status, res.out).toBe(0);
  });

  it("不在 git 仓库里跑 --unpushed ⇒ rc 2", () => {
    const dir = tempDir("navhub-public-asset-nogit-");
    const res = run(["--unpushed"], dir);
    expect(res.status).toBe(2);
  });
});

describe("public-asset-size：接线（脚本存在且两处登记指得到它）", () => {
  it("脚本文件存在；ci.yml 的 test-web 步骤与 gates.json 两处登记都指向它", async () => {
    expect(existsSync(SCRIPT)).toBe(true);
    const { readFileSync } = await import("node:fs");
    const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("node scripts/check-public-asset-size.mjs");
    expect(ci).toContain("id: web-public-asset-size");
    const gates = JSON.parse(readFileSync(join(ROOT, "scripts/gates.json"), "utf8")) as {
      gates: { name: string; test?: string | string[] }[];
    };
    for (const name of ["public-asset-size-unpushed", "public-asset-size"]) {
      const gate = gates.gates.find((g) => g.name === name);
      expect(gate, `gates.json 缺 ${name}`).toBeDefined();
      const tests = Array.isArray(gate!.test) ? gate!.test : [gate!.test];
      expect(tests).toContain("scripts/check-public-asset-size.test.ts");
    }
  });
});
