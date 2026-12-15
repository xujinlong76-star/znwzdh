import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// 类型守卫棘轮（深扫轮二）：apps/api/src 里 `as any` 会绕过 Fastify 请求定型与
// 领域类型（req.auth 已由 auth.ts 模块增强定型、extractRestoreInput 收 unknown、
// Category 有 title 字段等），历史 14 处全部可零行为变化地收窄。
// 本守卫钉住：api/src 零 `as any`；确需例外时在此登记文件与理由（只降不升）。
const ALLOWLIST: Record<string, string> = {};

const SRC = join(process.cwd(), "apps/api/src");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

describe("apps/api/src 类型守卫", () => {
  it("零 as any（例外须登记理由）", () => {
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(process.cwd(), file).split("\\").join("/");
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
        if (/\bas\s+any\b/.test(line) && !(rel in ALLOWLIST)) {
          hits.push(`${rel}:${i + 1} ${trimmed}`);
        }
      });
    }
    expect(hits, `发现未登记的 as any，请收窄类型或登记理由：\n${hits.join("\n")}`).toEqual([]);
  });
});
