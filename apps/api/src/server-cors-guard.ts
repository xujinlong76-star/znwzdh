// 自 server.ts 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
/**
 * R31：生产 CORS 只列站点源，禁止 *（* 时浏览器本就禁凭据，且等于向任意
 * 来源开放跨域读；config.ts 只警告，这里在装配期直接拒绝启动）。
 */
export function assertProductionCors(
  corsOrigins: readonly string[],
  nodeEnv: string = process.env.NODE_ENV ?? "",
): void {
  if (nodeEnv === "production" && corsOrigins.includes("*")) {
    throw new Error(
      "生产环境 NAVHUB_CORS_ORIGINS 不得为 *：请显式列出站点源（例如 NAVHUB_CORS_ORIGINS=https://nav.example.com），" +
        "浏览器侧调用一律走 Next.js BFF 同源代理，不直连 :8787。",
    );
  }
}
