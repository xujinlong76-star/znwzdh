import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOOT_STAGES, bootLog } from "../src/boot.ts";

const mainSrc = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const contextSrc = readFileSync(new URL("../src/context.ts", import.meta.url), "utf8");

describe("boot 分段计时（fix/api-coldstart-1223 提交1）", () => {
  it("bootLog 输出统一格式 [navhub-boot] <段> <ms>ms", () => {
    const lines: string[] = [];
    bootLog("open-db", Date.now() - 42, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[navhub-boot\] open-db \d+ms$/);
  });

  it("context.ts 覆盖 openDb/向量/FTS/LinUCB/refreshLlm 各段", () => {
    for (const stage of ["open-db", "sites-vector", "plugins-vector", "fts", "linucb", "refresh-llm"]) {
      expect(BOOT_STAGES).toContain(stage);
      expect(contextSrc, `context.ts 缺 boot 段 ${stage}`).toContain(`"${stage}"`);
    }
  });

  it("main.ts 覆盖 createContext/buildServer/audit/taps/seed/listen 各段", () => {
    for (const stage of ["create-context", "build-server", "audit", "taps", "seed", "listen"]) {
      expect(BOOT_STAGES).toContain(stage);
      expect(mainSrc, `main.ts 缺 boot 段 ${stage}`).toContain(`"${stage}"`);
    }
  });
});
