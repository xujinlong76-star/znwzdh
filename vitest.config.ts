import { defineConfig, defaultExclude } from "vitest/config";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { computeWorkerBudget } from "./scripts/worker-budget.ts";

/**
 * overlay 自研前端的覆盖率文件集：apps/web-overlay/src 下的 .ts/.tsx
 * （排除 .d.ts 与测试文件，与 coverage.exclude 同口径），映射到镜像路径
 * apps/web/src/<rel>。镜像不存在的文件跳过（未 vendor 的本地检出）。
 * 枚举在配置加载时做：overlay 新增文件自动进统计，不需要改配置。
 */
function overlayCoverageFiles(): string[] {
  const overlaySrc = fileURLToPath(new URL("./apps/web-overlay/src", import.meta.url));
  const webSrc = fileURLToPath(new URL("./apps/web/src", import.meta.url));
  if (!existsSync(overlaySrc)) return [];
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(`${dir}/${e.name}`, r);
      else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") && !/\.test\.(ts|tsx)$/.test(e.name)) {
        if (existsSync(`${webSrc}/${r}`)) out.push(`apps/web/src/${r}`);
      }
    }
  };
  walk(overlaySrc, "");
  return out.sort();
}

// worker / 堆预算按机器实测算（提案 5）：写死常量在小内存机器上会把
// N 个 fork 的堆预算加总压垮机器，在多核大内存上又白白闲置。
// 计算规则与守卫测试见 scripts/worker-budget.ts / worker-budget.test.ts。
const budget = computeWorkerBudget(
  typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
  os.totalmem() / 1024 ** 3,
);

