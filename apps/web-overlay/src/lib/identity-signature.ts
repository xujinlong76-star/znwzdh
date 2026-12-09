/**
 * 代理侧：为终端用户身份附加 HMAC 签名。
 *
 * 对应中枢的 `apps/api/src/identity-signature.ts`。身份（`userId` / `anonId`）
 * 此前是纯字符串、可任意自称，中枢配置 `NAVHUB_IDENTITY_SECRET` 后会要求
 * `x-navhub-identity-signature = HMAC-SHA256(secret, identity)`；本模块负责在
 * 转发前算好这个头。
 *
 * 三条必须与中枢严格对齐的规则（对不上就会出现「签名了但校验不过」的 401）：
 *  1. 取值优先级：query.userId → query.anonId → JSON body.userId → body.anonId
 *     （中枢 `identityOf` 的顺序：Header → Query → Body；身份头不在代理的转发白名单里，
 *      所以中枢实际只会看到 Query/Body，这里按同一顺序取值即可）
 *  2. 截断规则：中枢取到后 `slice(0, 64)`
 *  3. 编码：HMAC-SHA256 输出小写 hex
 *
 * 未配置密钥时返回 null，代理不加任何头，中枢也不校验 —— 行为与历史版本一致。
 */

export function hubIdentitySecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const secret = env.NAVHUB_IDENTITY_SECRET
  return secret && secret.length > 0 ? secret : null
}

/** 与中枢 identityOf 对齐地从请求中取出待签名身份（无身份返回 null） */
export function identityFromRequest(
  url: URL,
  rawBody?: string,
  headers?: Headers | Record<string, string | null | undefined>,
): string | null {
  // 与中枢 identityOf 同序：Header 优先，其次 Query，最后 Body
  const getHeader = (name: string): string | null => {
    if (!headers) return null
    if (typeof (headers as Headers).get === 'function') return (headers as Headers).get(name)
    const record = headers as Record<string, string | null | undefined>
    return record[name] ?? record[name.toLowerCase()] ?? null
  }
  const fromHeader =
    getHeader('x-navhub-user-id') ??
    getHeader('x-user-id') ??
    getHeader('x-navhub-anon-id') ??
    getHeader('x-anon-id')
  if (fromHeader) return fromHeader.slice(0, 64)

  // identity 是插件域的用户身份字段，必须与中枢 identityOf 同序纳入签名，
  // 否则「只带 identity」的请求能绕过 HMAC 冒充任意用户（安装/评价/上架）。
  const fromQuery =
    url.searchParams.get('userId') ??
    url.searchParams.get('anonId') ??
    url.searchParams.get('identity')
  if (fromQuery) return fromQuery.slice(0, 64)

  if (!rawBody) return null
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown> | null
    const v = parsed?.userId ?? parsed?.anonId ?? parsed?.identity
    return typeof v === 'string' && v ? v.slice(0, 64) : null
  } catch {
    // 非 JSON body（表单/纯文本）：没有可签的身份
    return null
  }
}

/**
 * HMAC-SHA256(secret, identity) → 小写 hex。
 *
 * 用 Web Crypto 而不是 `node:crypto`：同样的代码在 Node 与 edge 运行时都能跑，
 * 不给「哪天这个路由被改成 edge」埋雷。
 */
export async function signIdentity(secret: string, identity: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(identity))
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * v2 待签载荷。与中枢 `identitySignaturePayload`（apps/api/src/identity-signature.ts）
 * **逐字节一致**：JSON 数组序列化，避免 `identity|ts|nonce` 拼接在身份含分隔符时产生歧义。
 */
export function identitySignaturePayload(identity: string, ts: number, nonce: string): string {
  return JSON.stringify([identity, ts, nonce])
}

/** HMAC-SHA256(secret, JSON([identity, ts, nonce])) → 小写 hex */
export async function signIdentityV2(
  secret: string,
  identity: string,
  ts: number,
  nonce: string,
): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(identitySignaturePayload(identity, ts, nonce)))
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 生成身份签名 v3 待签载荷：身份、时间戳、随机数与用途按固定顺序拼成 JSON 数组。
 * @param identity 身份标识
 * @param ts 时间戳
 * @param nonce 随机数
 * @param purpose 用途（登录用户或匿名）
 * @returns 待签名的载荷字符串
 */
export function identitySignaturePayloadV3(
  identity: string,
  ts: number,
  nonce: string,
  purpose: 'user' | 'anon',
): string {
  return JSON.stringify([identity, ts, nonce, purpose])
}

/**
 * 计算身份签名 v3：HMAC-SHA256 签名，返回小写十六进制。
 * @param secret 签名密钥
 * @param identity 身份标识
 * @param ts 时间戳
 * @param nonce 随机数
 * @param purpose 用途（登录用户或匿名）
 * @returns 十六进制签名
 */
export async function signIdentityV3(
  secret: string,
  identity: string,
  ts: number,
  nonce: string,
  purpose: 'user' | 'anon',
): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, enc.encode(identitySignaturePayloadV3(identity, ts, nonce, purpose)))
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 生成一组身份签名头：v1（旧中枢只认它）+ v2 三件套（时间戳/nonce/新签名）。
 *
 * 双发是刻意的：Web 与中枢的发布顺序不确定，只发 v2 会把「Web 先上线、中枢还是
 * 旧版」的部署打红。新中枢看到 v2 头就只验 v2，旧中枢仍能校验 v1。
 * nonce 每次请求随机（uuid 去横线，32 位 hex），同一秒内的两次合法请求签名不同，
 * 中枢因此可以按签名精确去重而不误伤并发。
 *
 * prefix：登录身份用 `x-navhub-identity`，合并请求里的匿名凭据用 `x-navhub-anon`。
 */
export async function identitySignatureHeaders(
  secret: string,
  identity: string,
  prefix: 'x-navhub-identity' | 'x-navhub-anon' = 'x-navhub-identity',
  now: number = Date.now(),
): Promise<Record<string, string>> {
  const ts = Math.floor(now / 1000)
  const nonce = crypto.randomUUID().replace(/-/g, '')
  const purpose = prefix === 'x-navhub-anon' ? 'anon' : 'user'
  const [legacy, v2, v3] = await Promise.all([
    signIdentity(secret, identity),
    signIdentityV2(secret, identity, ts, nonce),
    signIdentityV3(secret, identity, ts, nonce, purpose),
  ])
  return {
    [`${prefix}-signature`]: legacy,
    [`${prefix}-signature-v2`]: v2,
    [`${prefix}-signature-v3`]: v3,
    [`${prefix}-ts`]: String(ts),
    [`${prefix}-nonce`]: nonce,
  }
}
