// 沙盒专用 vitest 配置（仅落在 deliverables/security/**，不进源码、不进提交树）：
// 根 config 固定 pool:"forks" + execArgv:["--max-old-space-size=4096"]，
// 在 DSH 沙盒里分别触发 spawn EPERM 与 ERR_WORKER_INVALID_EXEC_ARGV；
// 这里仅把 worker 载体改为 worker_threads 并清空 execArgv，其余测试语义（include/
// alias/timeout/coverage 等）原样继承根配置，不做任何断言或代码改动。
import base from "../../vitest.config.ts";

const inherited = base as Record<string, any>;

export default {
  ...inherited,
  // Vite 7 在 Windows 上首次 realpath 会 exec("net use") 探测网络盘（config.js
  // optimizeSafeRealPathSync），沙盒下 spawn EPERM 会打断收集；preserveSymlinks
  // 让 getRealPath 跳过 safeRealpathSync，只影响路径归一化，不改变测试断言。
  resolve: {
    ...inherited.resolve,
    preserveSymlinks: true,
  },
  test: {
    ...inherited.test,
    pool: "threads",
    execArgv: [],
    // esbuild 服务用管道 spawn 子进程，沙盒必 EPERM；改用 Vitest 原生模块运行器
    // （Node 24 stripTypeScriptTypes），测试文件与 ssrf-guard 只依赖 node: 内置模块，
    // 无需 @/ 或 @navhub/* 别名。
    experimental: {
      ...inherited.test?.experimental,
      viteModuleRunner: false,
    },
  },
};
