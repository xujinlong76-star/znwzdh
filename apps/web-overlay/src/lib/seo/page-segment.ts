/**
 * 分页段解析（纯函数，分页页与 proxy 存在性闸共用）。
 *
 * 仅接受正整数的规范拼写：`/p/01`、`/p/0`、`/p/2%20` 这类形态一律
 * 返回 null（调用方 404）——它们和 `/p/1` 是同一内容的拼写变体，
 * 接受就等于自己造重复页。
 */
export function parsePageSegment(raw: string | undefined): number | null {
  const value = (raw ?? '').trim()
  if (!/^[1-9][0-9]*$/.test(value)) return null
  const n = Number.parseInt(value, 10)
  return Number.isSafeInteger(n) ? n : null
}
