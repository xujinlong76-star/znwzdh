# 安全政策（SECURITY.md）

> 适用范围：本仓库（山羊胡 / NavHub）`main` 分支。只维护 `main` 一个版本线；历史
> 发布无单独维护分支，发现的问题一律在 `main` 上修复。

## 报告漏洞

**请勿直接开公开 Issue 披露漏洞细节。** 请使用 GitHub 的 Private Vulnerability
Reporting（仓库页面 → Security 标签页 → Report a vulnerability），维护者会在
私有通道里跟进。公开 Issue 只适用于不含漏洞细节的协调问题（例如“报告通道本身
打不开”）。

报告时请尽量写明：受影响的功能/路由、复现步骤、影响面判断（能读到什么数据、
能绕过什么检查）、是否已在公开渠道披露。

## 响应

单人维护，无固定 SLA。维护者收到私有报告后会尽快确认、评估并修复；修复合入后
在对应 Advisory / PR 里说明影响与修复版本。涉及凭据泄露的，按“立即作废轮换”
处理，不等修复合入（凭据一旦进 git 历史即视为已泄露，删代码清不掉历史）。

## 覆盖范围

重点关注：身份认证与会话（`apps/api/src/auth*.ts`、HMAC 身份签名）、SSRF 防护
（`packages/ai` 出站请求网关）、密钥与加密（`packages/core` 金库 E2EE、LLM 密钥
轮换）、供应链（`pnpm-lock.yaml`、GitHub Actions）、备份恢复。

## 已知注意事项

- 历史提交中曾出现硬编码密钥（见仓库扫描记录 F02）。如在历史记录里发现凭据，
  请直接按“已泄露”处理：轮换该凭据，不要只删代码。
- 依赖安全告警由 Dependabot 跟进；`pnpm-workspace.yaml` 的 `overrides` 台账
  记录每条钉版的依据与复核到期日。
