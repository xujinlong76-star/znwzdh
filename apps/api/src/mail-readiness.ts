/**
 * 邮件就绪判定（上线门槛③ SMTP readiness）。
 *
 * 与 config.ts assertSecurityConstraints §6 的启动门禁同口径、分工不同：
 *  - 启动门禁管「生产未配 SMTP 且未显式 opt-in 日志投递 → 拒绝启动」；
 *  - 本判定管运行期复核：SMTP 配好但后续不可达 / 凭据失效 / 配置漂移时，
 *    /api/ready 判未就绪（503），/api/health 的 mail 字段与 warnings 如实上报。
 *
 * 安全边界：detail 只含模式与分类文案，绝不回显 host 之外的配置值，
 * 更不回显 user/pass（verify 的错误文案在 mail.ts 内已分类脱敏）。
 */
import type { MailTransport } from "@navhub/ai";

export interface MailReadiness {
  /** 邮件链路是否就绪（可真实投递，或已显式接受日志投递） */
  ready: boolean;
  /** 当前投递模式 */
  mode: "smtp" | "log";
  /** 是否已配置真实 SMTP（= mail.isConfigured()） */
  configured: boolean;
  /** 人类可读的判定说明；未就绪时含可操作提示 */
  detail: string;
}

/**
 * 判定邮件就绪状态。
 *
 * @param mail 当前投递器（ctx.mail）
 * @param env 显式传入便于测试；默认 process.env。判定按调用时 env，
 *            与启动门禁的「装配时 env」互补。
 */
export async function evaluateMailReadiness(
  mail: MailTransport,
  env: NodeJS.ProcessEnv = process.env,
): Promise<MailReadiness> {
  const configured = mail.isConfigured();
  if (configured) {
    const verify = mail.verify ? await mail.verify() : { ok: true as const };
    if (verify.ok) {
      return {
        ready: true,
        mode: "smtp",
        configured: true,
        detail: `SMTP 已配置且连通性验证通过（${mail.describe()}）`,
      };
    }
    return {
      ready: false,
      mode: "smtp",
      configured: true,
      detail:
        `SMTP 已配置但连通性验证失败：${verify.error ?? "SMTP 连接验证失败"}。` +
        "请检查 NAVHUB_SMTP_HOST/PORT/SECURE/USER/PASS 配置；验证通过前 /api/ready 持续判未就绪。",
    };
  }

  const isProduction = (env.NODE_ENV ?? "") === "production";
  const logOptIn = env.NAVHUB_MAIL_LOG_TRANSPORT_OK === "1";
  if (!isProduction) {
    return {
      ready: true,
      mode: "log",
      configured: false,
      detail: "日志投递模式（非生产环境）：邮件以脱敏形式打印到服务端日志",
    };
  }
  if (logOptIn) {
    return {
      ready: true,
      mode: "log",
      configured: false,
      detail:
        "日志投递模式（已显式确认 NAVHUB_MAIL_LOG_TRANSPORT_OK=1）：" +
        "验证/重置邮件仅以脱敏形式进服务端日志，用户收不到真实邮件",
    };
  }
  return {
    ready: false,
    mode: "log",
    configured: false,
    detail:
      "生产环境未配置 SMTP 且未显式确认日志投递：请配置 NAVHUB_SMTP_HOST 与 NAVHUB_SMTP_FROM，" +
      "或显式设置 NAVHUB_MAIL_LOG_TRANSPORT_OK=1 接受日志投递（用户将收不到真实邮件）",
  };
}
