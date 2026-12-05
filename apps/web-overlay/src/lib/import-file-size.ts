/**
 * R104：客户端文件导入的读前大小守卫（2026-12-05 二轮审计）。
 *
 * 各导入入口此前都是“先 `readAsText` 读完整文件、解析后才触上限”：
 * DIY 配置 5MB 上限在读完后才判、书签 5000 条在读完后才生效、字幕 2000 条
 * 在入库时才截断、备份 JSON 靠服务端 4MB bodyLimit——用户误选数百 MB 文件时，
 * 标签页在解析前就被整文件读入内存，可能卡死/崩溃（仅 self-DoS，不影响服务端）。
 * 做法：每个入口在 `readAsText` / `file.text()` 之前先判 `file.size`，
 * 超过 5MB 直接提示拒绝，不读文件。5MB 与各导入已有的后置上限对齐
 * （DIY 配置的后置上限本身就是 5MB；其余入口的后置上限是条数/服务端 4MB，
 * 5MB 读前门槛只拦“明显误选的大文件”，不改变正常导入行为）。
 * 服务端上限（U6 的 4MB bodyLimit 等）不受影响，仍独立生效。
 */
export const MAX_CLIENT_IMPORT_BYTES = 5 * 1024 * 1024

/**
 * 文件过大时返回可直接展示的拒绝文案，否则返回 null。
 * 调用方必须在 `readAsText(file)` / `file.text()` 之前调用，返回非 null 即
 * 展示文案并直接 return，绝不能继续读文件。
 */
export function importFileSizeError(
  file: { readonly size: number },
  maxBytes: number = MAX_CLIENT_IMPORT_BYTES,
): string | null {
  if (!Number.isFinite(file.size) || file.size < 0) return null
  if (file.size <= maxBytes) return null
  return `文件过大（${(file.size / 1024 / 1024).toFixed(1)} MB），超过 ${maxBytes / 1024 / 1024} MB 上限，请选择更小的文件`
}
