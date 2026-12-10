/**
 * 巨石文件冻结守卫（ARCH-07 止血，R3-47）。
 *
 * 背景：`packages/store/src/repository.ts` 自二轮以来又 +18 行（2,901 → 2,919），
 * 与 `repository/` 分文件目录同名并存；另有 5 个文件在 2,090–3,164 行之间继续长。
 * 行数棘轮（file-line-ratchet-baseline.json）暂未接线，越线全程静默——本守卫先把
 * 增长最快的 6 个文件冻在当前行数上，新增代码请拆分到同名目录或新文件。
 *
 * 上限 = 2026-12-08 main 实测行数（wc -l 口径，与 gen-file-index.mjs 的 lineCount
 * 同口径）。只许收紧；放宽须在提交说明里写清理由并同批更新本表。
 * 注意：apps/web 的 navigation-content.tsx 是 vendor 生成的镜像，不单冻，
 * 冻 overlay 源文件即冻住它。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FROZEN = [
  { file: "packages/store/src/repository.ts", lines: 2919 },
  { file: "packages/store/src/repository/plugins.ts", lines: 3164 },
  { file: "packages/store/src/repository/sites.ts", lines: 2148 },
  { file: "apps/api/src/jobs.ts", lines: 2811 },
  { file: "apps/web-overlay/src/components/navigation-content.tsx", lines: 2724 },
  { file: "apps/web-overlay/src/components/navigation-category-section.tsx", lines: 2090 },
] as const;

function lineCount(rel: string): number {
  const text = readFileSync(join(ROOT, rel), "utf8");
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

describe("巨石文件冻结（ARCH-07）", () => {
  for (const { file, lines } of FROZEN) {
    it(`${file} 不超过 ${lines} 行`, () => {
      expect(lineCount(file)).toBeLessThanOrEqual(lines);
    });
  }
});
