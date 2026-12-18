/**
 * IndexNow key 文件（固定路径形态）：`GET /indexnow-key.txt` 返回 key 本身。
 *
 * IndexNow 的校验有两种找 key 的方式：默认去站点根找 `/{key}.txt`（该路径
 * 由 next.config.js 的 rewrites 在**构建期**读 NAVHUB_INDEXNOW_KEY 生成，
 * Docker 部署需把 key 作为 build-arg 注入）；或按提交时声明的 `keyLocation`
 * 来找——本路由就是给 keyLocation 用的**运行时**形态，不依赖重新构建，
 * 改 env 重启即生效。提交脚本 scripts/indexnow-submit.mjs 恒带 keyLocation
 * 指向这里。
 *
 * 未配置或格式非法时返回 404，绝不输出假 key：拿着假 key 去提交只会让
 * 引擎把整站标记为校验失败。key 的格式按 IndexNow 规范：8–128 位
 * 十六进制或字母数字与连字符。
 */
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/

/**
 * 读取环境变量里的 IndexNow 密钥并校验格式。
 *
 * @returns 合法密钥，缺失或格式不对返回 null
 */
export function readIndexNowKey(): string | null {
  // 与推送端（video-seo.ts / seo-index 路由 / scripts/indexnow.mjs）同口径：
  // NAVHUB_INDEXNOW_KEY 优先，兼容别名 INDEXNOW_KEY 回退。只配别名时推送端
  // 有 key 而本路由 404，会让引擎校验失败、整批提交被 403。
  for (const raw of [process.env.NAVHUB_INDEXNOW_KEY, process.env.INDEXNOW_KEY]) {
    const key = raw?.trim()
    if (key && KEY_PATTERN.test(key)) return key
  }
  return null
}

/**
 * 输出 IndexNow 密钥文本（供搜索引擎验证）。
 *
 * @returns 密钥纯文本；未配置返回 404
 */
export async function GET() {
  const key = readIndexNowKey()
  if (!key) {
    return new Response('indexnow key not configured', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  return new Response(key, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  })
}
