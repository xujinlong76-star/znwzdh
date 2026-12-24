/**
 * 上游 NavSphere 的 next-auth 配置文件影子（ADR-0012 P3）。
 *
 * 本站认证已迁到 better-auth（宿主在 apps/api），`next-auth` 依赖已在
 * d901d5a8c 三处全清。上游 tarball 仍带 `auth.ts` / `config.ts` 两个
 * next-auth 实现文件，vendor-web 拷贝后会让生产构建的 TypeScript 检查
 * 因找不到 `next-auth` 模块而失败（DIY E2E 工作流即因此红）。
 *
 * 本文件以 overlay 影子覆盖上游同名文件：真正的认证端点是同目录的
 * `route.ts`（better-auth 透明转发），这里不提供任何实现。
 */
export {};
