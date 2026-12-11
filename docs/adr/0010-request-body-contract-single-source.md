# ADR-0010 · 请求体契约缺单一事实源：114 处内联 zod 散在 34 个路由文件

- **状态**：proposed（2026-12-01，架构立项；**只立项不实施**，实施需总管排期）
- **上游**：W163（全员检查会）架构域第 ① 条建议、W173 派单
- **取证时点**：2026-12-01 01:0x，`HEAD=c1e370a6`（工作树另有并行会话在途改动，见 §1 注记）

## 问题

响应体有单一事实源，**请求体没有**。

`packages/core/src/rest-responses.ts:2-8`（#487 拆分前行号；实体现位于 `rest-responses/` 目录）自己写着：

> 请求契约早就收敛到了 mcp-schemas 的 zod 定义，但响应体在 OpenAPI 里一直写成「通用 object」……

这句话在写下时可能是真的，但现在只剩前半句的**意图**、没有后半句的**结果**：响应体确实收敛了（`RESPONSE_SCHEMA_BINDINGS` + `scripts/generate-rest-contract-types.mjs` 生成 `rest-contracts.generated.ts`，覆盖率门禁 `check-rest-contract-coverage.mjs` 在拦），而**请求体一路退回成各路由就地 `z.object()`**。

## 现状数字（本次实测，可复现）

```
$ node -e "<遍历 apps/api/src/routes/**/*.ts 统计 /z\.object\(/g>"
files=34 total=114
```

分布（前 8，同一次统计）：

| 文件 | `z.object(` 处数 |
|---|---|
| `apps/api/src/routes/me.ts` | 21 |
| `apps/api/src/routes/crawl-operations.ts` | 13 |
| `apps/api/src/routes/agents.ts` | 8 |
| `apps/api/src/routes/ai-config.ts` | 6 |
| `apps/api/src/routes/favorites.ts` | 6 |
| `apps/api/src/routes/recipes.ts` | 6 |
| `apps/api/src/routes/crawl-sources.ts` | 5 |
| `apps/api/src/routes/collections.ts` | 4 |

> **数字口径注记（必须如实记录）**：同一命令在 2026-11-30 深夜曾量到 `120 处 / 34 文件`，12-01 01:00 复量为 `114 / 34`。差额来自并行会话对 `apps/api/src/routes/crawl-operations.ts` 的在途编辑（`git status` 显示该文件为 `M`），不是统计口径变化。**引用本 ADR 时以「一百多处、34 个文件」为准，精确值随工作树浮动。**

## 为什么这是结构债，而不是「风格偏好」

不是「内联写不优雅」，是三条可验证的失效：

1. **没有跨端消费方**。响应契约能生成前端类型（`rest-contracts.generated.ts` 被 overlay 直接 import），请求体不能——前端只能手写一份形状去对齐，两侧无任何机械校验。典型后果就是本仓库刚发生的那类：前端类型里有 `plugin_rollback_click`、服务端白名单没有，**每次点击静默 400**（已在工作树修复，见 §4 案例）。
2. **守卫只能靠正则刮源码**。事件字典的守卫测试实际做法是：读服务端 `telemetry.ts` 源码 → `indexOf('const EVENT_KINDS = [')` → 截字符串 → `toContain`（`apps/web-overlay/test/home-diy-vault-telemetry-guard.test.ts:126`、`plugin-funnel-denominator-guard.test.ts:258-264`）。**字符串匹配不是类型检查**：改字段名、改顺序、注释掉一行，它都发现不了；反过来，只要有人在注释里写一个 kind 名，它还会假绿。
3. **同一形状被迫写多次**。分页参数、身份头、错误分支这些横切形状，在 34 个文件里各写一遍，改一次口径要改 34 处——实测 `me.ts` 一个文件里就有 21 处。

## 候选方案（≥2）

- **A（采用做样板，不铺开）把「事件字典」这一块提到 `packages/core/src/`**
  `EVENT_KINDS` / `EVENT_OUTCOMES` / 请求体 schema 移入 core，服务端从 core import、前端从 core import 同一份，守卫测试从「刮源码字符串」降级为「跑一遍 schema 校验」。
  代价：core 包多一个模块；`telemetry.ts` 少 20 行。**这是最小可验证样板**，能证明「请求契约进 core + 双侧共享」这条路在本仓库走得通。
