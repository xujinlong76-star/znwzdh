/**
 * 防复发守卫：unverified-write-bindings.txt 里凡是声称「用 <Schema>.safeParse 校验」
 * 的豁免行，必须在被点名的 .test.ts 里真的 import 了 @navhub/core 的该 schema
 * 且调用了 .safeParse(。
 *
 * 背景（W125）：清单曾有 8 行写「由 X.test.ts 覆盖响应形状」，但那 4 个文件
 * 既没 import @navhub/core 也没有 safeParse——是「绿着但什么也没测」的谎。
 * 人工扫才被发现。本守卫把「声称」变成可自动验证的事实：把某行的测试文件名
 * 改成不存在的文件、或删掉目标文件里的 safeParse / schema import，本测试必红。
 *
 * 口径：只校验**明确声称 safeParse** 的行（理由里出现 `.safeParse`）。其余行
 * 写的是「走真实 HTTP 断言 / 覆盖」这类不含 schema 的理由，属既有登记，
 * 不在本守卫范围（也不允许本守卫放宽它们的验证要求）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures", "unverified-write-bindings.txt");

interface Claim {
  route: string;
  reason: string;
  file: string;
  schemas: string[];
}

function readClaims(): Claim[] {
  const text = readFileSync(FIXTURE, "utf8");
  const claims: Claim[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [route, ...rest] = line.split("|");
    const reason = rest.join("|").trim();
    // 只对明确声称 safeParse 的行生效
    if (!/\.safeParse\b/.test(reason)) continue;
    const file = reason.match(/\b([A-Za-z0-9_\-]+\.test\.ts)\b/)?.[1] ?? "";
    // 点名的 schema：形如 ComparisonSnapshotCreateResponse.safeParse
    const schemas = [...reason.matchAll(/\b([A-Z][A-Za-z0-9_]*)\.safeParse\b/g)].map((m) => m[1]);
    claims.push({ route: (route ?? "").trim(), reason, file, schemas });
  }
  return claims;
}

describe("写绑定豁免清单：safeParse 声称必须属实", () => {
  it("至少 8 条写绑定登记了具体的 safeParse 校验点（清单不许被清空到无人校验）", () => {
    expect(readClaims().length).toBeGreaterThanOrEqual(8);
  });

  it("每条 safeParse 声称都点名了存在的测试文件、具体 schema，且该文件真 import + 调用", () => {
    const problems: string[] = [];
    for (const c of readClaims()) {
      if (!c.file) {
        problems.push(`${c.route}: 声称 safeParse 但没点名 .test.ts 文件：${c.reason}`);
        continue;
      }
      if (c.schemas.length === 0) {
        problems.push(`${c.route}: 声称 safeParse 但没点名具体 schema（形如 XxxResponse.safeParse）：${c.reason}`);
        continue;
      }
      const file = join(HERE, c.file);
      if (!existsSync(file)) {
        problems.push(`${c.route}: 点名的测试文件不存在：${c.file}`);
        continue;
      }
      const src = readFileSync(file, "utf8");
      if (!/from\s+["']@navhub\/core["']/.test(src)) {
        problems.push(`${c.route}: ${c.file} 没有从 @navhub/core import（声明的 schema 无法校验）`);
      }
      if (!/\.safeParse\s*\(/.test(src)) {
        problems.push(`${c.route}: ${c.file} 里没有 .safeParse( 调用（声称的校验不存在）`);
      }
      // 每个点名的 schema 都必须真在该文件里出现
      for (const schema of c.schemas) {
        if (!new RegExp(`\\b${schema}\\b`).test(src)) {
          problems.push(`${c.route}: ${c.file} 里找不到声称的 schema ${schema}`);
        }
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
