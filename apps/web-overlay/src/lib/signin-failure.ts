/**
 * 登录失败的分类：**「你密码不对」和「服务坏了」必须分开说**。
 *
 * 真实缺陷（app/auth/signin/page.tsx）：
 *
 *  1. `signIn()` 只要返回 `error` 就写成「密码或 Token 凭证错误」。但 next-auth 在
 *     **服务端配置错误**时返回的是 `Configuration`，HTTP 层则是 500 —— 这两类与用户
 *     的输入毫无关系。用户于是反复重打密码、试 Token，而问题在服务端（例如缺少
 *     AUTH_SECRET）。这正是本项目其它页面已经修过的同一类错误：把故障说成事实。
 *  2. 兜底分支是
 *
 *         } else {
 *           setIsLoading(false)
 *         }
 *
 *     —— **一个字都不说**。点下去、转圈停止、什么也没发生：用户既不知道失败，
 *     也不知道该做什么（这是最糟的一种降级）。
 *
 * 判定抽成纯函数：UI 只负责把 message 渲染出来，两个入口（表单提交 / URL 回跳的
 * error 参数）共用同一套文案，不会各自漂移。
 */

/** next-auth `signIn()` 的返回形状（只取我们关心的几个字段） */
export interface SignInResultLike {
  error?: string | null
  /** better-auth 错误码（EMAIL_NOT_VERIFIED / LEGACY_PASSWORD_EXPIRED / TOO_MANY_REQUESTS…） */
  code?: string | null
  ok?: boolean
  status?: number
}

export interface SignInFailureNotice {
  /** 面向用户的一句话，可直接渲染 */
  message: string
  /**
   * 是否应该把问题指向「用户的输入」。
   * true  = 凭证不对/被拒（用户需要改输入）
   * false = 服务端或网络的问题（用户改输入没用，应该重试或找管理员）
   */
  userInput: boolean
  /** 值不值得再试一次 */
  retryable: boolean
  /** 页面可据此渲染下一步动作（重发验证邮件 / 去忘记密码），无则不渲染 */
  action?: "resend-verification" | "forgot-password"
}

/** 网络层根本连不上时用这个（`signIn` 抛异常，而不是返回结果） */
export const NETWORK_FAILURE_STATUS = 0

/** 登录请求超时（服务端慢/无响应，客户端有界等待后放弃）时用这个错误码 */
export const SIGNIN_TIMEOUT_ERROR = "SignInTimeout"

export const PASSWORD_MISMATCH =
  "邮箱或密码不匹配。请重新输入。";

export const ACCESS_DENIED =
  "这个账号暂时不能登录。请换一个账号，或联系站长确认。";

export const OAUTH_BROKEN =
  "第三方授权登录暂时没能完成。你可以改用邮箱和密码登录，或稍后再试。";

export const EMAIL_NOT_VERIFIED =
  "该邮箱尚未验证，暂时无法登录。请查收注册时的验证邮件完成激活；没收到可以重新发送验证邮件。";

export const LEGACY_PASSWORD_EXPIRED =
  "旧口令已超过 90 天有效期。请使用忘记密码重置后再登录。";

export const LOGIN_LOCKED =
  "登录失败次数过多，账号已临时锁定。请 15 分钟后再试，或使用忘记密码重置。";

/**
 * GitHub 回调 account_not_linked（2026-12-18）：同邮箱已有本地账号但
 * 邮箱未验证，better-auth 拒绝隐式链接（防预注册抢注，见
 * apps/api/src/auth-better.ts 的 accountLinking 口径）。此前回调把
 * error 丢到首页且无人读，用户只看到「点了没反应」；现在错误落登录页，
 * 并给可行动路径：先验证邮箱（可重发验证邮件），再用 GitHub 登录绑定，
 * 或直接用邮箱密码登录。文案不回显原始 error 参数。
 */
export const ACCOUNT_NOT_LINKED =
  "该邮箱已有账号，但邮箱尚未验证，暂时不能直接绑定 GitHub。请先验证邮箱（可重新发送验证邮件），验证后再用 GitHub 登录；也可以先用邮箱和密码登录。";

const SERVER_BROKEN_HINT = "这不是你的密码问题";

/** 收到了「失败」但没有原因时的兜底 —— 不猜是密码错 */
const UNKNOWN_FAILURE =
  "登录没有完成，也没有收到具体原因。请重试一次；如果一直这样，请稍后再试或联系站长。";

/**
 * 一次 signIn 结果是否真的成功。
 *
 * next-auth v5 的坑：凭证校验失败时 HTTP 仍是 200（`res.ok === true`），失败
 * 只体现在 `res.error`（如 `CredentialsSignin`）。只判 `ok` 会把失败当成功，
 * 跳去受保护路由再被代理弹回登录页——错误提示就此丢失，用户只看到「点了没反应」。
 */
export function isSignInSuccess(result?: SignInResultLike | null): boolean {
  return Boolean(result?.ok && !result.error)
}

/**
 * 把一次失败的登录请求翻译成一句「用户据此能行动」的话。
 *
 * 判定顺序刻意如此：先排除「根本不是用户输入的问题」（网络 / 5xx / Configuration），
 * 再谈凭证，最后才是兜底。
 */
