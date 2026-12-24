// 临时定向配置（实验用，不入库）：本地验证 apps/web-overlay/test 下
// favorites-sync-adapter.test.ts。根 config 的 include 不含 overlay/test
// （overlay 无 node_modules，执行面是 vendor 镜像 apps/web/test），而镜像
// 对本测试文件不存在（apps/web 无 favorites-sync-adapter 源），故用本临时
// config 定向跑，建模根 config 的 resolve.alias + environment。
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  cacheDir: "./.cache/vite-tmp",
  resolve: {
    alias: [
      {
        find: /^@\//,
        replacement: fileURLToPath(new URL("./apps/web/src", import.meta.url)).replace(/\\/g, "/") + "/",
      },
      {
        find: /^@navhub\/core$/,
        replacement: fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)).replace(/\\/g, "/"),
      },
    ],
  },
  test: {
    include: ["apps/web-overlay/test/favorites-sync-adapter.test.ts"],
    environment: "node",
    pool: "forks",
    server: {
      deps: {
        inline: [/next-auth/, /@auth\/core/],
      },
    },
  },
});
