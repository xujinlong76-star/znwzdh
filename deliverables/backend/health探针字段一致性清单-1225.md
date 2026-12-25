# health 探针字段一致性清单（W1012 · 2026-12-25，纯只读）

- 基 `898b606c44315106f16eafa3007243bb60aba5d5`；复用 `wt-dsh-hub-502-guard-1225` / `test/dsh-hub-502-guard-1225`。
- 对比对象：API `apps/api/src/routes/health.ts`；Web 基线 `apps/web-overlay/src/app/api/health/route.ts`（898b606c）；Web 已落地 W898 `427cf8fc14350fd9e5163fb0fb6fbe75d027db5d`（`wt-dsh-health-1225`）。
- 未改任何 apps/、packages/ 源码或测试；无测试命令；只读命令 exit code 见文末。

| 字段 | API 产出（health.ts） | Web 消费（route.ts） | 差异 / W898 后残余 | 影响 |
|---|---|---|---|---|
| `ok` | `:72` 硬编码 `true` | W898 `:120` `ok:!dbDown`；GET `:170,181` 匿名/明细 `ok:true` | API 恒 true；Web `hub.ok` 已读 db，但 GET `ok` 仍是存活语义 | W934 H6 RED 守卫未激活（API `db.ok:false` 仍匿名健康） |
| `status` | 无 | GET `:171,173` `ok`\|`degraded`；`:187` `strict=1`→503 | API 无三态字段 | H6 草案待另单；Web 已能报 degraded |
| `build.sha/version` | `:19-25` 正则校验，非法→`null`；`:73` | `:53-59` 同正则；`:176,181` | 一致；非法/缺失均 fail-open | W839 H1 仍待部署门禁拒绝 |
| `mode` | `:74` `ctx.config.mode` | `:123` `typeof body.mode==='string'?...:null` | 一致（未知→null） | 无 |
| `db.ok` | `:36-43` `cachedSiteStats` 失败→`false`；`:76` | `:116,124` `db: boolean\|null`；W898 `:118,130` `dbDown`/`reason` | **W898 已修**：`db.ok:false`→Web `hub.ok:false`+`status:'degraded'`+`strict=1` 503；`db=null` 保持未知 | 中枢 DB 故障已可被 Web 就绪探针感知 |
| `capabilities.semantic/fts/llm` | `:75` + `context.ts:233-241` | `:125-129` `boolOrNull` | 一致；均不进 `status` | 能力降级仅建议位（W886 H9） |
| `capabilities.notes` | `context.ts:208,151,124,177` | `:117,130` 过滤非字符串 | 一致 | 纯诊断文案 |
| `stats` | `:37,77`（6 个 COUNT） | 未消费（`:61-65` 类型未声明） | 未映射 | Web 不展示计数；无契约破坏 |
| `warnings` | `:46-49,78`（`sites=0`） | 未消费 | 未映射 | 空库在 Web 匿名面不可见 |
| `navSnapshot` | `:58-70,79`（version/triggersMissing/cached/ttlMs） | 未消费 | 未映射 | 触发器缺失在 Web 面不可见 |
| `embedding.cache` | `:80` | 未消费 | 未映射 | 仅内部诊断 |
| `degradedReasons` | 无 | 无 | API/Web 均缺 | W886 H6/H9 残余，匿名面无原因码 |
| 缓存/超时 | `:33` `maxAge:15` | `:40` 3s 超时、`:43` 15s 缓存、`fromCache` | 有界一致；Web `fromCache` 仅明细可见 | 故障/恢复最长 15s 观测滞后 |

**残余差异小结**：① API 层仍无 `status`/`degradedReasons`，`db.ok:false` 未反映到 `ok`（W934 RED 守卫待激活）；② `stats`/`warnings`/`navSnapshot`/`embedding` 四字段 Web 未消费，属单向超集而非冲突；③ `build` 非法值 fail-open 与 H1 冲突未解。

**只读命令与 exit code**：`git rev-parse HEAD`→0（`898b606c4`）；`git status --porcelain=v1`→0（空）；`Get-Content apps/api/src/routes/health.ts`→0；`Get-Content apps/web-overlay/src/app/api/health/route.ts`→0；`git -C wt-dsh-health-1225 rev-parse HEAD`→0（`427cf8fc1`）。
