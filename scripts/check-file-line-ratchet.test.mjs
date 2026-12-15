/**
 * check-file-line-ratchet.mjs 判据自检（vitest 格式，进全量收集面）。
 *
 * R7 证伪（新守卫必须在真实旧错上判红）：巨型文件失控的真实旧错形态有两种——
 *   1. 存量巨石继续长：search-palette.tsx 在无行数门禁期间由约 3,386 行
 *      长到 3,711 行（2026-12-03 深度研究实测），任何一步都没被拦下；
 *   2. 新文件一路长成巨石：navhub-api.ts 长到 4,537 行才被研究点名。
 * 下方用纯函数回放与临时 git 仓库回放两种方式复现这两种形态，断言守卫判红；
 * 若有人放宽阈值、删掉 grew/new-oversized 分支或让 --update-baseline 能抬高
 * 基线，本文件立即失败。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectCounts,
  countLines,
  evaluate,
  inScope,
  readBaseline,
  tightenedBaseline,
} from "./check-file-line-ratchet.mjs";

describe("countLines：wc -l 口径", () => {
  it("空文件 0 行；末行有无换行都计一行", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a\n")).toBe(1);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb")).toBe(2);
  });
});

describe("inScope：只认源码事实源", () => {
  it("纳入 overlay/api/packages 的 src 与 scripts 顶层", () => {
    expect(inScope("apps/web-overlay/src/components/search-palette.tsx")).toBe(true);
    expect(inScope("apps/api/src/jobs.ts")).toBe(true);
    expect(inScope("packages/store/src/repository.ts")).toBe(true);
    expect(inScope("scripts/check-file-line-ratchet.mjs")).toBe(true);
    expect(inScope("scripts/lib/ci-defused.mjs")).toBe(true); // 子目录治理脚本同口径
  });
  it("排除生成镜像、测试、生成物与声明文件", () => {
    expect(inScope("apps/web/src/components/search-palette.tsx")).toBe(false);
    expect(inScope("apps/web-overlay/test/search-keyboard.test.ts")).toBe(false);
    expect(inScope("apps/web-overlay/src/lib/rest-contracts.generated.ts")).toBe(false);
    expect(inScope("apps/web-overlay/src/types/foo.d.ts")).toBe(false);
    expect(inScope("apps/web-overlay/src/lib/videos.json")).toBe(false);
  });
});

describe("evaluate：R7 回放两种真实旧错形态", () => {
  const baseline = {
    threshold: 1000,
    files: { "apps/web-overlay/src/components/search-palette.tsx": { lines: 3711, batch: "批一" } },
  };

  it("旧错形态一：基线文件加行（3711 → 3713）判红 grew", () => {
    const counts = new Map([["apps/web-overlay/src/components/search-palette.tsx", 3713]]);
    const { violations } = evaluate(counts, baseline);
    expect(violations).toEqual([
      { file: "apps/web-overlay/src/components/search-palette.tsx", kind: "grew", base: 3711, count: 3713, delta: 2 },
    ]);
  });

  it("旧错形态二：未登记文件长到 4537 行判红 new-oversized", () => {
    const counts = new Map([
      ["apps/web-overlay/src/components/search-palette.tsx", 3711],
      ["apps/web-overlay/src/lib/navhub-api.ts", 4537],
    ]);
    const { violations } = evaluate(counts, baseline);
    expect(violations).toEqual([
      { file: "apps/web-overlay/src/lib/navhub-api.ts", kind: "new-oversized", count: 4537, delta: 3537 },
    ]);
  });

  it("基线文件被删/改名判红 missing（登记脱节不许静默）", () => {
    const { violations } = evaluate(new Map(), baseline);
    expect(violations).toEqual([
      { file: "apps/web-overlay/src/components/search-palette.tsx", kind: "missing", base: 3711 },
    ]);
  });

  it("变短不判红：进 tighten；降到阈值以下进 cleared", () => {
    const shorter = evaluate(new Map([["apps/web-overlay/src/components/search-palette.tsx", 900]]), baseline);
    expect(shorter.violations).toEqual([]);
    expect(shorter.cleared).toEqual([
      { file: "apps/web-overlay/src/components/search-palette.tsx", base: 3711, count: 900, delta: -2811 },
    ]);
    const stillBig = evaluate(new Map([["apps/web-overlay/src/components/search-palette.tsx", 2000]]), baseline);
    expect(stillBig.violations).toEqual([]);
    expect(stillBig.tighten).toEqual([
      { file: "apps/web-overlay/src/components/search-palette.tsx", base: 3711, count: 2000, delta: -1711 },
    ]);
  });

  it("阈值边界：恰好 1000 行不判红，1001 行判红", () => {
    const at = evaluate(new Map([["apps/api/src/x.ts", 1000]]), { threshold: 1000, files: {} });
    expect(at.violations).toEqual([]);
    const over = evaluate(new Map([["apps/api/src/x.ts", 1001]]), { threshold: 1000, files: {} });
    expect(over.violations).toHaveLength(1);
  });
});

describe("tightenedBaseline：--update-baseline 只收紧", () => {
  const baseline = {
    threshold: 1000,
    files: {
      "a.ts": { lines: 2000, batch: "批一" },
      "b.ts": { lines: 1500, batch: "批二" },
    },
  };

  it("下调变短条目、移除已降到阈值以下条目", () => {
    const counts = new Map([["a.ts", 1200], ["b.ts", 900]]);
    const result = tightenedBaseline(counts, baseline);
    expect(result.error).toBeUndefined();
    expect(result.baseline.files).toEqual({ "a.ts": { lines: 1200, batch: "批一" } });
    expect(result.lowered).toEqual([{ file: "a.ts", base: 2000, count: 1200 }]);
    expect(result.removed.map((r) => r.file)).toEqual(["b.ts"]);
  });

  it("回增时拒绝写入（不许靠 --update-baseline 抬高基线放行）", () => {
    const counts = new Map([["a.ts", 2001], ["b.ts", 1500]]);
    const result = tightenedBaseline(counts, baseline);
    expect(result.baseline).toBeUndefined();
    expect(result.error).toEqual([{ file: "a.ts", kind: "grew", base: 2000, count: 2001, delta: 1 }]);
  });

  it("新巨石时拒绝写入（新登记必须人工写批次）", () => {
    const counts = new Map([["a.ts", 2000], ["b.ts", 1500], ["c.ts", 3000]]);
    const result = tightenedBaseline(counts, baseline);
    expect(result.baseline).toBeUndefined();
    expect(result.error).toEqual([{ file: "c.ts", kind: "new-oversized", count: 3000, delta: 2000 }]);
  });
});

describe("readBaseline：形状非法即取证失败", () => {
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("条目缺 batch 或 lines 非正整数时报错", () => {
    const dir = mkdtempSync(join(tmpdir(), "line-ratchet-"));
    dirs.push(dir);
    const bad = join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify({ threshold: 1000, files: { "a.ts": { lines: 2000 } } }));
    expect(readBaseline(bad).error).toContain("batch");
    writeFileSync(bad, JSON.stringify({ threshold: 1000, files: { "a.ts": { lines: 0, batch: "批一" } } }));
    expect(readBaseline(bad).error).toContain("lines");
    expect(readBaseline(join(dir, "missing.json")).error).toContain("不存在");
  });
});

describe("临时 git 仓库端到端回放：真实加行被拦下", () => {
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("基线文件追加一行后 evaluate 判红（与真实旧错同形态）", () => {
    const dir = mkdtempSync(join(tmpdir(), "line-ratchet-e2e-"));
    dirs.push(dir);
    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    mkdirSync(join(dir, "apps/api/src"), { recursive: true });
    const target = join(dir, "apps/api/src/giant.ts");
    writeFileSync(target, "// x\n".repeat(12));
    git("add", "-A");
    const baseline = { threshold: 10, files: { "apps/api/src/giant.ts": { lines: 12, batch: "批一" } } };
    expect(evaluate(collectCounts(dir), baseline).violations).toEqual([]);
    writeFileSync(target, "// x\n".repeat(13));
    expect(evaluate(collectCounts(dir), baseline).violations).toEqual([
      { file: "apps/api/src/giant.ts", kind: "grew", base: 12, count: 13, delta: 1 },
    ]);
  });
});
