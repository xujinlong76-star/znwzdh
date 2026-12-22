/**
 * 登录页不能说谎，也不能沉默。
 *
 * 改动前有两处：
 *   1. `signIn()` 只要返回 error 就写成「密码或 Token 凭证错误」—— 但服务端配置错误
 *      （next-auth 的 `Configuration`）与 5xx 跟用户的输入毫无关系，用户会一直重打密码；
 *   2. 兜底分支只有 `setIsLoading(false)` —— 点下去转圈停止，**一个字都不说**。
 *
 * 这里守住：服务端问题/网络问题绝不指向「你的密码」，凭证问题才指向输入，
 * 任何失败都必须有话说；并且页面里每次「停止加载」都必须配一句解释。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCESS_DENIED,
  NETWORK_FAILURE_STATUS,
  OAUTH_BROKEN,
  PASSWORD_MISMATCH,
  describeSignInFailure,
  isSignInSuccess,
} from "../src/lib/signin-failure";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();
const SIGNIN = "src/app/auth/signin/page.tsx";

function pageSource(): string {
  return readFileSync(join(ROOT, SIGNIN), "utf8");
}

describe("服务端的问题绝不写成「密码不对」", () => {
  it("HTTP 500：明确说不是密码问题，不露状态码与后台配置", () => {
    const notice = describeSignInFailure({ status: 500, error: "Callback" });
    expect(notice.message).not.toContain("HTTP 500");
    expect(notice.message).not.toContain("配置");
    expect(notice.message).toContain("这不是你的密码问题");
    expect(notice.message).not.toContain("不匹配");
    expect(notice.userInput).toBe(false);
  });

  it("next-auth 的 Configuration：服务端配置错误，同样不是密码问题", () => {
    const notice = describeSignInFailure({ error: "Configuration" });
    expect(notice.userInput).toBe(false);
    expect(notice.message).not.toContain("AUTH_SECRET");
    expect(notice.message).toContain("暂时不可用");
    expect(notice.message).not.toContain("不匹配");
  });

  it("回调阶段炸了（Callback / OAuthCreateAccount）也归为服务端问题", () => {
    for (const code of ["Callback", "OAuthCreateAccount"]) {
      const notice = describeSignInFailure({ error: code });
      expect(notice.userInput, `${code} 不该让用户改密码`).toBe(false);
      expect(notice.message).toContain("不是你的密码问题");
    }
  });

  it("网络层完全连不上（status=0）：说清连不上，而不是凭证错误", () => {
    const notice = describeSignInFailure({ status: NETWORK_FAILURE_STATUS });
    expect(notice.userInput).toBe(false);
    expect(notice.message).toContain("无法连接登录服务");
  });
});

describe("凭证问题才指向输入", () => {
  it("CredentialsSignin 与 401 是同一件事，必须给同一句话", () => {
    const byCode = describeSignInFailure({ error: "CredentialsSignin" });
    const byStatus = describeSignInFailure({ status: 401 });
    expect(byCode.message).toBe(byStatus.message);
    expect(byCode.message).toBe(PASSWORD_MISMATCH);
    expect(byCode.message).toContain("不匹配");
    expect(byCode.userInput).toBe(true);
  });

  it("白名单拒绝：换账号才能解决，所以不给「重试」的暗示", () => {
    const byCode = describeSignInFailure({ error: "AccessDenied" });
    expect(byCode.message).toBe(ACCESS_DENIED);
    expect(byCode.retryable).toBe(false);
    expect(byCode.userInput).toBe(true);
  });

  // 2026-12-12 账号旅程深测改钉：旧断言「裸 403 = 白名单拒绝」编码了真实缺陷——
  // better-auth 对未验证邮箱（EMAIL_NOT_VERIFIED）、旧口令过期
  // （LEGACY_PASSWORD_EXPIRED）同样回 403，普通注册用户会被告知「不在管理员
  // 白名单」，且全站无重发验证入口，旅程死路。裸 403 不再猜白名单。
  it("未验证邮箱 403：说清要先验证，并给出重发验证邮件的动作", () => {
    const notice = describeSignInFailure({ status: 403, code: "EMAIL_NOT_VERIFIED", error: "Email not verified" });
    expect(notice.message).toContain("尚未验证");
    expect(notice.message).not.toContain("白名单");
    expect(notice.action).toBe("resend-verification");
    expect(notice.userInput).toBe(true);
  });

  it("旧口令过期 403：引导走忘记密码重置，不说白名单", () => {
    const notice = describeSignInFailure({ status: 403, code: "LEGACY_PASSWORD_EXPIRED" });
    expect(notice.message).toContain("忘记密码");
    expect(notice.message).not.toContain("白名单");
    expect(notice.action).toBe("forgot-password");
  });

  it("登录锁定 429：说清失败过多稍后再试，不怪白名单/密码", () => {
    const notice = describeSignInFailure({ status: 429, code: "TOO_MANY_REQUESTS" });
    expect(notice.message).toContain("15 分钟");
    expect(notice.message).not.toContain("白名单");
    expect(notice.retryable).toBe(true);
  });

  it("裸 403（无 code）：不猜白名单，给可行动的兜底", () => {
    const notice = describeSignInFailure({ status: 403 });
    expect(notice.message).not.toContain("白名单");
    expect(notice.message.length).toBeGreaterThan(8);
  });

  it("OAuth 失败时给出一条仍然可用的备选路径（密码登录）", () => {
    for (const code of ["OAuthSignin", "OAuthCallback", "OAuthCallbackError"]) {
      const notice = describeSignInFailure({ error: code });
      expect(notice.message).toBe(OAUTH_BROKEN);
      expect(notice.message).toContain("邮箱和密码登录");
    }
  });
});

describe("登录超时：有界等待后必须给出可行动提示", () => {
  it("SignInTimeout：说清是响应超时、可重试，不怪密码", () => {
    const notice = describeSignInFailure({ error: "SignInTimeout" });
    expect(notice.message).toContain("超时");
    expect(notice.message).not.toContain("不匹配");
    expect(notice.userInput).toBe(false);
    expect(notice.retryable).toBe(true);
  });

  it("raceSignInTimeout：慢请求超时返回哨兵，快请求返回原值", async () => {
    const { raceSignInTimeout } = await import("@/lib/auth-client");
    await expect(raceSignInTimeout(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
    const slow = new Promise((resolve) => setTimeout(() => resolve("late"), 200));
    await expect(raceSignInTimeout(slow, 30)).resolves.toBe("timeout");
  });
});

describe("失败必须有话说（不许静默）", () => {
  it("signIn 什么都没返回：不能说「密码错误」，要说「没有结果，请重试」", () => {
    for (const empty of [null, undefined]) {
      const notice = describeSignInFailure(empty);
      expect(notice.message.length).toBeGreaterThan(8);
      expect(notice.message).toContain("没有返回任何结果");
      expect(notice.userInput).toBe(false);
    }
  });

  it("只给了 ok=false、没有原因：不猜是密码错，也不沉默", () => {
    const notice = describeSignInFailure({ ok: false });
    expect(notice.message.length).toBeGreaterThan(8);
    expect(notice.userInput).toBe(false);
    expect(notice.message).not.toBe(PASSWORD_MISMATCH);
    expect(notice.message).not.toContain("不匹配");
  });

  it("未知错误码不露原始码，也不伪装成已知原因", () => {
    const notice = describeSignInFailure({ error: "SomeWeirdCode" });
    expect(notice.message).not.toContain("SomeWeirdCode");
    expect(notice.message).not.toContain("配置");
    expect(notice.message.length).toBeGreaterThan(8);
  });

  it("空提交/邮箱不合法（INVALID_EMAIL）指向输入，不露错误码", () => {
    const notice = describeSignInFailure({ error: "INVALID_EMAIL" });
    expect(notice.userInput).toBe(true);
    expect(notice.message).not.toContain("INVALID_EMAIL");
    expect(notice.message).toContain("检查");
  });

  it("不变量：任何输入都有一句非空、可读的话，且不会既怪密码又怪服务端", () => {
    const inputs = [
      null,
      undefined,
      {},
      { ok: false },
      { status: 0 },
      { status: 401 },
      { status: 403 },
      { status: 500 },
      { status: 503, error: "Callback" },
      { error: "Configuration" },
      { error: "CredentialsSignin" },
      { error: "AccessDenied" },
      { error: "OAuthSignin" },
      { error: "OAuthCallbackError" },
      { error: "OAuthCreateAccount" },
      { error: "Whatever" },
    ];
    for (const input of inputs) {
      const notice = describeSignInFailure(input as never);
      const label = JSON.stringify(input);
      expect(notice.message.trim().length, `${label} 的说明太短：${notice.message}`).toBeGreaterThan(8);
      const blamesPassword = notice.message.includes("不匹配");
      const blamesServer = notice.message.includes("暂时不可用") || notice.message.includes("无法连接");
      expect(blamesPassword && blamesServer, `${label} 同时怪了密码和服务端：${notice.message}`).toBe(false);
    }
  });
});

describe("成功判定：HTTP 200 也可能是失败", () => {
  // 真实缺陷：next-auth v5 对凭证失败仍回 HTTP 200，失败码只在 res.error 里。
  // 页面只判 res.ok，于是「密码错」被当成成功跳转，再被代理弹回登录页，
  // 错误提示丢失，用户只看到页面刷新了一下。
  it("CredentialsSignin 即使 ok=true 也判失败", () => {
    expect(isSignInSuccess({ ok: true, status: 200, error: "CredentialsSignin" })).toBe(false);
  });

  it("只有 ok=true 且没有 error 才算成功", () => {
    expect(isSignInSuccess({ ok: true, status: 200 })).toBe(true);
    expect(isSignInSuccess({ ok: false, status: 401 })).toBe(false);
    expect(isSignInSuccess({})).toBe(false);
    expect(isSignInSuccess(null)).toBe(false);
    expect(isSignInSuccess(undefined)).toBe(false);
  });

  it("登录页凭证入口用同一判定，不再只看 res.ok", () => {
    const src = pageSource();
    expect(src).not.toContain("if (res?.ok)");
    // 凭证入口调用一次同一判定；一键进入旁路已删除（SEC-02，R49 订正见下方门控守卫）
    expect((src.match(/isSignInSuccess\(res\)/g) || []).length).toBe(1);
  });
});

describe("登录页接线", () => {
  it("用纯函数判定，不再内联各写一套文案", () => {
    const src = pageSource();
    expect(src).toContain("from '@/lib/signin-failure'");
    // 2026-12-12：页面改为先取 notice 再渲染 message+action（重发验证入口），
    // 断言随新接线改钉，仍守「文案只来自纯函数」。
    expect(src).toContain("const notice = describeSignInFailure(res)");
    expect(src).toContain("setErrorMessage(notice.message)");
    expect(src).toContain("describeSignInFailure({ error: urlError }).message");
    // 旧的、被搬到 lib 的文案不许再出现在页面里
    expect(src).not.toContain("密码或 Token 凭证错误");
    expect(src).not.toContain("登录服务连接失败");
    expect(src).not.toContain("GitHub OAuth 登录遇到错误");
  });

  it("兜底分支不再「只停止加载、不说话」", () => {
    const src = pageSource();
    expect(src).not.toMatch(/else\s*\{\s*setIsLoading\(false\)\s*\}/);
  });

  it("每次「停止加载」都必须配一句解释（凭证登录入口）", () => {
    const src = pageSource();
    const cred = src.slice(src.indexOf("const handleCredentialsSignIn"), src.indexOf("const handleGithubSignIn"));
    const stops = (cred.match(/setIsLoading\(false\)/g) || []).length;
    const explains = (cred.match(/setErrorMessage\((notice|describeSignInFailure)/g) || []).length;
    expect(stops, "凭证登录入口里没有失败分支？").toBeGreaterThan(0);
    expect(explains, `凭证登录入口：${stops} 次停止加载只有 ${explains} 次给出了说明`).toBe(stops);
  });

  it("R49 订正：登录页不得有一键进入旁路，口令不得进客户端包（SEC-02）", () => {
    // R49 原意是生产不得有免密快捷通道。admin 播种线（fix/admin-seed-e2e-1205）曾用
    // 登录页「一键进入」旁路，但旁路须把测试口令经 NEXT_PUBLIC_ 打进客户端包
    // （SEC-02：playwright.config.ts 曾硬编码字面量口令并镜像进包），与
    // client-hardcoded-credentials 守卫相违。订正后的不变量：登录页无旁路入口、
    // 无 NEXT_PUBLIC_ 口令镜像；E2E 管理员登录改走正常密码表单（e2e/helpers.ts），
    // 口令只从用例进程 env 取、不进包。
    const src = pageSource();
    expect(src).not.toContain("handleBypassSignIn");
    expect(src).not.toContain("e2eAdminSeedEnabled");
    expect(src).not.toContain("NEXT_PUBLIC_NAVHUB_E2E_ADMIN_PASSWORD");
    expect(src).not.toContain("NEXT_PUBLIC_NAVHUB_E2E_ADMIN_SEED");
    expect(src).not.toContain("以管理员身份一键进入");
    // 口令不得以字面量出现在页面源码（与 client-hardcoded-credentials 同口径）
    expect(src).not.toContain("navhub-e2e-admin-only");
    // 用户名框不再预填 admin（placeholder 只是输入提示，不算预填）
    expect(src).not.toContain("useState('admin')");
    expect(src).not.toContain("|| 'admin'");
    // 口令框占位文案不再明示默认口令
    expect(src).not.toContain("默认");
  });
});

describe("GitHub 回调 account_not_linked：专属引导，不再沉默/通用兜底（2026-12-18）", () => {
  // 真实缺陷：同邮箱本地账号未验证 → better-auth 拒绝隐式链接，
  // 回调 302 到 /?error=account_not_linked，首页不读 error，
  // 登录页即使收到也只落通用兜底，用户不知道要先验证邮箱。
  it("account_not_linked：说清该邮箱已有账号、先验证邮箱，并给重发验证动作", () => {
    const notice = describeSignInFailure({ error: "account_not_linked" });
    expect(notice.message).toContain("已有账号");
    expect(notice.message).toContain("验证邮箱");
    expect(notice.message).toContain("GitHub");
    expect(notice.message).not.toContain("account_not_linked");
    expect(notice.action).toBe("resend-verification");
    expect(notice.userInput).toBe(true);
    expect(notice.retryable).toBe(true);
  });

  it("未知 error 参数：通用提示且绝不回显原始参数（防 XSS/钓鱼文案注入）", () => {
    const payload = '<script>alert(1)</script>';
    const notice = describeSignInFailure({ error: payload });
    expect(notice.message).not.toContain(payload);
    expect(notice.message).not.toContain("<script>");
    expect(notice.message.length).toBeGreaterThan(8);
  });

  it("GitHub 登录显式设 errorCallbackURL 落登录页（错误不再落首页沉默）", () => {
    const client = readFileSync(join(ROOT, "src/lib/auth-client.ts"), "utf8");
    const fn = client.slice(client.indexOf("export async function signInWithGithub"));
    expect(fn).toContain("errorCallbackURL");
    expect(fn).toContain("/auth/signin");
  });

  it("登录页收到 URL error 时同时渲染下一步动作（重发验证按钮可达）", () => {
    const src = pageSource();
    expect(src).toContain("setErrorAction(describeSignInFailure({ error: urlError }).action ?? null)");
  });
});
