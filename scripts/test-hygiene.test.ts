/**
 * 测试卫生守卫：禁止同一测试文件里出现重复的顶层 describe / 同块重复 it。
 *
 * 为什么需要：2026-12-17 核查发现 `scripts/check-ci-gate.test.ts` 里
 * `describe("CI workflow cancellation safety", ...)` 被整块复制了两遍（第 440、
 * 452 行，逐字节相同），同一断言跑两次，两个 it 还共用同一个 fixture 文件名
 * `ci-cancel-in-progress.yml`——后写的覆盖先写的，测试隔离被悄悄破坏。
 * 这类复制粘贴没有任何测试拦得住，只能靠人肉 review；本守卫把「同一文件里
 * 顶层 describe 唯一、describe 内 it 唯一」变成可执行断言。
 *
 * 判据刻意收窄、只盯结构不钉业务语义：
 *   - 只认顶层 describe（行首无缩进），跨 describe 的同名 it 是合法的（不同上下文）；
 *   - 只认 `it("...")` / `describe("...")` 的字面标题（单/双引号），
 *     模板串/变量标题跳过（无法静态判重，不假装能判）；
 *   - 事实源是测试文件本身，不依赖生成镜像。
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 递归收集 .test.ts / .test.mjs 文件（只看 scripts 目录，范围收窄、速冻） */
function collectTests(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collectTests(p, out);
    else if (/\.test\.(ts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * 标题提取：引号必须同种闭合（反向引用 \1），允许标题里出现另一种引号。
 * 不能写成 ["']([^"']+)["'] —— 遇到 `it('legs=["overlay"]...')` 会把
 * 单引号标题在内部双引号处截断成 `legs=[`，把两条不同标题误判成重复。
 */
const TITLE = String.raw`(?:'([^']*)'|"([^"]*)")`;
function titleOf(m: RegExpMatchArray): string {
  return m[1] ?? m[2] ?? "";
}
const DESCRIBE_RE = new RegExp(String.raw`^describe\(\s*${TITLE}`, "gm");
const DESCRIBE_LINE_RE = new RegExp(String.raw`^describe\(\s*${TITLE}`);

/** 顶层 describe 标题（无缩进） */
function topLevelDescribes(src: string): string[] {
  return [...src.matchAll(DESCRIBE_RE)].map(titleOf);
}

/** 某个 describe 块内（到下一个顶层 describe 或文件尾）的 it 标题 */
function itsInBlocks(src: string): Array<{ block: string; titles: string[] }> {
  const lines = src.split(/\r?\n/);
  const starts: Array<{ title: string; at: number }> = [];
  lines.forEach((line, i) => {
    const m = DESCRIBE_LINE_RE.exec(line);
    if (m) starts.push({ title: titleOf(m), at: i });
  });
  return starts.map((s, idx) => {
    const end = idx + 1 < starts.length ? starts[idx + 1].at : lines.length;
    const block = lines.slice(s.at, end).join("\n");
    const itRe = new RegExp(String.raw`^\s{2}it\(\s*${TITLE}`, "gm");
    const titles = [...block.matchAll(itRe)].map(titleOf);
    return { block: s.title, titles };
  });
}

describe("测试卫生：无重复 describe / 重复 it", () => {
  const files = collectTests(join(ROOT, "scripts"));

  it("收集到足够多的测试文件（防止 glob 写错导致空转）", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("scripts 下测试文件无重复的顶层 describe 标题", () => {
    const dup: string[] = [];
    for (const f of files) {
      const titles = topLevelDescribes(readFileSync(f, "utf8"));
      const seen = new Set<string>();
      for (const t of titles) {
        if (seen.has(t)) dup.push(`${f.replace(ROOT + "\\", "")}: describe "${t}"`);
        seen.add(t);
      }
    }
    expect(dup, `发现重复顶层 describe：\n${dup.join("\n")}`).toEqual([]);
  });

  it("每个 describe 块内无重复的 it 标题", () => {
    const dup: string[] = [];
    for (const f of files) {
      for (const b of itsInBlocks(readFileSync(f, "utf8"))) {
        const seen = new Set<string>();
        for (const t of b.titles) {
          if (seen.has(t)) dup.push(`${f.replace(ROOT + "\\", "")}: describe "${b.block}" 内 it "${t}"`);
          seen.add(t);
        }
      }
    }
    expect(dup, `发现重复 it：\n${dup.join("\n")}`).toEqual([]);
  });
});
