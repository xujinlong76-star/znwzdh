// API 域测试专用 vitest 配置（仅落 deliverables/ops/**，不进源码、不进提交树）：
// 本沙箱禁子进程管道（esbuild spawn EPERM、Vite Windows net-use 探测 EPERM）。
// 这里保持 Vite 模块运行器开启（保留 vi.mock 语义，hotlist-refresh-task 等依赖它），
// 仅用 preserveSymlinks 跳过 Vite 的 optimizeSafeRealPathSync（net use 探测），
// worker 载体改 worker_threads、清空 execArgv（worker_threads 不收 --max-old-space-size）。
// 配合 CLI 的 --configLoader native 绕开 esbuild 打包配置。其余（include/alias/timeout/
// coverage）原样继承根配置，不改任何断言或业务源码。
import base from "../../vitest.config.ts";

const inherited = base as Record<string, any>;

export default {
  ...inherited,
  resolve: {
    ...inherited.resolve,
    preserveSymlinks: true,
  },
  test: {
    ...inherited.test,
    pool: "threads",
    execArgv: [],
  },
};
