/**
 * 分页段解析（纯函数，分页页与 proxy 存在性闸共用）。
 *
 * 仅接受正整数的规范拼写：`/p/01`、`/p/0`、`/p/2%20` 这类形态一律
 * 返回 null（调用方 404）——它们和 `/p/1` 是同一内容的拼写变体，
 * 接受就等于自己造重复页。不做 trim：proxy 闸看到编码形态 "2%20"、
 * 页面层看到 Next 解码后的 "2 "，两层必须同判 null，trim 会让页面层
 * 独自放行重复拼写。
 */
export function parsePageSegment(raw: string | undefined): number | null {
  const value = raw ?? ''
  if (!/^[1-9][0-9]*$/.test(value)) return null
  const n = Number.parseInt(value, 10)
  return Number.isSafeInteger(n) ? n : null
}
