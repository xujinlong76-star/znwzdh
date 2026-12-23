/**
 * 启动分段计时（API 冷启动异步修复，2026-12-23）。
 *
 * 背景：生产 both 部署三次死于 api readiness 回滚，冷启动各段耗时此前
 * 无统一日志、无法定位慢段。统一 `[navhub-boot] <段> <ms>ms` 一行一段，
 * 只打段名与耗时，不含密钥/连接串/路径。
 */
export const BOOT_STAGES = [
  "open-db",
  "sites-vector",
  "plugins-vector",
  "fts",
  "linucb",
  "refresh-llm",
  "create-context",
  "build-server",
  "audit",
  "taps",
  "seed",
  "listen",
  "post-listen",
] as const;

export type BootStage = (typeof BOOT_STAGES)[number];

/** 打印一段启动耗时。startedAt 为该段开始时的 Date.now()。 */
export function bootLog(
  stage: BootStage,
  startedAt: number,
  log: (line: string) => void = (line) => console.info(line),
): void {
  log(`[navhub-boot] ${stage} ${Math.max(0, Date.now() - startedAt)}ms`);
}
