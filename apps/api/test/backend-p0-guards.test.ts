import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const JOBS = readFileSync(resolve(ROOT, "src/routes/jobs.ts"), "utf8");
const RECIPES = readFileSync(resolve(ROOT, "src/routes/recipes.ts"), "utf8");

describe("后端路由契约回归", () => {
  it("单任务 SSE 对 cancelled 终态关闭连接", () => {
    expect(JOBS).toContain('payload.status === "completed" || payload.status === "failed" || payload.status === "cancelled"');
  });

  it("AI 配方入口同时识别本地无 Key 网关与可用备用模型", () => {
    expect(RECIPES).toContain("llmProviderReadyAny(llm)");
    expect(RECIPES).not.toContain("!llm.provider.apiKey");
  });
});
