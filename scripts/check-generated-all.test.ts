/**
 * 生成链聚合分类单测（副本治理 1203）。
 *
 * 背景：新 worktree 未 vendor/install 时聚合入口 3/4 红且全是环境噪声，
 * 真实漂移混在里面不易分辨。本组用例钉住「未装配 / 未生成 / 漂移」三态
 * 区分与聚合退出码口径；真实状态回放（未装配 worktree、vendor 后、
 * 人为漂移、删生成物）在提交说明里留实跑证据。
 */
import { describe, expect, it } from "vitest";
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
