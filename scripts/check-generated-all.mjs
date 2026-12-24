#!/usr/bin/env node
/**
 * 生成/镜像链**聚合校验入口**（一条命令覆盖 6 条链）。
 *
 * 为什么需要：本仓有 6 条「生成物必须与源同源」的链，各自有 --check，但没有统一入口——
 * 漏跑任意一条都会出现「本地绿、镜像红」或反向静默分叉：
 *   1. core 镜像      core 纯算法 → 前端运行时副本（sync-core-mirrors --check）
 *   2. 路由策略       路由声明 → hub-route-policy（gen-hub-route-policy --check）
 *   3. REST 契约      后端路由 → rest-contracts.generated（generate-rest-contract-types --check）
 *   4. overlay→web    前端事实源 → 构建目录镜像（check-web-overlay）
 *   5. 同构副本       vendored 清单登记的三处副本（sync-vendored --check）
 *   6. 插件清单       core 插件契约 → overlay/web 运行时镜像（sync-manifest-parity --check）
 *
 * 状态口径（2026-12-03 副本治理：区分「未装配」与「漂移」）：
 *   新 worktree 在 vendor+install 之前跑本脚本必然全红，红的信号被环境噪声
 *   淹没，真实漂移混在里面不易分辨。每条链因此先探测装配状态，再分类：
 *   - ok               已装配且与源一致
 *   - drift            已装配但生成物与源不一致（真红，须重生成）
 *   - missing-generated 已装配但生成物缺失/从未生成（真红，须先生成）
 *   - unassembled      前置装配未完成（web 未 vendor / 依赖未装）：该链
 *                      无法判定，报装配命令；本地不判红，CI/--strict 下判红
 *                      （CI 必须已装配，探测说未装配 = CI 装配坏了）
 *   - crashed          校验脚本异常退出（真红）
 *   未装配时能查的腿照查：core 镜像在 web 未 vendor 时仍查 core↔overlay 腿，
 *   overlay 腿漂移照样判 drift，不让「未装配」成为藏漂移的借口。
 *
 * 用法：
 *   node scripts/check-generated-all.mjs          # 全部校验（CI / 提交前）
 *   node scripts/check-generated-all.mjs --json   # 机器可读结果（给门禁聚合用）
 *   node scripts/check-generated-all.mjs --strict # 未装配也判红（CI 自动启用）
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const HUB_POLICY_GENERATED = "apps/web-overlay/src/lib/hub-route-policy.generated.ts";
export const REST_CONTRACTS_GENERATED = "apps/web-overlay/src/lib/rest-contracts.generated.ts";

/** apps/web/src 文件数超过此阈值视为已 vendor（未 vendor 时仅 git 跟踪的约 16 个文件） */
export const VENDORED_FILE_THRESHOLD = 300;

const ASSEMBLE_WEB = "node scripts/vendor-web.mjs（随后 pnpm mirror:web）";
const ASSEMBLE_DEPS = "pnpm install --frozen-lockfile";

export const CHAINS = [
  {
    id: "core-mirrors",
    name: "core 镜像（core → 前端运行时副本）",
    fix: "node scripts/sync-core-mirrors.mjs",
    args: ["scripts/sync-core-mirrors.mjs", "--check"],
    // web 未 vendor 时改查 overlay 腿（core↔overlay 都是入库文件，未装配也能判）
    unassembledArgs: ["scripts/check-core-mirrors.mjs", "--working-tree"],
    needs: "web",
  },
  {
    id: "hub-route-policy",
    name: "路由策略（hub-route-policy）",
    fix: "node scripts/gen-hub-route-policy.mjs",
    args: ["scripts/gen-hub-route-policy.mjs", "--check"],
    generated: HUB_POLICY_GENERATED,
    needs: null,
  },
  {
    id: "rest-contracts",
    name: "REST 契约（rest-contracts.generated）",
    fix: "node --experimental-strip-types scripts/generate-rest-contract-types.mjs",
    args: ["scripts/generate-rest-contract-types.mjs", "--check"],
    generated: REST_CONTRACTS_GENERATED,
    needs: "deps",
  },
  {
    id: "web-overlay-mirror",
    name: "overlay → apps/web 镜像",
    fix: "node scripts/generate-web-mirror.mjs",
    args: ["scripts/check-web-overlay.mjs"],
    needs: "web",
  },
  {
    id: "vendored",
    name: "同构副本（vendored 清单）",
    fix: "node scripts/sync-vendored.mjs --write",
    args: ["scripts/sync-vendored.mjs", "--check"],
    needs: null,
  },
  {
    id: "manifest-parity",
    name: "插件清单（plugin-manifest 镜像）",
    fix: "node scripts/sync-manifest-parity.mjs",
    args: ["scripts/sync-manifest-parity.mjs", "--check"],
    generated: "apps/web-overlay/src/lib/plugins/plugin-manifest.ts",
    needs: null,
  },
];

/**
 * 纯函数：由文件系统事实推断装配状态。
 * @param {{webSrcFileCount:number, zodInstalled:boolean}} facts
 */
export function probeAssembly(facts) {
  return {
    webVendored: facts.webSrcFileCount > VENDORED_FILE_THRESHOLD,
    depsInstalled: facts.zodInstalled,
  };
}

/**
 * 纯函数：一条链的分类。
 * @param {object} chain CHAINS 条目
 * @param {{webVendored:boolean, depsInstalled:boolean}} probe
 * @param {{generatedExists:boolean, status:number|null, output:string}} run
 *   generatedExists 仅对带 generated 的链有意义；status 为子进程退出码
 *   （未运行为 null）；output 为子进程合并输出（分类漂移/缺失用）。
 * @returns {{status:string, detail:string, assemble?:string}}
 */
