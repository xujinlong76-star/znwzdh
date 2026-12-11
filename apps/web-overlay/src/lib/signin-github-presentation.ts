/**
 * 登录页 GitHub 入口的呈现判定：**未配置就不出现，不向用户解释为什么**。
 *
 * 真实缺陷（app/auth/signin/page.tsx，2026-12-11 58q8.com 实测）：
 * 服务端未配置 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET 时正确地不注册
 * GitHub provider（apps/api/src/auth-better.ts githubOAuthConfigured），
 * 但登录页仍无条件渲染「GitHub 账号」标签，点开后把面向开发者的内部
 * 配置文案（环境变量名）直接展示给普通用户。
 *
 * 判定抽成纯函数（同 signin-failure.ts 先例）：UI 只负责按判定渲染——
 * providers 探针未返回 github 时，GitHub 标签与面板整块不出现、品牌文案
 * 不提 GitHub、标签栏收为单列；探针返回 github 时入口照常出现，
 * GitHub 登录能力本身不删。
 */

export interface SignInGithubPresentation {
  /** providers 探针是否确认 GitHub 已配置 */
  hasGithub: boolean
  /** 左侧品牌区身份认证说明（未配置时不提 GitHub） */
  brandCopy: string
  /** 标签栏列数类：双入口 grid-cols-2，仅密码入口 grid-cols-1 */
  tabsGridClass: string
}

export function signinGithubPresentation(
  providers: readonly string[],
): SignInGithubPresentation {
  const hasGithub = providers.includes('github')
  return {
    hasGithub,
    brandCopy: hasGithub
      ? '支持基于密码凭证、API Token 以及 GitHub 账号的统一多模态身份认证，保障站点配置、数据审计与资产运维安全。'
      : '支持基于密码凭证与 API Token 的身份认证，保障站点配置、数据审计与资产运维安全。',
    tabsGridClass: hasGithub ? 'grid-cols-2' : 'grid-cols-1',
  }
}
