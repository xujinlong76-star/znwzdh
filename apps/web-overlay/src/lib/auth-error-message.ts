/**
 * 注册失败文案收口。
 *
 * 中枢错误包络是 `{ ok: false, error: <机器码>, code: <机器码>,
 * message: <人话>, details? }`。注册页此前直接渲染 `data.error`，
 * 用户看到的是原始「BAD_REQUEST」。这里统一翻译：
 *  - 优先用服务端人话 message（但机器码形状的 message 不透出）；
 *  - 校验明细按字段名翻成中文提示，不透出英文校验原文；
 *  - 只有机器码时按码映射，映射不到给可行动的兜底句。
 * 任何分支都不把错误码、字段名或后台配置提示露给用户。
 */

interface SignupErrorPayload { ok?: unknown
  error?: unknown
  code?: unknown
  message?: unknown
  details?: unknown
  detail?: unknown
}

const CODE_MESSAGES: Record<string, string> = {
  BAD_REQUEST: '填写内容有误，请检查用户名、邮箱和密码后重试。',
  CONFLICT: '该用户名或邮箱不可用，请更换，或直接登录 / 找回密码。',
  INVALID_EMAIL: '邮箱格式不正确，请检查后重试。',
  INVALID_USERNAME: '用户名不合法，请换一个试试。',
  INVALID_PASSWORD: '密码不符合要求，请按提示重新设置。',
  RATE_LIMITED: '操作太频繁，请稍后再试。',
  TOO_MANY_REQUESTS: '操作太频繁，请稍后再试。',
}

const FIELD_MESSAGES: Record<string, string> = {
  username: '请填写用户名（1–40 个字符）。',
  email: '请填写正确的邮箱地址。',
  'password': '请填写密码（至少 8 位）。',
}

/** 机器码形状：全大写蛇形 / 英文校验原文不算人话，不透出。 */
function looksLikeMachineCode(text: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(text) || !/[一-鿿]/.test(text)
}

function firstFieldMessage(details: unknown): string | null {
  if (!Array.isArray(details)) return null
  for (const issue of details) {
    if (!issue || typeof issue !== 'object') continue
    const path = (issue as { path?: unknown }).path
    if (Array.isArray(path) && typeof path[0] === 'string') {
      const message = FIELD_MESSAGES[path[0]]
      if (message) return message
    }
  }
  return null
}

export function describeAuthFailure(
  data: SignupErrorPayload | null | undefined,
  status: number | undefined,
  fallback: string,
): string {
  if (typeof status === 'number' && status >= 500) {
    return '服务暂时不可用，请稍后再试。'
  }
  if (status === 429) return CODE_MESSAGES.RATE_LIMITED!

  const fieldMessage = firstFieldMessage(data?.details ?? data?.detail)
  if (fieldMessage) return fieldMessage

  const message = typeof data?.message === 'string' ? data.message.trim() : ''
  if (message && !looksLikeMachineCode(message) && message !== '参数无效') {
    return message
  }

  const code =
    typeof data?.code === 'string'
      ? data.code
      : typeof data?.error === 'string'
        ? data.error
        : ''
  if (code && CODE_MESSAGES[code]) return CODE_MESSAGES[code]!

  // 老接口把人话直接写进 error：是中文就透出，是机器码就兜底。
  const errorText = typeof data?.error === 'string' ? data.error.trim() : ''
  if (errorText && !looksLikeMachineCode(errorText)) return errorText

  return fallback
}

export function describeSignupFailure(
  data: SignupErrorPayload | null | undefined,
  status?: number,
): string {
  return describeAuthFailure(
    data,
    status,
    '注册没有完成，请检查填写内容后重试；如果一直这样，请稍后再试。',
  )
}

/**
 * auth 页失败文案提取（复扫 2026-12-12）。
 *
 * 中枢错误信封是 `{ error: "RATE_LIMITED", message: "请求太频繁…" }`：
 * error 是机器码、message 才是人话。auth 页此前直接读 data.error，
 * 限流时把裸码 RATE_LIMITED 展示给用户。统一口径：
 * 优先 message；error 只有在是人话（非全大写蛇形码）时才展示；
 * 其余一律用调用方兜底文案。
 */
const MACHINE_CODE = /^[A-Z][A-Z0-9_]*$/

export function authErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const { message, error } = data as { message?: unknown; error?: unknown }
    if (typeof message === 'string' && message.trim()) return message.trim()
    if (typeof error === 'string' && error.trim() && !MACHINE_CODE.test(error.trim())) {
      return error.trim()
    }
  }
  return fallback
}