export default defineConfig({
  cacheDir: "./.cache/vite",
  resolve: {
    // apps/web 的库代码用 @/* 别名（见 apps/web/tsconfig.json 的 paths）。
    // 用正则精确匹配 "@/" 前缀，避免误伤 "@scope/pkg" 形式的依赖导入。
    alias: [
      {
        find: /^@\//,
        replacement: fileURLToPath(new URL("./apps/web/src", import.meta.url)).replace(/\\/g, "/") + "/",
      },
      // apps/web 是 vendored 底座，package.json 里没有 @navhub/core 依赖（历史上靠根
      // node_modules 偶然解析成功）。测试环境必须显式指向源码，否则 overlay 里
      // 「再导出 core 实现」的模块在这一层解析不到，等于逼着大家再复制一份。
      {
        find: /^@navhub\/core$/,
        replacement: fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)).replace(/\\/g, "/"),
      },
      // 2026-12-07 订正（SSRF-29）：2026-11-21 的「web 层 ssrf-guard 改为薄壳
      // re-export」已过期——web 层 ssrf-guard 现为独立实现（2026-11-22 起与 ai
      // 分离，见 ssrf-safefetch-guard.test.ts:55）。alias 仍保留：overlay 里
      // import '@navhub/ai/ssrf' 在测试期仍需它解析到源码（该包不在 workspace 内）。
      {
        find: /^@navhub\/ai\/ssrf$/,
        replacement: fileURLToPath(new URL("./packages/ai/src/ssrf.ts", import.meta.url)).replace(/\\/g, "/"),
      },
      {
        find: /^@navhub\/ai\/(.*)$/,
        replacement: fileURLToPath(new URL("./packages/ai/src/", import.meta.url)).replace(/\\/g, "/") + "$1",
      },
    ],
  },
  test: {
    // 注意：apps/web 整体是 vendored 的上游底座，默认排除。
    // 测试从 apps/web/test 运行（它是 vendor 从 apps/web-overlay/test 生成的镜像）：
    // overlay 目录没有自己的 node_modules（pnpm workspace 显式排除了它），
    // 直接跑 overlay/test 会因 react/next/lucide 等裸包解析失败而整套报错。
    // 代价：只改 overlay 测试时本地不会立刻生效——verify/pre-commit 的
    // check-web-overlay 会强制 overlay -> apps/web 同步，同步后再跑即生效。
    // apps/web/scripts/*.test.ts 是上游遗留、无人运行，继续排除。
    include: [
      "packages/**/test/**/*.test.ts",
      "apps/api/test/**/*.test.ts",
      "apps/mcp/test/**/*.test.ts",
      "apps/web/test/**/*.test.ts",
      "apps/web-overlay/scripts/**/*.test.ts",
      // 不收集 apps/web-overlay/test/**：overlay 目录没有自己的 node_modules
      // （pnpm workspace 显式排除），CI 全新检出里 next/react/lucide 一律解析失败
      // ——2026-10-27 CI run 40462721097 实测，8 个 overlay 测试整作业报错。
      // 它们的执行面是 vendor 出来的镜像 apps/web/test/**（逐字节同步），
      // 新增 overlay 测试必须同时提交镜像，否则 check-web-overlay 会拦下。
      // 仓库根 scripts/ 下的本地脚手架（vendor-web 的搬运逻辑等）也要有回归测试
      "scripts/**/*.test.ts",
      // 本地脚手架也用纯 .mjs 测试（如 scripts/test/*.test.mjs，无需 TS 编译）：
      "scripts/**/*.test.mjs",
    ],
    // 实网弱断言测试 video-live-harvest-check.test.ts 默认不进套件：它直接打
    // Dailymotion/TED/YouTube 真网，断言只有「有结果或有失败」，
    // 在默认套件里既慢又不稳定。手动触发：
    //   RUN_LIVE_HARVEST=1 pnpm vitest run apps/web/test/video-live-harvest-check.test.ts
    // scripts/adaptDramas.test.ts 是 node:test 风格（import test from 'node:test'），
    // vitest 不收集 node:test 的注册表：2026-11-30 实测 `pnpm vitest run
    // scripts/adaptDramas.test.ts` 报 "No test suite found in file"，0 tests、
    // suite FAIL；且 include 含 "scripts/**/*.test.ts"，不排除会让默认套件
    // 每次多一个失败文件。规范跑法是 node --test scripts/adaptDramas.test.ts
    // （Node 24 原生，14 组全绿），见该文件头注释。
    exclude:
      process.env.RUN_LIVE_HARVEST === "1"
        ? [...defaultExclude, "scripts/adaptDramas.test.ts"]
        : [
            ...defaultExclude,
            "apps/web/test/video-live-harvest-check.test.ts",
            "scripts/adaptDramas.test.ts",
          ],
    environment: "node",
    // next-auth 的 ESM 构建以无扩展名方式 import "next/server"，被外部化时
    // Node ESM 解析器找不到该子路径（auth-session-endpoint 契约测试实测
    // Cannot find module 'next/server'）。内联 next-auth/@auth/core 让 Vite
    // 解析这条导入；mock 型测试（auth-adapter-p1）不受影响，vi.mock 仍优先。
    server: {
      deps: {
        inline: [/next-auth/, /@auth\/core/],
      },
    },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: "forks",
    // 上限 3 是稳定红线（docs/NEXT-STEPS-PLAN D2），自适应只向下收缩：
    // 小内存机器自动降到 2/1，避免 fork 数 × 堆预算超过物理内存。
    maxWorkers: budget.workers,
    // isolate:false 经两轮深研后维持关闭（2026-10-25）：
    //  - 收益实测 457s→149s，但跨文件污染源不止两处——vi.mock 的模块缓存与
    //    process.env 改动按 worker 持久，失败组合随 worker 调度随机，无法稳定收敛；
    //  - 已对全部 vi.mock 使用文件补 afterAll(vi.resetModules) 卫生（11 文件），
    //    两处显式 env 改动补复位——这些修复无论隔离与否都正确，予以保留；
    //  - 若未来要重启此优化：先建「vi.mock/env 改动必须 afterAll 清理」的
    //    lint 规则，再按 worker 分组灰度。详见 docs/NEXT-STEPS-PLAN D2。
    execArgv: [`--max-old-space-size=${budget.heapMB}`],
    coverage: {
      // 覆盖率统计本仓库自己维护的源码：后端与核心包 + overlay 自研前端。
      // apps/web 的上游底座文件不纳入（稀释数字且无意义），但 overlay 覆写
      // 的自研文件（apps/web/src 中与 apps/web-overlay/src 同相对路径者）
      // 必须纳入——2026-12-03 深度研究实测：1,168 个自研前端文件此前完全
      // 没有覆盖率数字，哪个组件零覆盖无从知道。做法：配置加载时枚举
      // overlay 文件集，映射到镜像路径逐个列进 include（apps/web/src/<rel>），
      // 上游文件不进 include，check-coverage 的 web 区域即 overlay 口径。
      // 镜像缺失（未跑 vendor/mirror）的文件跳过，避免 include 指向不存在
      // 的路径；CI coverage 作业先跑 vendor-web，镜像必齐。
      provider: "v8",
      include: [
        "apps/api/src/**",
        "packages/*/src/**",
        ...overlayCoverageFiles(),
      ],
      exclude: ["**/*.d.ts", "**/*.test.ts", "**/node_modules/**"],
      // reporter 组合：
      // - text          : 终端可读摘要（跑完立刻能看）
      // - json-summary  : coverage-summary.json，只有 total + 每文件汇总（脚本读取它）
      // - json          : coverage-final.json，逐行明细，供后续做「零覆盖文件」下钻
      reporter: ["text", "json-summary", "json"],
      // reportOnFailure:true：vitest 默认 reportOnFailure:false，任一测试失败
      // 即不写任何覆盖率报告 → CI coverage job 的失败链变成「测试步 exit 1 →
      // 无产物 → 阈值判定步 exit 2」，阈值脚本连数都读不到（U-15「无产物」红灯）。
      // 设为 true 后即使测试失败也会写出 coverage-summary.json，阈值判定才能
      // 给出真实的 exit 1（未达标）而非 exit 2（无产物），失败原因不再被掩盖。
      reportOnFailure: true,
      // 产物统一落在仓库根 coverage/（已 gitignore）。
      // scripts/check-coverage.mjs 里的 COVERAGE_DIR 常量必须与此保持一致。
      reportsDirectory: "./coverage",
      // 关掉 vitest 自带的产物清理：它会在收尾时整体删除 coverage/.tmp（几百个文件），
      // 被本机的批量删除护栏拦下 → 抛错 → `reportsDirectory` 里只剩半成品，
      // coverage-summary.json 根本没写出来，脚本读到的就是空。
      // 不清理只是留下 .tmp 与上一轮的残留，两者都在被 gitignore 的 coverage/ 内，无副作用。
      clean: false,
      cleanAfterRun: false,
    },
  },
});
