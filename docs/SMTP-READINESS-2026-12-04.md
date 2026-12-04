# SMTP 上线配置清单（上线门槛③）

适用：山羊胡网生产部署。邮件链路用于邮箱验证、密码重置与通知外发。
代码侧已就绪（SMTP 真实投递 + 日志投递降级 + 生产启动门禁 + /api/ready 就绪判定）；
本清单只列部署方需提供的配置键名与验收方式，**不索取、不记录任何凭据值**。
线上环境变量的设置与变更须经 William 人工审批后执行。

## 一、需要提供的环境变量（键名与格式）

| 键名 | 必填 | 格式要求 | 说明 |
|---|---|---|---|
| `NAVHUB_SMTP_HOST` | 是（真实投递） | SMTP 服务器主机名，如 `smtp.example.com` | 缺失即视为未配置 SMTP |
| `NAVHUB_SMTP_FROM` | 是（真实投递） | 发件地址，可带显示名：`山羊胡 <noreply@你的域名>` | 缺失即视为未配置 SMTP；域名须与下方 DNS 记录对齐 |
| `NAVHUB_SMTP_PORT` | 否 | 数字；465（隐式 TLS）或 587（STARTTLS） | 缺省随 SECURE 推导：true→465，false→587 |
| `NAVHUB_SMTP_SECURE` | 否 | `true` / `false` | 465 端口填 `true`；587 填 `false`（走 STARTTLS 升级） |
| `NAVHUB_SMTP_USER` | 视服务商 | SMTP 认证用户名（通常为完整邮箱） | 服务商要求认证时必填 |
| `NAVHUB_SMTP_PASS` | 视服务商 | SMTP 认证密码/授权码 | 只存部署环境密钥存储，绝不进仓库/日志 |
| `NAVHUB_SMTP_REPLY_TO` | 否 | 回复地址 | 缺省不设回复地址 |
| `NAVHUB_MAIL_LOG_TRANSPORT_OK` | 二选一 | `1` | 仅当选择「日志投递」口径时设置（见第三节） |

兼容：legacy 前缀 `SMTP_HOST/SMTP_PORT/SMTP_SECURE/SMTP_USER/SMTP_PASS/SMTP_FROM/SMTP_REPLY_TO` 同义，`NAVHUB_` 优先。

## 二、口径 A：真实 SMTP（推荐，上线默认）

验收方式（全部通过才算门槛③凭据侧达标）：
1. 设置上表变量（William 审批后写入生产环境），重启服务——启动日志无 SMTP 门禁报错。
2. `GET /api/ready` 返回 200，`mail` 字段为 `{configured:true, mode:"smtp", ready:true}`；`GET /api/health` 的 `mail.detail` 显示「连通性验证通过」，warnings 无 mail 项。
3. 真实送达演练：用测试邮箱注册新账号 → 收到验证邮件 → 点击链接完成验证（账号 `emailVerified` 变真）；再走「忘记密码」→ 收到重置邮件 → 链接可设置新密码。两封都须在收件箱（非垃圾箱）到达。
4. 故障演练（可选但推荐）：临时改错 `NAVHUB_SMTP_PASS` 重启 → `/api/ready` 应判 503 且 `mail.detail` 为「SMTP 认证失败」分类文案（不回显凭据）；改回后 60 秒内恢复 200。

## 三、口径 B：显式日志投递（仅限不开放邮箱注册的部署形态）

设置 `NAVHUB_MAIL_LOG_TRANSPORT_OK=1` 后：服务可启动，`/api/ready` 判就绪但 `mail.mode="log"`、
detail 明示「用户收不到真实邮件」；验证/重置链接仅以脱敏形式（`[REDACTED]`）进服务端日志，
用户侧文案如实提示「本站未配置邮件发送」。此口径下邮箱验证与密码重置对真实用户不可用——
仅当上线范围明确不含邮箱注册/找回时可接受，且须在上线审批中显式确认。

## 四、发件域名 DNS 清单（口径 A 必做，防垃圾箱/冒用）

- SPF：发件域名 TXT 记录包含所用 SMTP 服务商的 include 机制。
- DKIM：服务商提供的 DKIM 公钥记录已发布且验证通过（服务商控制台显示已验证）。
- DMARC：`_dmarc` TXT 记录已发布（起步可 `p=none` 观察，稳定后收紧到 `quarantine`/`reject`）。
- 发件地址域名与 `NAVHUB_SMTP_FROM` 一致；服务商侧完成域名所有权验证。
- 了解服务商的日发送限额与退信处理方式；上线初期监控退信率。

## 五、安全红线

- 凭据只存在于生产环境密钥存储；仓库、日志、工单、聊天中绝不出现明文值。
- 怀疑泄露时立即在服务商侧轮换 SMTP 密码并更新环境变量（轮换后按第二节第 2 步复验）。
- `/api/health` 的 `mail.describe` 只含 `smtp://host:port` 模式信息，不含用户名/密码。
