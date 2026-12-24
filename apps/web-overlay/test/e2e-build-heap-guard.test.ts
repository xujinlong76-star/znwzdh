/**
 * E2E 构建堆上限守卫（2026-12-24 第95线根因证实）。
 *
 * playwright.config.ts 的 e2eServerEnv 给运行时服务端封堆
 * NODE_OPTIONS=--max-old-space-size=2048（防 CI runner 上 next-server
 * 被 OOM killer 静默杀死）。但 scripts/e2e-prod-server.mjs 在缺
 * BUILD_ID 时于 webServer 内先跑 `pnpm --filter navsphere build`，
 * 构建子进程原样继承该 2048 上限，next build 的 type-check 阶段
 * 堆涨顶格即 V8 heap OOM → webServer Exit code: 1，8 个 E2E 分片
 * + DIY 两项在每个 PR 上确定性同死（job 日志三抽样同形态）。
 *
 * 修复口径：构建子进程 env 单独覆盖 NODE_OPTIONS 抬到 4096
 * （与 deploy.yml / ci-build-release.mjs 的构建堆同口径），且须先
 * 剥掉继承来的旧 --max-old-space-size，避免双 flag 口径含糊；
 * 运行时 API/Web 子进程继续继承 2048 封堆，原意图不变。
 * 附带已知项（未在本分支修）：DIY workflow 独立 Build 步未写
 * NEXT_DIST_DIR=.next-e2e，产物进默认 .next、webServer 查不到
 * BUILD_ID 照样重建——修复后重建能过、只多一次构建；workflow
 * 文件改动需带 workflow scope 的凭证，本分支 PAT 无此 scope
 * 被拒推（2026-12-24 实测），待有 scope 通道时补一行并加断言。
 *
 * 不许的修法：关构建 type-check、删分片、continue-on-error 掩盖。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    try {
      readFileSync(resolve(dir, "pnpm-workspace.yaml"));
      return dir;
    } catch {
      dir = resolve(dir, "..");
    }
  }
  throw new Error("无法定位仓库根目录");
}

const ROOT = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
const prodServer = readFileSync(resolve(ROOT, "scripts/e2e-prod-server.mjs"), "utf8");
const playwrightConfig = readFileSync(resolve(ROOT, "playwright.config.ts"), "utf8");

describe("E2E 构建堆：构建抬 4096、运行时仍封 2048", () => {
  it("运行时封堆不变：playwright e2eServerEnv 仍注入 2048", () => {
    expect(playwrightConfig).toContain("NODE_OPTIONS: '--max-old-space-size=2048'");
  });

  it("构建子进程 env 单独覆盖 NODE_OPTIONS 抬到 4096 并剥掉旧上限", () => {
    const buildAt = prodServer.indexOf("'--filter', 'navsphere', 'build'");
    expect(buildAt).toBeGreaterThan(-1);
    const buildBlock = prodServer.slice(buildAt, buildAt + 600);
    // 构建 spawn 的 env 必须显式带 NODE_OPTIONS 覆盖，不能只透传 process.env
    expect(buildBlock).toMatch(/NODE_OPTIONS:/);
    expect(buildBlock).not.toContain("--max-old-space-size=2048");
    // 覆盖值（字面或变量定义）须为 4096，且定义处先剥继承的旧上限 flag
    const literal4096 = /NODE_OPTIONS:[^,}]*--max-old-space-size=4096/.test(buildBlock);
    const varName = buildBlock.match(/NODE_OPTIONS:\s*([A-Za-z_$][\w$]*)/)?.[1];
    const varDefAt = varName ? prodServer.indexOf(`const ${varName} =`) : -1;
    const varDef = varDefAt > -1 ? prodServer.slice(varDefAt, varDefAt + 400) : undefined;
    const varOk =
      !!varDef &&
      varDef.includes("--max-old-space-size=4096") &&
      /replace\([^)]*--max-old-space-size=/.test(varDef);
    expect(literal4096 || varOk).toBe(true);
  });

  it("运行时 API/Web 子进程不覆盖 NODE_OPTIONS（继续继承 2048 封堆）", () => {
    const runtimeAt = prodServer.indexOf("function startApi()");
    expect(runtimeAt).toBeGreaterThan(-1);
    expect(prodServer.slice(runtimeAt)).not.toContain("NODE_OPTIONS");
  });

});
