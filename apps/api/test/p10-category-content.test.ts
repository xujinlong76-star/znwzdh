/**
 * 分类计数与内容过期（全站审计 P1-⑩）：包数据源一侧的断言。
 *
 * 库内行由 scripts/db-fix-p10-category-content.mts 同步（seed.ts 不更新已存在
 * 记录）；这里只锁包文件本身不再写回旧文案/旧链接/重复条目。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function packFile(rel: string): string {
  return readFileSync(resolve(HERE, "..", "src", "seed-data", "site-packs", rel), "utf8");
}

describe("P1-⑩ 包数据源", () => {
  it("Google AI Studio 不再写死 Gemini 1.5/2.0（版本号会过期，写“最新的”）", () => {
    const src = packFile("ai-agentic-coding.ts");
    expect(src).toContain("可免费试用最新的 Gemini 模型");
    expect(src).not.toContain("Gemini 1.5/2.0");
    expect(src).not.toContain("Gemini 1.5");
  });

  it("文心一言已改名文心，链接已是新域名", () => {
    const src = packFile("ai-tools-arsenal.ts");
    expect(src).toContain('https://wenxin.baidu.com/');
    expect(src).toContain('title: "文心"');
    expect(src).not.toContain("yiyan.baidu.com");
    expect(src).not.toContain("文心一言");
  });

  it("Claude.ai 深度助手重复条目已从包里去掉（与 Claude 同一产品）", () => {
    const src = packFile("mcp-ecosystem-arsenal.ts");
    expect(src).not.toContain("Claude.ai 深度助手");
    expect(src).not.toContain("claude.ai/chats");
    // 相邻条目还在，去重没有误删整段
    expect(src).toContain("ChatGPT GPTs 生态");
  });
});
