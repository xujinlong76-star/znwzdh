// 探针专用配置：仅把 include 收窄到 deliverables/security 下的行为探针，
// 其余（threads / 空 execArgv / 原生模块运行器 / preserveSymlinks）继承
// vitest.sandbox.config.mts，测试语义与业务断言不受影响。
import sandbox from "./vitest.sandbox.config.mts";

const inherited = sandbox as Record<string, any>;

export default {
  ...inherited,
  test: {
    ...inherited.test,
    include: ["deliverables/security/**/*.test.ts"],
  },
};
