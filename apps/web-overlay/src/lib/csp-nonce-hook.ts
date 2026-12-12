'use client'

import { useState } from 'react'
import { readCspNonceFromMeta } from '@/lib/csp-nonce-client'

/**
 * 客户端组件渲染内联 <script>（JSON-LD）时取 nonce：
 * 首帧（SSR）无 document 返回 undefined，水合时读 meta 补上——
 * nonce 在 DOM 中以 property 形式存在、不序列化为属性，不引发水合不一致。
 * 与 csp-nonce-client 分文件：沙盒 lib 只需纯函数，不应被 React 依赖拖住。
 */
export function useCspNonce(): string | undefined {
  const [nonce] = useState<string | undefined>(() => readCspNonceFromMeta())
  return nonce
}