export function classifyChain(chain, probe, run) {
  const unassembled = (detail, assemble) => ({ status: "unassembled", detail, assemble });

  if (chain.needs === "deps" && !probe.depsInstalled) {
    return unassembled("依赖未安装，无法加载契约源码判定", ASSEMBLE_DEPS);
  }
  if (chain.needs === "web" && !probe.webVendored && !chain.unassembledArgs) {
    return unassembled("apps/web 未 vendor，镜像树不存在", ASSEMBLE_WEB);
  }
  if (chain.generated && !run.generatedExists) {
    return { status: "missing-generated", detail: `生成物不存在（从未生成或被删）：${chain.generated}` };
  }
  if (run.status === null) {
    return { status: "crashed", detail: "校验脚本未运行（内部错误）" };
  }
  if (run.status === 2) {
    // 约定：退出码 2 = 跑不起来（如缺依赖），不是漂移证据
    return unassembled("校验脚本报告跑不起来（退出码 2）", chain.needs === "deps" ? ASSEMBLE_DEPS : ASSEMBLE_WEB);
  }
  if (run.status === 0) {
    return chain.needs === "web" && !probe.webVendored
      ? { status: "ok", detail: "core↔overlay 腿一致（web 腿未装配，未查）", assemble: ASSEMBLE_WEB }
      : { status: "ok", detail: "与源一致" };
  }
  // 非 0：从输出区分「生成物缺失」与「内容漂移」
  if (chain.id === "web-overlay-mirror") {
    const m = /(\d+) 个漂移，(\d+) 个缺失/.exec(run.output);
    if (m) {
      const drifted = Number(m[1]);
      const missing = Number(m[2]);
      if (drifted > 0) return { status: "drift", detail: `${drifted} 个文件内容漂移，${missing} 个缺失` };
      return { status: "missing-generated", detail: `镜像未生成：${missing} 个文件缺失（0 漂移）` };
    }
  }
  if (/缺失|不存在/.test(run.output) && !/不一致|不同源|漂移/.test(run.output)) {
    return { status: "missing-generated", detail: "生成物缺失（见上方逐条输出）" };
  }
  return { status: "drift", detail: "生成物与源不一致（见上方逐条输出）" };
}

/** 纯函数：聚合退出码。未装配仅在 strict（CI）下判红。 */
export function aggregateExitCode(results, { strict }) {
  const hardFail = results.some((r) => ["drift", "missing-generated", "crashed"].includes(r.status));
  if (hardFail) return 1;
  if (strict && results.some((r) => r.status === "unassembled")) return 1;
  return 0;
}

function countFiles(dir) {
  let n = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else n++;
    }
  };
  try {
    walk(dir);
  } catch {
    return 0;
  }
  return n;
}

function gatherFacts() {
  return {
    webSrcFileCount: countFiles(join(ROOT, "apps/web/src")),
    zodInstalled:
      existsSync(join(ROOT, "packages/core/node_modules/zod/package.json")) ||
      existsSync(join(ROOT, "node_modules/zod/package.json")),
  };
}

function main(argv) {
  const asJson = argv.includes("--json");
  const strict = argv.includes("--strict") || process.env.CI === "true";
  const probe = probeAssembly(gatherFacts());

  const results = [];
  for (const chain of CHAINS) {
    const generatedExists = chain.generated ? existsSync(join(ROOT, chain.generated)) : true;
    const skipRun =
      (chain.needs === "deps" && !probe.depsInstalled) ||
      (chain.needs === "web" && !probe.webVendored && !chain.unassembledArgs) ||
      (chain.generated && !generatedExists);
    let run = { generatedExists, status: null, output: "" };
    if (!skipRun) {
      const args = chain.needs === "web" && !probe.webVendored ? chain.unassembledArgs : chain.args;
      const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
      run = { generatedExists, status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
      if (!asJson && run.output) process.stdout.write(run.output.endsWith("\n") ? run.output : `${run.output}\n`);
    }
    const verdict = classifyChain(chain, probe, run);
    const result = { id: chain.id, name: chain.name, ok: verdict.status === "ok", fix: chain.fix, ...verdict };
    results.push(result);
    if (!asJson) {
      const mark = { ok: "✓", drift: "✗ 漂移", "missing-generated": "✗ 未生成", unassembled: "○ 未装配", crashed: "✗ 异常" }[verdict.status];
      console.log(`${mark} ${chain.name}：${verdict.detail}`);
      if (verdict.status === "unassembled") console.log(`    装配：${verdict.assemble}`);
      else if (verdict.status !== "ok") console.log(`    修复：${chain.fix}`);
      else if (verdict.assemble) console.log(`    注：web 腿待装配后复查：${verdict.assemble}`);
    }
  }

  const exitCode = aggregateExitCode(results, { strict });
  if (asJson) {
    console.log(JSON.stringify({ ok: exitCode === 0, strict, probe, results }, null, 2));
  } else {
    const counts = {};
    for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const summary = Object.entries(counts)
      .map(([s, n]) => `${s} ${n}`)
      .join("，");
    console.log(
      exitCode === 0
        ? `\n生成链校验通过（${summary}）${counts.unassembled ? "；未装配链已跳过，装配后须复跑" : ""}。`
        : `\n生成链校验失败（${summary}）：${results.filter((r) => r.status !== "ok").map((r) => r.id).join(", ")}`,
    );
  }
  return exitCode;
}

const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
