# E2E 隔离台账（QUARANTINE）

> 政策唯一来源：[`docs/TESTING-STRATEGY.md` §4 E2E 与 flake 政策](../docs/TESTING-STRATEGY.md)。
> 可执行校验：`node scripts/check-quarantine.mjs --strict`（CI verify-gates 阻断式接线；`--json` 机器可读）。
> **本文件是隔离清单的单一事实源**。根 `quarantine.json` 空占位已于 2026-12-17（P0-34-A Agent 5）删除——双事实源曾让遥测读空账、隔离过期永远报不出来。不要再建第二份清单。

## 当前状态

**当前 0 条隔离用例（空台账）**。表格保留表头与分隔行，`check-quarantine.mjs` 解析到 0 条数据行即 exit 0。
新增隔离时必须在本表追加一行，且同步给用例打 test 级 `{ tag: '@quarantine' }` 标记（或标题 `[quarantine]` 前缀）；`check-quarantine.mjs` 做 tag ↔ 台账双向交叉，任一方向对不上即判红。

## 表格字段（15 列固定，顺序不可改；解析口径 `scripts/lib/quarantine-ledger.mjs`）

| 字段 | 形状要求 | 含义 |
|---|---|---|
| 唯一ID | `Q-` 前缀、不得重复，如 `Q-20261217-01` | 条目唯一标识，关闭后不复用 |
| 测试名 | 非空、不得重复 | 用例标题原文，与带 `@quarantine` 标记的 test 标题精确相等（交叉校验按此对账） |
| 文件:行 | `e2e/foo.spec.ts:123` | 用例所在文件与行号（行号漂移时同步更新） |
| project | `desktop-chrome` / `desktop-chromium` / `mobile-narrow` / `mobile-touch` / `全部` | 失败发生的 Playwright project |
| 首次 flake 日期 | `YYYY-MM-DD` 真实日历日 | 隔离窗口（TTL）起点 |
| 首败 run | 含 CI run id（≥6 位数字或含 run id 的链接） | 首次失败的 CI run，证据锚点 |
| 失败签名 | 非空 | 可判定的失败特征，如 `Timeout 30000ms exceeded` / `Target closed`；单元格内竖线写 `\|` |
| 分类 | `A`–`F` 之一 | A 产品逻辑缺陷 / B 测试代码缺陷 / C 环境资源竞争 / D 网络外部依赖 / E 数据污染并发干扰 / F 证据不足待判定 |
| 最终结果 | 非空；隔离期间填 `待定` | 关闭时回填：已修复 / 已删除（能力缺口）/ 误报撤销 |
| 证据 | 非空 | trace / junit artifact 名、日志链接等可复查证据 |
| 归属人 | 非空 | 负责修复或删除的人；不允许空归属 |
| 修复提交 | 非空；隔离期间填 `待定` | 关闭时回填修复 commit SHA / PR |
| 回归 | 非空；隔离期间填 `待定` | 关闭时回填回归证据（连续运行次数 / CI run） |
| 到期日 | `YYYY-MM-DD` 真实日历日 | TTL：须 ≥ 首次 flake 日期，且 `到期日 − 首次 flake 日期 ≤ 14 天`（§4.3） |
| 关闭依据 | 非空；隔离期间填 `待定` | 关闭时回填判定依据（当初为什么 flake、凭什么认为已根治） |

形状非法（缺列、空字段、日期非法、ID/测试名重复、分类/project/文件:行/首败 run 形状不符）或隔离窗口 >14 天 → `exit 1`；`--strict` 下已过到期日 → `exit 1`。

## 隔离条目

<!-- QUARANTINE_TABLE_START -->
| 唯一ID | 测试名 | 文件:行 | project | 首次 flake 日期 | 首败 run | 失败签名 | 分类 | 最终结果 | 证据 | 归属人 | 修复提交 | 回归 | 到期日 | 关闭依据 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
<!-- QUARANTINE_TABLE_END -->

> 当前 0 条。解析标记之间**只有表头行 + 分隔行**，没有数据行。
> 追加条目示例（不写入台账，仅示意形状）：
> `| Q-20261217-01 | [quarantine] 首页检索 › 微部件召回 | e2e/home-search.spec.ts:42 | desktop-chrome | 2026-12-17 | 50025524275 | Timeout 30000ms exceeded | C 环境资源竞争 | 待定 | junit-quarantine-1 artifact / trace.zip | Tessa | 待定 | 待定 | 2026-12-31 | 待定 |`
> 其中 `2026-12-17 → 2026-12-31` 恰为 14 天，通过；写成 `2027-01-01` 即窗口 15 天 `exit 1`。

## 执行与证据（CI）

- 隔离责任分片 = 分片 1：执行前 `playwright --list --grep @quarantine` 与本台账对账（0 条须空跑声明、junit 0 testcase 合法；条数/标题不符或 junit 缺失 = 基础设施失败判红）；用例本身失败只记账（warning + 台账读数），不阻塞合并。
- 分片 2/3/4 不执行隔离用例，并在 Step Summary 写明跳过原因（责任分片为 1，避免重复跑同一批）。
- 隔离 junit / trace 以 `junit-quarantine-1` / `test-results-quarantine-1` artifact 上传（执行后上传，保留 90 天，与 telemetry JSON 对齐）。

## 到期后怎么办（§4.3 / §4.4）

- 14 天未修复 → **要么修好、要么删除**，并在测试计划里记录「能力缺口」；**不允许无限期隔离**。
- 催收方式：`check-quarantine.mjs --strict`（CI verify-gates + 治理聚合）对已过到期日的条目判红；默认档只提醒。红了的修法是处理条目本身（修好去 tag / 删除用例并回填最终结果、修复提交、回归、关闭依据后销账），不是改判据或顺延到期日。
- 复活：隔离执行连续 5 次运行全绿 → 任何人可提 PR 去掉 tag，附 5 次运行链接；每次复活必须写明「当初为什么 flake」。
- 复活后 7 天内再 flake → **直接删除**该用例，降级为 L3 集成覆盖，**不允许二次隔离**。
