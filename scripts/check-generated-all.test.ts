const __ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * 生成链聚合分类单测（副本治理 1203）。
 *
 * 背景：新 worktree 未 vendor/install 时聚合入口 3/4 红且全是环境噪声，
 * 真实漂移混在里面不易分辨。本组用例钉住「未装配 / 未生成 / 漂移」三态
 * 区分与聚合退出码口径；真实状态回放（未装配 worktree、vendor 后、
 * 人为漂移、删生成物）在提交说明里留实跑证据。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHAINS, aggregateExitCode, classifyChain, probeAssembly } from "./check-generated-all.mjs";

const chain = (id: string) => CHAINS.find((c) => c.id === id)!;
const assembled = { webVendored: true, depsInstalled: true };
const unassembled = { webVendored: false, depsInstalled: false };
const run = (status: number | null, output = "", generatedExists = true) => ({ status, output, generatedExists });

describe("probeAssembly", () => {
  it("web/src 文件数过阈值才算已 vendor", () => {
    expect(probeAssembly({ webSrcFileCount: 16, zodInstalled: true }).webVendored).toBe(false);
    expect(probeAssembly({ webSrcFileCount: 2300, zodInstalled: true }).webVendored).toBe(true);
  });
  it("zod 在册才算依赖已装", () => {
    expect(probeAssembly({ webSrcFileCount: 0, zodInstalled: false }).depsInstalled).toBe(false);
  });
});

describe("classifyChain", () => {
  it("未装配：web 未 vendor 时 overlay 镜像链报 unassembled 并给装配命令", () => {
    const v = classifyChain(chain("web-overlay-mirror"), unassembled, run(null));
    expect(v.status).toBe("unassembled");
    expect(v.assemble).toContain("vendor-web");
  });

  it("未装配：依赖未装时 rest-contracts 报 unassembled", () => {
    const v = classifyChain(chain("rest-contracts"), unassembled, run(null));
    expect(v.status).toBe("unassembled");
    expect(v.assemble).toContain("pnpm install");
  });

  it("未装配但 overlay 腿可查：core 镜像 overlay 腿绿 -> ok 并注明 web 腿未查", () => {
    const v = classifyChain(chain("core-mirrors"), unassembled, run(0, "✅ core 镜像"));
    expect(v.status).toBe("ok");
    expect(v.detail).toContain("web 腿未装配");
  });

  it("未装配不藏漂移：core 镜像 overlay 腿红 -> drift", () => {
    const v = classifyChain(chain("core-mirrors"), unassembled, run(1, "overlay 与事实源不一致：apps/web-overlay/src/lib/x.ts"));
    expect(v.status).toBe("drift");
  });

  it("生成物缺失 -> missing-generated（与漂移区分）", () => {
    const v = classifyChain(chain("hub-route-policy"), assembled, run(null, "", false));
    expect(v.status).toBe("missing-generated");
    const v2 = classifyChain(chain("rest-contracts"), assembled, run(null, "", false));
    expect(v2.status).toBe("missing-generated");
  });

  it("已装配且一致 -> ok", () => {
    expect(classifyChain(chain("hub-route-policy"), assembled, run(0)).status).toBe("ok");
    expect(classifyChain(chain("core-mirrors"), assembled, run(0)).status).toBe("ok");
  });

  it("已装配内容不一致 -> drift", () => {
    const v = classifyChain(chain("rest-contracts"), assembled, run(1, "[rest-contracts] 生成物与契约源码不同源"));
    expect(v.status).toBe("drift");
  });

  it("镜像链：0 漂移 N 缺失 -> missing-generated；有漂移 -> drift", () => {
    expect(classifyChain(chain("web-overlay-mirror"), assembled, run(1, "[check] 失败：0 个漂移，2304 个缺失。")).status).toBe(
      "missing-generated",
    );
    expect(classifyChain(chain("web-overlay-mirror"), assembled, run(1, "[check] 失败：3 个漂移，5 个缺失。")).status).toBe("drift");
  });

  it("core 镜像：仅缺失无不一致 -> missing-generated", () => {
    const v = classifyChain(chain("core-mirrors"), assembled, run(1, "web 缺失：apps/web/src/lib/x.ts"));
    expect(v.status).toBe("missing-generated");
  });

  it("退出码 2（跑不起来）-> unassembled，不冒充漂移", () => {
    const v = classifyChain(chain("rest-contracts"), assembled, run(2, "[rest-contracts] 未装配"));
    expect(v.status).toBe("unassembled");
  });
});