export function describeSignInFailure(result?: SignInResultLike | null): SignInFailureNotice {
  // ① 什么都没返回：网络中断、被拦截、服务没响应 —— 不能当成密码错误
  if (!result) {
    return {
      message: "登录请求没有返回任何结果（网络中断或服务未响应）。请重试一次。",
      userInput: false,
      retryable: true,
    };
  }

  const status = typeof result.status === "number" ? result.status : null;
  const error = typeof result.error === "string" ? result.error : "";

  // ①b 请求超时：服务端慢到有界等待耗尽（与「连不上」分开说——服务在，
  // 只是没在时限内回话；重试或稍后再试，不要让用户对着转圈无限等）
  if (error === SIGNIN_TIMEOUT_ERROR) {
    return {
      message: "登录服务响应超时（服务器正忙或网络缓慢）。请稍等片刻再重试；若已登录成功，刷新页面即可进入。",
      userInput: false,
      retryable: true,
    };
  }

  // ② 网络不可达（页面在 catch 里用 status=0 表示）
  if (status === NETWORK_FAILURE_STATUS) {
    return {
      message: "无法连接登录服务（网络不可达或服务未启动）。请检查网络后重试。",
      userInput: false,
      retryable: true,
    };
  }

  // ③ 服务端坏了：5xx / next-auth 的 Configuration / 回调阶段炸了
  const serverBroken =
    (status !== null && status >= 500) ||
    error === "Configuration" ||
    error === "Callback" ||
    error === "OAuthCreateAccount";
  if (serverBroken) {
    // 不露状态码/配置项名：用户只需要知道不是密码问题、该重试还是找站长
    return {
      message: `登录服务暂时不可用。${SERVER_BROKEN_HINT}，请稍后再试；如果一直这样，请联系站长。`,
      userInput: false,
      retryable: true,
    };
  }

  // ③b better-auth 业务拒绝（同为 403/429，必须按 code 分开说）：
  // 未验证邮箱、旧口令过期、登录锁定与「管理员白名单」毫无关系——
  // 旧实现把一切 403 都说成白名单，普通注册用户被误导且无路可走。
  const code = typeof result.code === "string" ? result.code : "";
  if (code === "EMAIL_NOT_VERIFIED") {
    return { message: EMAIL_NOT_VERIFIED, userInput: true, retryable: true, action: "resend-verification" };
  }
  if (code === "LEGACY_PASSWORD_EXPIRED") {
    return { message: LEGACY_PASSWORD_EXPIRED, userInput: true, retryable: false, action: "forgot-password" };
  }
  if (code === "TOO_MANY_REQUESTS" || status === 429) {
    return { message: LOGIN_LOCKED, userInput: true, retryable: true, action: "forgot-password" };
  }

  // ④ 被白名单拒绝：与密码无关，换账号才能解决，重试没意义。
  // 只认明确的 AccessDenied；裸 403 原因不明，不许猜白名单（见 ③b）。
  if (error === "AccessDenied") {
    return { message: ACCESS_DENIED, userInput: true, retryable: false };
  }
  if (status === 403) {
    return {
      message: "登录被拒绝（HTTP 403），但没有收到具体原因。若刚注册，请先完成邮箱验证；若持续出现，请联系管理员。",
      userInput: true,
      retryable: true,
      action: "resend-verification",
    };
  }

  // ④b GitHub 回调拒绝链接：同邮箱已有未验证本地账号（account_not_linked）。
  // 不是密码错、也不是服务坏了——缺的是邮箱验证，给重发验证动作。
  if (error === "account_not_linked") {
    return { message: ACCOUNT_NOT_LINKED, userInput: true, retryable: true, action: "resend-verification" };
  }

  // ⑤ OAuth 相关：本地密码登录仍然可用，所以给一条备选路径
  if (
    error === "OAuthSignin" ||
    error === "OAuthCallback" ||
    error === "OAuthCallbackError" ||
    error === "unable_to_link_account"
  ) {
    return { message: OAUTH_BROKEN, userInput: false, retryable: true };
  }

  // ⑥ 输入本身不合法（空提交/邮箱形状不对）：指向输入，不露错误码
  if (
    error === "INVALID_EMAIL" ||
    error === "INVALID_PASSWORD" ||
    error === "BAD_REQUEST" ||
    status === 400
  ) {
    return {
      message: "邮箱或密码填写有误，请检查后重试。",
      userInput: true,
      retryable: true,
    };
  }

  // ⑦ 凭证不对（401 / CredentialsSignin）—— 这才是「密码问题」
  if (error === "CredentialsSignin" || status === 401) {
    return { message: PASSWORD_MISMATCH, userInput: true, retryable: true };
  }

  // ⑧ 收到失败但没有任何原因码：**不猜**是密码错，也不静默
  if (!error) {
    return { message: UNKNOWN_FAILURE, userInput: false, retryable: true };
  }

  // ⑨ 其它未知错误码：不露原始码，也不伪装成已知原因
  return {
    message: "登录没有完成，请重试；如果一直这样，请稍后再试或联系站长。",
    userInput: false,
    retryable: true,
  };
}
