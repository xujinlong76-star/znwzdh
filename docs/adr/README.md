# 架构决策记录（ADR）

> 本目录记录 NavHub 的架构决策与取舍。状态机：proposed / accepted / superseded。新增 ADR 用递增编号，历史 ADR 不回写。

| 编号 | 主题 | 状态 | 日期 |
|---|---|---|---|
| [0001](0001-lite-single-instance-constraint.md) | lite 模式明确单进程约束（多实例语义决策） | proposed | 2026-11-06 |
| [0002](0002-strip-types-production-runtime.md) | 生产以 Node 24 strip-types 直跑源码 | accepted | 2026-11-06 |
| [0003](0003-coverage-threshold-single-source.md) | 覆盖率阈值单一事实源与 W1→W9 ratchet | accepted | 2026-11-06 |
| [0004](0004-hub-gateway-path-whitelist-vs-ssrf-guard.md) | hub 网关：路径白名单与 SSRF guard 不等价，且不应等价 | accepted | 2026-11-27 |
| [0005](0005-web-overlay-source-of-truth-and-mirror-boundary.md) | apps/web-overlay 是唯一事实源，apps/web 是生成镜像 | accepted | 2026-11-27 |
| [0006](0006-job-runner-single-writer-convergence.md) | 定时任务单写者不变量：租约 + runToken fencing 已闭环 | accepted | 2026-11-27 |
| [0007](0007-local-web-build-completeness.md) | 本地前端构建的完整性判据与 origin 双路径 | proposed | 2026-11-28 |
| [0008](0008-favorite-reachability-contract-freeze.md) | 收藏可达性小批契约冻结：不新增端点 + 两个 kind + sessionId（幂等缺口待裁决） | accepted | 2026-11-30 |

**对应方案条目**：0001 → P-5 / B-13（多实例语义无 ADR）；0002 → A-4；0003 → T-1；0004 → 架构/BFF 白名单等价性工单；0005 → overlay 边界工单；0006 → 定时任务双跑工单。
