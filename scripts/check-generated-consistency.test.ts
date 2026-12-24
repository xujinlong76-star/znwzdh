/**
 * 迁移源码 manifest 路径安全回归（P0-34-A）。
 *
 * check-generated-consistency.mjs 收集迁移 import 闭包并哈希守卫文件；
 * 路径处理必须拒绝 ../ 穿越、绝对路径、文件/目录符号链接与指向仓库
 * 外部的链接，且根目录边界判断不能被相似前缀（/repo-evil 对 /repo）
 * 骗过。本组用例在临时目录里造真实文件与符号链接逐项钉住。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectMigrationSourceFiles,
  hashManifestFiles,
  isPathInsideRoot,
  parseConsistencyMode,
  resolveMigrationImport,
  readRepoFileSync,
  resolveRepoFile,
  writeRepoFileSync,
} from "./check-generated-consistency.mjs";

let base: string;
let root: string;
let evilSibling: string;
const importer = "packages/store/src/migrations/schema-migrations.ts";

beforeAll(() => {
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
  // 文件符号链接（指向仓库内部）
  symlinkSync(join(root, "packages/store/src/real.ts"), join(root, "packages/store/src/file-link.ts"));
  // 目录符号链接（指向仓库内部）
  symlinkSync(join(root, "packages/store/src/realdir"), join(root, "packages/store/src/dir-link"));
  // 指向仓库外部的符号链接
  symlinkSync(join(base, "outside.ts"), join(root, "packages/store/src/ext-link.ts"));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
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

describe("parseConsistencyMode 模式解析（regen 解耦，2026-12-25 线48/54）", () => {
  it("无 flag = full（源侧 + 三件套交叉全量）", () => {
    expect(parseConsistencyMode(["node", "check-generated-consistency.mjs"])).toBe("full");
  });

  it("--source-only = source-only（只查 manifest + 登记，PR 阶段）", () => {
    expect(parseConsistencyMode(["node", "x.mjs", "--source-only"])).toBe("source-only");
  });

  it("--generated-only = generated-only（只查三件套交叉，regen 回推门槛）", () => {
    expect(parseConsistencyMode(["node", "x.mjs", "--generated-only"])).toBe("generated-only");
  });

  it("--source-only 与 --generated-only 同给抛错（互斥，不静默取一）", () => {
    expect(() => parseConsistencyMode(["node", "x.mjs", "--source-only", "--generated-only"])).toThrow(
      /互斥/,
    );
  });

  it("--generated-only 与 --write-migration-manifest 同给抛错（写 manifest 是源侧动作，generated-only 跳过源侧会静默不写）", () => {
    expect(() =>
      parseConsistencyMode(["node", "x.mjs", "--generated-only", "--write-migration-manifest"]),
    ).toThrow(/互斥/);
  });

  it("--source-only 与 --write-migration-manifest 同给合法（PR 内更新 manifest 的既有用法）", () => {
    expect(
      parseConsistencyMode(["node", "x.mjs", "--source-only", "--write-migration-manifest"]),
    ).toBe("source-only");
  });
});