describe("aggregateExitCode", () => {
  const r = (status: string) => ({ status });
  it("全 ok -> 0", () => {
    expect(aggregateExitCode([r("ok"), r("ok")], { strict: false })).toBe(0);
  });
  it("有 drift/missing-generated/crashed -> 1", () => {
    expect(aggregateExitCode([r("ok"), r("drift")], { strict: false })).toBe(1);
    expect(aggregateExitCode([r("missing-generated")], { strict: false })).toBe(1);
    expect(aggregateExitCode([r("crashed")], { strict: false })).toBe(1);
  });
  it("unassembled 本地不判红、strict（CI）判红", () => {
    expect(aggregateExitCode([r("ok"), r("unassembled")], { strict: false })).toBe(0);
    expect(aggregateExitCode([r("ok"), r("unassembled")], { strict: true })).toBe(1);
  });
});

/**
 * 跨生成物一致性守卫（GOV-28/R3-97）的判红自测。
 * 该守卫在 verify.mjs 与 ci.yml verify-gates 接线，却是三份生成物里唯一无专属测试的核心守卫。
 * 用最小夹具证明：三份生成物口径一致 → exit 0；任一结构性数字矛盾 → exit 1；
 * check 脚本数矛盾 → exit 1（本轮新增 --root 覆盖后可用夹具驱动，不动真实 docs）。
 */
describe("check-generated-consistency（--root 夹具）", () => {
  let dir: string;
  const run = () => {
    try {
      const out = execFileSync(process.execPath,
        [join(__ROOT, "scripts/check-generated-consistency.mjs"), "--root", dir],
        { cwd: __ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { status: 0, out };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  };
  const metrics = (docsMd: number, testFiles: number, checkMjs: number) => JSON.stringify({
    docsMd, testFiles, scriptsIndex: { topLevelCheckMjs: checkMjs } }, null, 2);
  const docsIndex = (docsMd: number, checkMjs: number) => JSON.stringify({
    docs: Array.from({ length: docsMd }, (_, i) => ({ path: `d${i}.md` })),
    counts: { docsMdDisk: docsMd, scriptsCheckMjs: checkMjs },
    scripts: { checkMjs: Array.from({ length: checkMjs }, (_, i) => ({ name: `check-${i}.mjs` })) },
  }, null, 2);
  const fileIndex = (testRows: number, total: number, listed: number, binary: number) => {
    const rows = Array.from({ length: testRows }, (_, i) => `| \`apps/api/src/t${i}.test.ts\` | 1 |`).join("\n");
    return `# FILE_INDEX\n\n## \`scripts\`\n\n| 文件 | 行数 |\n| :--- | ---: |\n${rows}\n\n| **合计** | **${total}** | **${listed}** | **${binary}** |\n`;
  };
  const setup = (mDocs = 1, diDocs = 1, checkMjs = 1, testRows = 1) => {
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs/metrics.json"), metrics(mDocs, testRows, checkMjs), "utf8");
    writeFileSync(join(dir, "docs/docs-index.json"), docsIndex(diDocs, checkMjs), "utf8");
    // total = listed + binary + 1（FILE_INDEX 自身）；git ls-files 夹具里关掉（--root 模式下跳过）
    const total = testRows + 0 + 1;
    writeFileSync(join(dir, "docs/CODEBASE_FILE_INDEX.md"), fileIndex(testRows, total, testRows, 0), "utf8");
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "consistency-root-"));
    // 夹具需要 git ls-files；init 一个空仓（--root 模式会跳过 git 交叉比对，见脚本）
    execFileSync("git", ["init", "-q"], { cwd: dir });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("三份生成物口径一致 → exit 0", () => {
    setup();
    expect(run().status).toBe(0);
  });
  it("docsMd 三处不一致 → exit 1", () => {
    setup(1, 2);
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/docsMd.*不一致/);
  });
  it("check 脚本数矛盾 → exit 1", () => {
    setup(1, 1, 1);
    // 改 docs-index.counts.scriptsCheckMjs：metrics 仍为 1
    const di = JSON.parse(readFileSync(join(dir, "docs/docs-index.json"), "utf8"));
    di.counts.scriptsCheckMjs = 2;
    writeFileSync(join(dir, "docs/docs-index.json"), JSON.stringify(di, null, 2), "utf8");
    const r = run();
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/check 脚本数.*不一致/);
  });
});
