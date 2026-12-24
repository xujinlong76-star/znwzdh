import { describe, expect, it } from "vitest";
import {
  assertSafePath,
  buildManifest,
  classifyPath,
  parseNameStatus,
  parseNameStatusZ,
} from "./deploy-plan.mjs";

/**
 * 增量部署计划守卫（2026-12-18）：只出计划不部署。分类决定增量同步面，
 * 删除文件必须单列且人工确认（防整树覆盖式误删），路径穿越一律拒绝，
 * 命中 drizzle/migrations/schema 必须标 migration（部署前先备份/停写评估）。
 */

describe("classifyPath", () => {
  it("运行时代码归 production", () => {
    expect(classifyPath("apps/web/src/app/page.tsx")).toBe("production");
    expect(classifyPath("apps/api/src/routes/hub.ts")).toBe("production");
    expect(classifyPath("packages/core/src/index.ts")).toBe("production");
    expect(classifyPath("scripts/deploy-pack.mjs")).toBe("production");
    expect(classifyPath("package.json")).toBe("production");
    expect(classifyPath("pnpm-lock.yaml")).toBe("production");
  });

  it("文档/测试/CI 各归其类，测试优先于所在目录", () => {
    expect(classifyPath("docs/CI-CD-PIPELINE.md")).toBe("docs");
    expect(classifyPath("README.md")).toBe("docs");
    expect(classifyPath("scripts/deploy-plan.test.mjs")).toBe("test");
    expect(classifyPath("apps/web/test/home.test.ts")).toBe("test");
    expect(classifyPath(".github/workflows/ci.yml")).toBe("ci");
    expect(classifyPath(".gitignore")).toBe("other");
  });
});

describe("assertSafePath 路径穿越守卫", () => {
  it("拒绝 ..、绝对路径与空路径", () => {
    expect(() => assertSafePath("../etc/passwd")).toThrow();
    expect(() => assertSafePath("apps/../../secret")).toThrow();
    expect(() => assertSafePath("/etc/passwd")).toThrow();
    expect(() => assertSafePath("C:\\windows\\win.ini")).toThrow();
    expect(() => assertSafePath("")).toThrow();
  });

  it("正常仓库相对路径放行", () => {
    expect(assertSafePath("apps/web/src/app/page.tsx")).toBe(
      "apps/web/src/app/page.tsx",
    );
  });
});

describe("parseNameStatus + buildManifest", () => {
  it("删除文件单列 deletions 且 manualConfirm", () => {
    const entries = parseNameStatus(
      "M\tapps/web/src/app/page.tsx\nD\tapps/web/public/old.png\nA\tdocs/new.md\n",
    );
    const m = buildManifest({ base: "aaa", head: "bbb", entries });
    expect(m.base).toBe("aaa");
    expect(m.head).toBe("bbb");
    expect(m.files).toHaveLength(3);
    expect(m.deletions).toEqual([
      expect.objectContaining({
        status: "D",
        path: "apps/web/public/old.png",
        manualConfirm: true,
      }),
    ]);
    expect(m.summary).toMatchObject({
      total: 3,
      production: 2,
      docs: 1,
      deletions: 1,
    });
    expect(m.requires.web).toBe(true);
    expect(m.requires.api).toBe(false);
    expect(m.requires.migration).toBe(false);
  });

  it("重命名取新路径并保留 oldPath", () => {
    const entries = parseNameStatus("R100\tapps/api/src/a.ts\tapps/api/src/b.ts\n");
    expect(entries[0]).toMatchObject({
      status: "R",
      path: "apps/api/src/b.ts",
      oldPath: "apps/api/src/a.ts",
    });
    const m = buildManifest({ base: "a", head: "b", entries });
    expect(m.requires.api).toBe(true);
    expect(m.deletions).toHaveLength(0);
  });

  it("命中 drizzle/migrations/schema 标 migration", () => {
    for (const p of [
      "apps/api/drizzle/0001_init.sql",
      "apps/api/src/db/migrations/0002.sql",
      "packages/core/src/schema.ts",
    ]) {
      const m = buildManifest({
        base: "a",
        head: "b",
        entries: [{ status: "A", path: p }],
      });
      expect(m.requires.migration, p).toBe(true);
    }
  });

  it("migration-source-manifest 哈希同步不误报 migration（#1397 真实误报）", () => {
    const m = buildManifest({ base: "a", head: "b", entries: [{ status: "M", path: "packages/store/migration-source-manifest.json" }] });
    expect(m.requires.migration).toBe(false);
  });

  it("manifest 内出现穿越路径直接抛错，不产出计划", () => {
    expect(() =>
      buildManifest({
        base: "a",
        head: "b",
        entries: [{ status: "M", path: "../outside.txt" }],
      }),
    ).toThrow();
  });

  it("纯文档变更不要求 web/api/migration", () => {
    const m = buildManifest({
      base: "a",
      head: "b",
      entries: [{ status: "M", path: "docs/guide.md" }],
    });
    expect(m.requires).toEqual({ web: false, api: false, migration: false });
  });
});

describe("parseNameStatusZ 中文路径（2026-12-23 Deploy run 51287514195 实错）", () => {
  it("-z 输出中文文件名原样解析，不被八进制转义拒绝", () => {
    // git 默认 core.quotepath=true 时中文路径输出为 "\351\246\226..." 引号八进制串，
    // 含反斜杠被 assertSafePath 拒绝致 plan 失败；-z 模式路径原样 NUL 分隔。
    const z =
      "A\0apps/web-overlay/test/首访埋点守卫.test.ts\0" +
      "M\0apps/web/src/app/page.tsx\0" +
      "R100\0apps/api/src/旧.ts\0apps/api/src/新.ts\0" +
      "D\0docs/旧文档.md\0";
    const entries = parseNameStatusZ(z);
    expect(entries).toEqual([
      { status: "A", path: "apps/web-overlay/test/首访埋点守卫.test.ts" },
      { status: "M", path: "apps/web/src/app/page.tsx" },
      { status: "R", path: "apps/api/src/新.ts", oldPath: "apps/api/src/旧.ts" },
      { status: "D", path: "docs/旧文档.md" },
    ]);
    const m = buildManifest({ base: "a", head: "b", entries });
    expect(m.summary).toMatchObject({ total: 4, test: 1, production: 2, docs: 1, deletions: 1 });
  });

  it("空输出返回空数组", () => {
    expect(parseNameStatusZ("")).toEqual([]);
  });
});
