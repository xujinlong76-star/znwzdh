import { defineConfig } from "vitest/config";

// 脚手架（untracked，不进 commit）：docs/wiki-truth.test.ts 在仓库根 vitest.config.ts
// 的 include 之外（该配置只收 packages/apps/scripts），单守卫文件需要自己的配置。
export default defineConfig({
  test: {
    include: ["docs/**/*.test.ts"],
    environment: "node",
  },
});
