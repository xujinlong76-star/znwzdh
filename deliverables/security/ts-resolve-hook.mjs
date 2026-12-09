// 沙盒专用解析钩子（deliverables/security/**，不进源码/提交树）。
// 背景：esbuild 服务必须以管道 spawn 子进程，DSH 沙盒下必 EPERM；改用 Vitest
// 原生模块运行器后，Node ESM 不补全无扩展名相对导入（Vite 平时会补 .ts）。
// 这里只在 nextResolve 失败时按 .ts/.tsx/.mts/.js、/index.ts 顺序重试，
// 不改变任何模块内容或测试断言。
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (!specifier.startsWith(".") && !specifier.startsWith("/")) throw err;
      for (const suffix of [".ts", ".tsx", ".mts", ".js", "/index.ts"]) {
        try {
          return nextResolve(specifier + suffix, context);
        } catch {
          // 继续尝试下一个后缀
        }
      }
      throw err;
    }
  },
});
