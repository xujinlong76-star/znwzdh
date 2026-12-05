export const INSTALL_VISIT_KEY = 'navhub:install-visits:v1'
export const INSTALL_DISMISS_KEY = 'navhub:install-dismissed:v1'
export const INSTALL_MIN_VISITS = 3
export const INSTALL_DISMISS_DAYS = 14

// 解析安装提示的访问次数：非法或 ≤0 返回 0
export function parseVisitCount(raw: string | null): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}
// 访问次数 +1：解析失败或非法时按 0 起算
export function bumpVisitCount(raw: string | null): number {
  return parseVisitCount(raw) + 1
}

// 安装提示的忽略截止时刻：当前时间 + INSTALL_DISMISS_DAYS 天
export function installDismissedUntil(now: number): number {
  return now + INSTALL_DISMISS_DAYS * 86_400_000
}
interface InstallOfferInput {
  visits: number
  dismissedUntil: number
  now: number
  standalone: boolean
  canPrompt: boolean
}
/**
 * 是否应弹出安装提示：已安装（standalone）或无法弹出时不弹，访问次数不足不弹，仍在忽略期内不弹。
 * @param input 安装提示判定输入（是否已安装、能否弹出、访问次数、当前时间、忽略截止）
 * @returns 是否应弹出安装提示
 */
export function shouldOfferInstall(input: InstallOfferInput): boolean {
  if (input.standalone || !input.canPrompt) return false
  if (input.visits < INSTALL_MIN_VISITS) return false
  return input.now >= input.dismissedUntil
}
