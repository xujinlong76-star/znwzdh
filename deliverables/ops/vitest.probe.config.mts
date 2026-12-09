// vi.mock 探针配置：验证 Node 原生运行器（viteModuleRunner=false）下 vi.mock 是否生效。
// 仅落在 deliverables/ops/**，不涉及业务源码。
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { preserveSymlinks: true },
  test: {
    include: [
      "deliverables/ops/vi-mock-probe.test.ts",
      "deliverables/ops/reset-modules-probe.test.ts",
    ],
    environment: "node",
    pool: "threads",
    execArgv: [],
  },
});