- **B（否决·本轮不做）一次性把 114 处全部搬进 core**
  否决理由：① 114 处里有大量一次性后台端点（crawl/admin），搬过去等于给它们凭空造出「稳定契约」承诺，而 `rest-responses.ts:14-16`（#487 拆分前行号）的既定取舍恰恰是「不为全部端点批量补，写一份没人验的 schema 比不写更容易误导」；② 这是一次跨 34 文件的巨型 diff，在**收敛期（工作树大量并行改动）**做，冲突成本远大于收益；③ 没有样板先跑通就铺开，等于赌。
- **C（否决）写脚本自动抽取内联 zod**
  否决：能抽出来的只是语法形状，抽不出「这个字段是不是该公开承诺」的判断。产出会是一堆自动生成、无人审的 schema，正好落进 `rest-responses.ts:14-16`（#487 拆分前行号）警告的那个坑。

## 决策

**只做 A，且只做事件字典这一块。** 其余 100 多处**明确不做**，直到样板跑通并验证收益。

## 不做清单（写死，防止被顺手扩大）

1. **不搬 crawl / admin 系一次性端点的请求体**——它们不是对外契约。
2. **不改任何现有路由的请求校验行为**（不收紧、不放宽），只搬位置。
3. **不动响应契约链**（`RESPONSE_SCHEMA_BINDINGS` / 生成器 / 覆盖率门禁保持原样）。
4. **不引入新依赖**（core 已在用 zod，无需新增）。
5. **不新增「请求契约覆盖率」门禁**，直到样板证明它不会变成第二个假绿守卫。

## 与本仓库其他决策的关系

- 与 ADR-0003（覆盖率阈值单一事实源）同构：都是「同一件事只能有一处定义」。
- 与 ADR-0008 直接相关：`first_visit_navigation` 的 `EVENT_KINDS` 增补若按现状落在 `telemetry.ts`，就是第 115 处内联；若先做 ADR-0010 的样板，它会是第一块搬进 core 的。**两者谁先做，需要总管排期决定**——若首访埋点先上，样板就顺带把它一起搬，不要分两次。

## 代价 / 回滚 / 影响面

- **代价**：`packages/core/src/` 新增一个事件字典模块；`telemetry.ts` 改 import；前端 `navhub-api.ts` 的常量数组改为 re-export；守卫测试改为运行时断言。
- **回滚**：core 模块删掉、`telemetry.ts` 恢复内联即可，无数据迁移、无 API 形状变化。
- **影响面**：`packages/core`、`apps/api/src/routes/telemetry.ts`、`apps/web-overlay/src/lib/navhub-api.ts`、3 个守卫测试文件（`home-diy-vault-telemetry-guard.test.ts`、`me-overview-settings-parity-guard.test.ts`、`plugin-funnel-denominator-guard.test.ts`）。**不涉及数据库、不涉及生成链。**

## 附：一个正在发生的真实案例（说明为什么值得做）

`plugin_rollback_click` 的完整链路，本次实测：

| 环节 | 文件:行 | 状态 |
|---|---|---|
| 前端发送 | `apps/web-overlay/src/lib/navhub-api.ts:2654` `trackPluginEvent('plugin_rollback_click', …)` | 有 |
| 前端类型 | `navhub-api.ts:3098` 联合类型含该值 | 有 |
| 服务端白名单 | `apps/api/src/routes/telemetry.ts:39` | **曾有缺口，已在工作树补上**（`git diff HEAD` 可见该行为未提交改动） |
| 守卫测试 | `apps/web-overlay/test/plugin-funnel-denominator-guard.test.ts:248,262` | **仍只校验 2 个 kind**（`plugin_install_click`、`plugin_uninstall_click`），第 3 个没被守住 |

也就是说：**白名单靠人肉补上了一次，守卫还没跟上**。这正是「无单一事实源」的典型形态——修复靠自觉，防回归靠不住。若事件字典进了 core，这一整类问题在编译期就消失了。
