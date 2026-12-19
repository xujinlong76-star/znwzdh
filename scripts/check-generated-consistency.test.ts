/**
 * 迁移源码 manifest 路径安全回归（P0-34-A） + check-generated-consistency 四类判据守卫自检（GOV-28 / R3-97）。
 *
 * 上半：check-generated-consistency.mjs 收集迁移 import 闭包并哈希守卫文件；
 *      路径处理必须拒绝 ../ 穿越、绝对路径、文件/目录符号链接与指向仓库外部的链接，
 *      且根目录边界判断不能被相似前缀（/repo-evil 对 repo）骗过。本组用例在临时目录里
 *      造真实文件与符号链接逐项钉住。
 *
 * 下半：四类判据（docsMd / testFiles / check 脚本数 / FILE_INDEX 合计）从未被证明
 *      「改坏会红」，只能等真实事故才验证——这正是伪守卫的形状。本组用最小 fixture 走
 *      真实脚本（NAVHUB_CONSISTENCY_ROOT 注入根路径），先建一份四类全一致的基线证绿，
 *      再逐个把每一类改成真实历史漂移形态证红，并断言红输出点名该类——保证判据不是
 *      靠另一类的红顶着。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectMigrationSourceFiles,
  hashManifestFiles,
  isPathInsideRoot,
  resolveMigrationImport,
  readRepoFileSync,
  resolveRepoFile,
  writeRepoFileSync,
} from "./check-generated-consistency.mjs";

let base: string;
let root: string;
let evilSibling: string;
const importer = "packages/store/src/migrations/schema-migrations.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-generated-consistency.mjs");
let dir: string;
let docsDir: string;

function writeConsistent() {
  const metrics = {
    docsMd: 2,
    testFiles: 1,
    scriptsIndex: { topLevelCheckMjs: 1 },
  };
  const docsIndex = {
    counts: { docsMdDisk: 2, scriptsCheckMjs: 1 },
    docs: [{}, {}],
    scripts: { checkMjs: [{}, {}] }, // 长度 2 会被下面改成 1 之前先设为 1
  };
  // 让三份 check 脚本数一致：docsIndex.scripts.checkMjs 长度必须是 1
  docsIndex.scripts.checkMjs = [{}];
  const fileIndex = [
    "# 代码文件索引",
    "## 总览",
    "## `根级文件`",
    "| `a.test.ts` | 10 |",
    "| `b.md` | 20 |",
    "| `binary.bin` | 30 |",
    // listedN 必须等于上面逐条行数（3），binaryN=0，total=3+0+1=4（+1 是 FILE_INDEX 自身）
    "| **合计** | **4** | **3** | **0** |",
  ].join("\n");
  writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
  writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
  writeFileSync(join(docsDir, "CODEBASE_FILE_INDEX.md"), fileIndex, "utf8");
  return { metrics, docsIndex, fileIndex };
}

function run(root: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NAVHUB_CONSISTENCY_ROOT: root },
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}


beforeAll(() => {
  // HEAD: path-safety fixture
  base = mkdtempSync(join(tmpdir(), "navhub-path-safety-"));
  root = join(base, "repo");
  evilSibling = join(base, "repo-evil");
  mkdirSync(join(root, "packages/store/src/migrations"), { recursive: true });
  mkdirSync(join(root, "packages/store/src/realdir"), { recursive: true });
  mkdirSync(evilSibling, { recursive: true });
  writeFileSync(join(root, importer), 'import { a } from "../driver.ts";\nimport { b } from "./helper.ts";\n');
  writeFileSync(join(root, "packages/store/src/driver.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "packages/store/src/migrations/helper.ts"), "export const b = 2;\n");
  writeFileSync(join(root, "packages/store/src/real.ts"), "export const r = 3;\n");
  writeFileSync(join(root, "packages/store/src/realdir/mod.ts"), "export const m = 4;\n");
  writeFileSync(join(evilSibling, "evil.ts"), "export const e = 5;\n");
  writeFileSync(join(base, "outside.ts"), "export const o = 6;\n");
  // 符号链接需要 OS 特权（Windows 上「Create symbolic links」，CI 已开）；本地无特权时
  // best-effort：跳过符号链接创建，依赖符号链接的路径安全用例会因夹具缺失而 skip/红，
  // 但不阻塞不依赖符号链接的四类判据自检（下半）执行。
  try {
    symlinkSync(join(root, "packages/store/src/real.ts"), join(root, "packages/store/src/file-link.ts"));
    symlinkSync(join(root, "packages/store/src/realdir"), join(root, "packages/store/src/dir-link"));
    symlinkSync(join(base, "outside.ts"), join(root, "packages/store/src/ext-link.ts"));
  } catch (e) {
    // EPERM：无符号链接特权，符号链接夹具缺失；下半四类判据自检不受影响。
  }
  // source: consistency fixture
  dir = mkdtempSync(join(tmpdir(), "navhub-consistency-"));
  docsDir = join(dir, "docs");
  mkdirSync(docsDir);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

describe("迁移 import 路径安全（P0-34-A）", () => {
  it("合法相对 import 正常解析（含目录内 ../）", () => {
    expect(resolveMigrationImport(importer, "../driver.ts", root)).toBe("packages/store/src/driver.ts");
    expect(resolveMigrationImport(importer, "./helper", root)).toBe(
      "packages/store/src/migrations/helper.ts",
    );
    expect(resolveMigrationImport(importer, "node:crypto", root)).toBeNull();
  });

  it("拒绝 ../ 路径穿越到仓库外部", () => {
    expect(() => resolveMigrationImport(importer, "../../../../../outside.ts", root)).toThrow(
      /路径穿越/,
    );
    expect(() => resolveRepoFile(root, "../outside.ts")).toThrow(/路径穿越/);
    expect(() => resolveRepoFile(root, "packages/../../outside.ts")).toThrow(/路径穿越/);
  });

  it("拒绝绝对路径 import 与绝对仓库路径", () => {
    expect(() => resolveMigrationImport(importer, join(base, "outside.ts"), root)).toThrow(
      /绝对路径/,
    );
    expect(() => resolveRepoFile(root, join(base, "outside.ts"))).toThrow(/绝对路径/);
  });

  it("拒绝文件符号链接（即使指向仓库内部）", () => {
    expect(() => resolveMigrationImport(importer, "../file-link.ts", root)).toThrow(/符号链接/);
    expect(() => resolveRepoFile(root, "packages/store/src/file-link.ts")).toThrow(/符号链接/);
  });

  it("拒绝目录符号链接", () => {
    expect(() => resolveMigrationImport(importer, "../dir-link/mod.ts", root)).toThrow(/符号链接/);
    expect(() => resolveRepoFile(root, "packages/store/src/dir-link/mod.ts")).toThrow(/符号链接/);
  });

  it("拒绝指向仓库外部的符号链接目标", () => {
    expect(() => resolveMigrationImport(importer, "../ext-link.ts", root)).toThrow(/符号链接/);
    expect(() => hashManifestFiles(["packages/store/src/ext-link.ts"], root)).toThrow(/符号链接/);
  });

  it("相似根目录前缀不误判为内部（repo-evil 对 repo）", () => {
    expect(isPathInsideRoot(root, join(evilSibling, "evil.ts"))).toBe(false);
    expect(isPathInsideRoot(root, join(root, "packages"))).toBe(true);
    expect(() =>
      resolveMigrationImport("packages/store/src/driver.ts", "../../../../repo-evil/evil.ts", root),
    ).toThrow(/路径穿越/);
  });

  it("正常文件内容被篡改后 SHA-256 与记录不一致", () => {
    const recorded = hashManifestFiles(["packages/store/src/driver.ts"], root)[
      "packages/store/src/driver.ts"
    ];
    writeFileSync(join(root, "packages/store/src/driver.ts"), "export const a = 999; // tampered\n");
    try {
      const after = hashManifestFiles(["packages/store/src/driver.ts"], root)[
        "packages/store/src/driver.ts"
      ];
      expect(after).not.toBe(recorded);
    } finally {
      writeFileSync(join(root, "packages/store/src/driver.ts"), "export const a = 1;\n");
    }
    expect(readRepoFileSync(root, "packages/store/src/driver.ts").toString("utf8")).toContain("a = 1");
    expect(() => readRepoFileSync(root, "packages/store/src/ext-link.ts")).toThrow(/符号链接/);
  });

  it("写入端：正常写入通过，symlink 写入被拒且外部目标不被截断", () => {
    writeRepoFileSync(root, "packages/store/src/written.json", "{\"ok\":true}\n");
    expect(readFileSync(join(root, "packages/store/src/written.json"), "utf8")).toContain("ok");
    const outsideBefore = readFileSync(join(base, "outside.ts"), "utf8");
    expect(() => writeRepoFileSync(root, "packages/store/src/ext-link.ts", "pwned")).toThrow(/符号链接/);
    expect(readFileSync(join(base, "outside.ts"), "utf8")).toBe(outsideBefore);
    expect(() => writeRepoFileSync(root, "packages/store/src/dir-link/mod.ts", "pwned")).toThrow(/符号链接/);
    expect(readFileSync(join(root, "packages/store/src/realdir/mod.ts"), "utf8")).toContain("m = 4");
    expect(() => writeRepoFileSync(root, "../outside.ts", "pwned")).toThrow(/路径穿越/);
  });

  it("写入竞态：打开过程中父目录被换成 symlink 时拒绝且外部文件原样", () => {
    const raceDir = join(root, "packages/store/src/racedir");
    mkdirSync(raceDir, { recursive: true });
    writeFileSync(join(raceDir, "manifest.json"), "original\n");
    const outsideBefore = readFileSync(join(evilSibling, "evil.ts"), "utf8");
    expect(() =>
      writeRepoFileSync(root, "packages/store/src/racedir/manifest.json", "pwned", {
        beforeOpen: () => {
          renameSync(raceDir, join(root, "packages/store/src/racedir-real"));
          symlinkSync(evilSibling, raceDir);
        },
      }),
    ).toThrow(/符号链接|边界/);
    expect(readFileSync(join(evilSibling, "evil.ts"), "utf8")).toBe(outsideBefore);
    expect(readFileSync(join(root, "packages/store/src/racedir-real/manifest.json"), "utf8")).toBe("original\n");
  });

  it("写入失败关闭：无 /proc/self/fd 时拒绝写入且不截断", () => {
    const before = readFileSync(join(root, "packages/store/src/driver.ts"), "utf8");
    expect(() =>
      writeRepoFileSync(root, "packages/store/src/driver.ts", "pwned", { procFdDir: "/nonexistent-proc-fd" }),
    ).toThrow(/失败关闭/);
    expect(readFileSync(join(root, "packages/store/src/driver.ts"), "utf8")).toBe(before);
  });

  it("写入失败关闭：procfs 在运行中失效时拒绝且原文件不被截断", () => {
    const target = join(root, "packages/store/src/driver.ts");
    const before = readFileSync(target, "utf8");
    const fakeProcFdDir = join(base, "proc-fd-runtime-failure");
    mkdirSync(fakeProcFdDir);
    expect(() =>
      writeRepoFileSync(root, "packages/store/src/driver.ts", "pwned", {
        procFdDir: fakeProcFdDir,
        realpathSync: (path: string) => {
          if (path.startsWith(fakeProcFdDir + "/")) throw new Error("simulated procfs failure");
          return realpathSync(path);
        },
      }),
    ).toThrow(/失败关闭/);
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  it("写入失败关闭：最终文件 fd realpath 复核失败时拒绝且原文件不被截断", () => {
    const target = join(root, "packages/store/src/driver.ts");
    const before = readFileSync(target, "utf8");
    // 用真实 /proc/self/fd 打开文件，仅注入 realpath 在最终 fd 复核时失败
    let fdLookups = 0;
    expect(() =>
      writeRepoFileSync(root, "packages/store/src/driver.ts", "pwned", {
        realpathSync: (path: string) => {
          if (path.startsWith("/proc/self/fd/")) {
            fdLookups += 1;
            if (fdLookups === 1) return realpathSync(join(root, "packages/store/src"));
            throw new Error("simulated final fd realpath failure");
          }
          return realpathSync(path);
        },
      }),
    ).toThrow(/失败关闭/);
    expect(fdLookups).toBe(2);
    expect(readFileSync(target, "utf8")).toBe(before);
  });

  it("闭包收集与哈希只走真实文件", () => {
    expect(collectMigrationSourceFiles(root, importer)).toEqual([
      "packages/store/src/driver.ts",
      "packages/store/src/migrations/helper.ts",
      importer,
    ]);
    const hashes = hashManifestFiles(["packages/store/src/driver.ts"], root);
    expect(hashes["packages/store/src/driver.ts"]).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("check-generated-consistency：判据真的会红，不是摆设", () => {
  it("四类全一致 ⇒ 绿：证明 fixture 本身成立（不是空断言）", () => {
    writeConsistent();
    const res = run(dir);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("✅");
  });

  it("docsMd 漂移（metrics 改大）⇒ 红并点名 docsMd", () => {
    const { metrics } = writeConsistent();
    metrics.docsMd = 3;
    writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("docsMd");
  });

  it("testFiles 漂移（metrics 改小）⇒ 红并点名 testFiles", () => {
    const { metrics } = writeConsistent();
    metrics.testFiles = 2; // FILE_INDEX 里只有 a.test.ts 一条 → 1
    writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("testFiles");
  });

  it("check 脚本数漂移（docs-index 改大）⇒ 红并点名 check 脚本数", () => {
    const { docsIndex } = writeConsistent();
    docsIndex.counts.scriptsCheckMjs = 2;
    writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check 脚本数");
  });

  it("FILE_INDEX 合计 total 与 listed+binary+1 不自洽 ⇒ 红并点名合计", () => {
    const { fileIndex } = writeConsistent();
    const broken = fileIndex.replace("**4** | **3**", "**9** | **3**");
    expect(broken).not.toBe(fileIndex);
    writeFileSync(join(docsDir, "CODEBASE_FILE_INDEX.md"), broken, "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("FILE_INDEX 合计");
  });

  it("check 脚本数三处对拍：只改 docs-index.scripts.checkMjs 长度也红", () => {
    const { docsIndex } = writeConsistent();
    docsIndex.scripts.checkMjs = [{}, {}]; // 长度 2 ≠ metrics 的 1
    writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check 脚本数");
  });
});
