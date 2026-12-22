/**
 * 恢复 staging 目录的唯一解析点。
 *
 * 请求侧（`POST /api/backup/restore/async`）把规范化计划落盘，任务侧
 * （`runBackupRestore`）再读回来。两侧必须解析到**同一个目录**，否则白名单
 * 校验会在合法路径上误伤；读写各自 `resolve(process.env...)` 就迟早漂移。
 *
 * 为什么任务侧也要校验而不只在端点校验：`POST /api/jobs` 能直接入队
 * `backup_restore` 并自带 `stagingPath`，端点生成路径不代表所有路径都可信。
 * 任务侧是唯一消费者，把「只读 staging 目录内的文件」放在这里，等于给这条
 * 契约一个不可绕过的边界——任何入队来源（端点、运维脚本、将来的调度器）
 * 都受同一条约束。
 */
import { open } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

/**
 * staging 文件的读取上限。
 *
 * 端点自己的 body limit 是 16MB（5 万站点约 9.3MB），正常 staging 远小于此；
 * 任务侧读取前先看大小，挡的是「路径指到了别的大文件」——那种情况会先把
 * 整个文件读进内存才在 JSON.parse 失败，等于一次自伤的 OOM。
 */
export const RESTORE_STAGING_MAX_BYTES = 64 * 1024 * 1024;

/** staging 目录；每次调用时读 env，测试可以在启动后改写 */
export function restoreStagingDir(): string {
  return resolve(process.env.NAVHUB_RESTORE_STAGING_DIR || "data/restore-staging");
}

/**
 * 校验并归一化 staging 路径，返回可直接 `readFile` 的绝对路径。
 *
 * 拒绝：目录本身、目录之外的路径、跨盘符路径（`relative` 会返回绝对路径）。
 * 目录内的符号链接不在防护范围（能在 staging 目录里造链接的主体，已经能直接
 * 改库）；这里挡的是「把任意 JSON 文件当恢复计划读」这一类越界。
 */
export function assertRestoreStagingPath(raw: string, dir = restoreStagingDir()): string {
  const base = resolve(dir);
  const path = resolve(raw);
  const rel = relative(base, path);
  const escapes = !rel || isAbsolute(rel) || rel.split(/[\\/]/)[0] === "..";
  if (escapes) {
    throw new Error(`backup_restore 的 stagingPath 必须位于 staging 目录内：${base}${sep}`);
  }
  return path;
}

/**
 * 同一文件句柄上 fstat + 限长读并解析 staging 计划（CodeQL file-system-race）：
 * stat(路径) 后 readFile(路径)，两次按路径访问之间文件可被换大，尺寸上限
 * 形同虚设。句柄打开后路径再被替换也不影响已打开的文件；且最多只读
 * 上限+1 字节，超限在读入内存前就判定。
 *
 * 超限是明确的拒绝原因，原样抛出不包装；其余失败（文件不在 = 已被处理过
 * 或过期清理）包装成明确失败，不要当成功（否则 status 会谎报完成）。
 * 自 jobs.ts 抽出（巨石冻结 2818 行止血），语义与原文逐字一致。
 */
export async function readRestoreStagingPlan<T>(stagingFile: string): Promise<T> {
  try {
    const handle = await open(stagingFile, "r");
    try {
      const stagingInfo = await handle.stat();
      if (stagingInfo.size > RESTORE_STAGING_MAX_BYTES) {
        throw new Error(
          `backup_restore staging 文件超过上限（${stagingInfo.size} > ${RESTORE_STAGING_MAX_BYTES} 字节），拒绝读取`,
        );
      }
      const buf = Buffer.alloc(RESTORE_STAGING_MAX_BYTES + 1);
      let total = 0;
      while (total < buf.length) {
        const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total > RESTORE_STAGING_MAX_BYTES) {
        throw new Error(
          `backup_restore staging 文件超过上限（> ${RESTORE_STAGING_MAX_BYTES} 字节），拒绝读取`,
        );
      }
      return JSON.parse(buf.subarray(0, total).toString("utf8")) as T;
    } finally {
      await handle.close();
    }
  } catch (err) {
    // 超限是明确的拒绝原因，不包装成「文件已被清理」
    if (err instanceof Error && err.message.includes("超过上限")) throw err;
    throw new Error("读取恢复 staging 失败（可能已被处理或过期）：" + String((err as Error)?.message ?? "unknown"));
  }
}
