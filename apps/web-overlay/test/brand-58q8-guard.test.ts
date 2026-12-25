import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 品牌词统一守卫（William 2026-12-20 定则：山羊胡/Shanyanghu 不再关联，
 * 只开发 58q8.com）。运行时代码、OG/alt、邮件、种子作者与主页、
 * 扩展、e2e 与脚本中（.github/workflows 因 PAT 无 workflow scope 暂未纳入，UA/注释残留待 deploy key 通道补）不得再出现旧品牌词，一律 58q8。
 * 历史文档（docs/、README、EVIDENCE 等）是史实记录，不在本守卫范围。
 * popularity-data.json 是外部排名证据（某域名自身的 tranco/majestic
 * 记录），不是品牌文案，排除。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const OLD_BRAND = /山羊胡|shanyanghu/i;
const EXCLUDE = new Set([
  "apps/api/src/popularity-data.json",
  // workflow UA 暂未切换（PAT 无 workflow scope），该测试期望与 workflow 同批切换
  "scripts/links-workflows.test.ts",
  // 自动生成的 git 提交历史日志（与 docs/ 同口径属史实记录，不是品牌文案）
  "apps/web-overlay/src/navsphere/content/changelog.json",
]);
const SCAN_DIRS = [
  "apps/api/src",
  "apps/web-overlay/src",
  "apps/web-overlay/public",
  "packages/ai/src",
  "packages/core/src",
  "packages/mcp/src",
  "packages/store/src",
  "extension",
  "e2e",
  "scripts",
];
const SCAN_FILES = [".env.example"];
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|html|svg|yml|yaml|md|css)$/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") walk(p, out);
    } else if (TEXT_EXT.test(name)) out.push(p);
  }
}

describe("品牌词统一 58q8", () => {
  it("运行时代码/OG/alt/邮件/扩展无旧品牌词残留", () => {
    const files: string[] = [];
    for (const d of SCAN_DIRS) walk(resolve(ROOT, d), files);
    for (const f of SCAN_FILES) files.push(resolve(ROOT, f));
    const hits: string[] = [];
    for (const f of files) {
      const rel = relative(ROOT, f).replace(/\\/g, "/");
      if (EXCLUDE.has(rel)) continue;
      const text = readFileSync(f, "utf8");
      text.split("\n").forEach((line, i) => {
        if (OLD_BRAND.test(line)) hits.push(`${rel}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
