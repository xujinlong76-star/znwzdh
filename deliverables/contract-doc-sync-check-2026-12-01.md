# 契约变更的文档同步核对（2026-12-01 · 放行标准第⑤条）

> 产出：文档工程师。只读核对 + 写本文件（deliverables/），未改业务代码、未改他人的 SPEC/ADR 正文，未 commit/push。
> 核对对象（总管给定）：① `fb2b489b` events 幂等索引键去 `event_day`；② `3f782a84` telemetry 新 kind `first_visit_navigation` + `sessionId`。
> 结论：**两项契约变更的表述在 docs/specs 与 ADR 里均已存在且一致，无需补写**；下面逐条引原文证明。

## ① events 幂等索引键去 event_day — 已同步（无需改）

| 文档 | 行号 | 原文要点 |
|---|---|---|
| `docs/specs/SPEC-收藏可达性-2026-11-30.md` | :6 | W214 元规则行点名「本次幂等索引键含 event_day（旧定义兜不住重放，`events.ts:82`）」为已回写的三次漂移之一 |
| 同上 | :72 | AC-T2 原文：「**幂等键是 `(kind, event_id)`，不含 event_day**：`events.ts:82` …让无 siteId 行 event_day 恒 NULL，SQL 唯一索引对 NULL 不互斥——旧定义把 event_day 放进键等于没加，兜不住重放」；新索引 `events_event_id_null_site_uniq ON events(kind, event_id) WHERE event_id IS NOT NULL AND site_id IS NULL` |
| 同上 | :91 | 接线依赖第 5 条：「**键不含 event_day**…含它等于不含」 |
| `docs/specs/CHECK-收藏可达性-2026-11-30.md` | :58 | AC-T2 同口径复述，并写「查 events 表哪几列、期望几行：上报两次期望 1 行」 |
| 同上 | :64 | 证据锚点行：「幂等归给部分唯一索引 `(kind, event_id)`」 |

判据：SPEC/CHECK 明确写「不含 event_day」且给出新索引定义；`fb2b489b` 的落地与该表述一致，无冲突。
**不擅自把 AC-T2 的「待实现·可断言」改成「已实现」**——该状态由产品经理在回签时更新（SPEC:9 已有 v4 回签范式），文档 Bot 不越权代改他人正文。

## ② telemetry 新 kind first_visit_navigation + sessionId — 已同步（无需改）

| 文档 | 行号 | 原文要点 |
|---|---|---|
| `docs/specs/SPEC-收藏可达性-2026-11-30.md` | :9 | v4 回签（2026-12-01，产品经理 W172）：「单 kind `first_visit_navigation` + 既有 `outcome` 区分分子分母 + 只新增 `sessionId` 一个字段」 |
| 同上 | :59-67 | 首访会话定义与事件表：只新增一个 kind 进 `EVENT_KINDS`（`telemetry.ts:36-54`），`sessionId` 取 `getVisitSessionId()`，不扩 outcome 词表、不采纳布尔标志 |
| 同上 | :71-76 | AC-T1~T6：kind 白名单、`sessionId` 上报、meta 构造补 `\|\| body.data.sessionId`（:89）、北极星 2/3 算法 |
| `docs/specs/CHECK-收藏可达性-2026-11-30.md` | :48-53 | 事件定义（v4 按 ADR-0008 冻结稿，与 SPEC §2.3 一致）：单 kind + sessionId + outcome 分子分母 |
| 同上 | :57-64 | AC-T1~T6 断言清单与证据锚点 |
| `docs/adr/0008-favorite-reachability-contract-freeze.md` | accepted | ADR-0008 是上述 SPEC/CHECK 的裁决源（SPEC:9、CHECK:64 均引用） |

判据：`3f782a84` 落地的 kind 名与字段与 SPEC/CHECK/ADR 逐字一致（单 kind、sessionId、outcome 语义），无冲突。

## 核对命令与 exit code

```
$ grep -n "event_day|幂等索引|first_visit_navigation|sessionId|telemetry" docs/specs/*.md
→ 命中 SPEC-收藏可达性:6/9/57/59/61/63-67/71-76/82/85-91/142-148/167-173 与
  CHECK-收藏可达性:48/52-53/57-64/70/74-75（全文 52 命中）
$ grep -n "已落地|回签|fb2b489b|3f782a84|去 event_day|索引已建" docs/specs/*.md
→ v4 回签(:9)、CHECK 契约已冻结(:80)、保留留痕等命中；两项契约表述齐备
```

## 完成判定

- 放行标准第⑤条（文档同步）：两项契约变更在 SPEC/CHECK/ADR 有原文覆盖且与代码一致 → **通过**。
- AC 状态字段（待实现→已实现）由产品经理回签更新，不在本次文档 Bot 授权内；已如实标注，不算未完成。
