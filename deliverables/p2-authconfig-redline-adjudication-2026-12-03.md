# ④P2 裁决记录 · auth.config.ts 防回退红线口径调整（双签）

- 日期：2026-12-03
- 双签人：架构师 + 山羊胡网总管（ADR-0012 双签人同口径）
- 状态：已生效，ADR-0012 正文无需补丁

## 裁决内容

红线从「auth.config.ts 整文件 SHA 60137ACD… 不变」放宽为「isAdminAccessAllowed 判定语义不变」：

- 允许 type-only import（L1 `import type { NextAuthConfig, Session } from 'next-auth'`）改写为本地类型别名，零运行时变化。
- 防回退凭据 = 既有 `apps/web-overlay/test/auth-guard.test.ts` 四档行为断言（:142-165：固定管理员命中放行 / 白名单命中放行 / 生产未配置 fail-closed / 开发未配置放行，:151 非白名单 role=admin 亦拒绝），P2 后保持绿即凭据成立。

## 依据（架构师实测）

1. 互斥坐实：整文件 next-auth 命中仅 L1 一处（type-only），「保 SHA」与「两树零 import」无法同时成立。
2. 类型层改动运行时为零：两处用法（L96-97 `invalidSession()`、L181 `satisfies NextAuthConfig`）均为编译期产物。
3. ADR-0012:98 原文「迁移不得改动其语义，只改数据来源」已覆盖本次口径；:133（P1）本就预期该文件脱离 next-auth 类型；ADR 全文无 SHA 一词——整文件 SHA 是派单实现手段，不是契约。
4. 现有测试已覆盖四档，无需新增凭据测试。

## 随放宽下达的两条实施约束

1. 本地类型 alias 必须保留 NextAuthConfig 的结构约束（providers/callbacks/pages/secret 等字段校验），不得退化为 `Record<string, unknown>`，否则拼错 callback 名静默失效。
2. `L96-97` 的 `null as unknown as Session` 双跳语义必须保留，P2 后需一条断言钉住 `invalidSession()` 返回值仍为 null（防 alias 非空约束使断言永真、或放宽为 any 使断言失效）。

## 追加裁决（同日）· P2 拆法调整为原子切换

前端工程师执行前实测坐实：next-auth/react 的 SessionProvider / signIn / getSession / signOut×2 全部经 `/api/auth/*` 端点，客户端与服务端不可拆；`types/next-auth.d.ts` 被 12 处禁改区消费（含 session-governance.ts:24 防串号红线）。裁决：P2 = 段一（镜像孤儿三文件清理，已完成，untracked+ignored 无 git 变更）+ 段二（route.ts 切换 + 四表接线 + 5 客户端点 + types/next-auth.d.ts 一次原子切换，待存储四表落地后执行）；否决「本地薄封装 auth-client.ts」中间层方案（P2 后必返工）。此拆法回归 ADR-0012 方案 A「一次性切换」本意。

## 追加裁决（同日）· 存量账号迁移策略与治理补列

前端段二执行前实测：better-auth 单数 user 表为空、既有账号在复数 users 表；session/user 表缺 sid/issued_at/password_version（repository/sessions.ts:47-51 吊销规则会恒判已吊销）。裁决（双签并行）：①迁移=一次性保 id 搬迁（users→user + account credential 行，password_hash 原样搬 + better-auth 自定义 verify 桥兼容旧 scrypt，先旧后新 fallback），执行时点在部署窗口须用户人工审批；②补列 session.sid TEXT / session.issued_at / user.password_version INTEGER DEFAULT 0，搬迁携带；③段二原子切换范围追加搬迁与 verify 桥，「用户重登一次」代价不变。否决「不迁全量重注册」（收藏等按 user id 关联数据孤儿化，超出 ADR §2.2 代价上限）。

## 追加裁决（同日）· 双签定稿与口径收窄

架构师实测纠正：「恒判吊销」为切换引入风险而非存量缺陷（findUserByIdentity 读复数 users、password_version 已有 schema.ts:303）。双签定稿：①补列 session.sid/issued_at 必加；user.password_version 语义=既有数据随搬迁携带；新增读单数 user 的仓储函数（additive 不接线），段二接线后单数 user 为唯一活真源、复数 users 只读遗留禁双写。②ADR §2.2 补丁（代价低估属事实性错误）：会话影响行改为「重登一次 + 保 id 搬迁（部署窗口、用户人工审批）」，依据②补数据完整性保证；架构师落文 + 回写 grep。③verify 桥验收硬条款：timingSafeEq 全比较不短路；lazy rehash + 90 天硬期限拒旧格式走改密；搬迁 down 只删本次插入行。

## 关联

- 契约源头：docs/adr/0012-auth-stack-migration-nextauth-to-better-auth.md（Accepted，§2.3 红线）
- 触发事件：④P2 派单内部互斥（前端工程师执行前核实时发现并上报）
- 回写检查：ADR 无需补丁（架构师确认 §2.3 原文已覆盖），无旧标识符残留需 grep 清理。
