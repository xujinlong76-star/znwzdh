# W314 · /brief 时间线 AC 可测性第三签（测试工程师）

> 只读审两份 SPEC、只写本判定表；未改 SPEC 本体、未改代码、未 commit/push。
> **先纠一个数（证据驱动）**：任务书说「11 条 AC（D1-D4/S1-S4/M1-M3/P1-P3）」——这个枚举其实是 **4+4+3+3=14 条**；PRD §2 实测 `AC-D1..D4 / S1..S4 / M1..M3 / P1..P3` 共 **14 行**（判定表全覆盖 14）。契约 §5 的「8/11」指 D/S/M 11 条里契约覆盖 8 条，P1-P3 属前端/门禁范畴、契约不越界。本判定表按 14 条逐条审，并单独说明 11 条口径。

## 1. 判定表（14 条）

判定等级：【可测·通过】断言方式明确、可机器判、不依赖人工目测；【可测·需补断言细节】方向可测但契约/PRD 的断言描述还缺可执行细节；【不可测·需改写】当前表述无法机器判。

| AC | 判定 | 理由 / 断言方式（可执行化） | 契约 §5 映射一致性 |
|---|---|---|---|
| D1 按 date 分组、取自 `daily_briefs.date` | **可测·通过** | 造 3 天 brief 行 → 断言 `days[].date` 三组等于插入值且 Asia/Shanghai `YYYY-MM-DD`；DOM 日期头数=3（e2e 可验）。源码锚 `driver.ts:504-510` | §1.3 date 原值 ✅ 一致 |
| D2 不复用 hotlist_entries | **可测·通过（附源码级钉法，见 §2 难点）** | 源码断言 `listDailyBriefs` 与 route 文件内无 `FROM hotlist_entries`；变异（插入该 SQL）必红。repo 现状 `hotlist.ts:30/74/82` 有该串，但**新文件**不得有 | §3 R3 明文禁令 ✅ 一致 |
| D3 新收录如实标注日期 | **可测·通过** | `newSitesScope` 原样透传；断言 today/recent 两分支 payload 与记录一致（单测 + API 响应） | §1.3 scope 原样 ✅ 一致 |
| D4 开场白不编造 | **可测·通过** | `openingMode='template'` 时断言 opening 等于模板句、不含虚构站名；AI 模式原样透传 | §1.3 openingMode ✅ 一致 |
| S1 空态文案 | **可测·通过** | 空库 GET /history → 200 + `days:[]`（契约 §1.4）；前端 `getByText('还没有历史简报…')` 可见且无 `role=alert` | §1.4 空表 200 ✅ 一致 |
| S2 加载态骨架 | **可测·需补断言细节** | 纯前端、不涉契约；断言「骨架存在 + `aria-busy=true`」需定义加载中如何被稳定捕获（起一人为慢响应 mock，或用 `route` 延迟 200ms），否则真实环境瞬间完成无法断言 | §5 标注「不涉契约」✅ 一致；断言细节由实施期补 |
| S3 降级不冒充数据 | **可测·通过（故障注入方案见 §2）** | 模拟 DB 故障 → 断言非 200 且 body 不含 `days:[]`；前端降级壳文案可见 | §1.4 500 不降级 ✅ 一致 |
| S4 与 today 同源同日期 | **可测·通过** | 同一天断言 `/history` 的 `days[0].date` == `/brief/today` 的 `date`（同格式同源）；造一条已知 date 记录 | §1.3 date 同源 ✅ 一致 |
| M1 数字必须实算 | **可测·通过** | 契约 R2 不返回计数（风险从源头消除）；前端断言只用 `newSites.length`，改 N 不恒等、删实算路径必红——参照 W294 displayed-counts 语义钉法（不钉字面量、不做数字恒等） | §3 R2 ✅ 一致，且更严 |
| M2 ≤0 退回不写数字 | **可测·通过** | 空数组时断言 description 不含 `共 \d+ 天` 数字串；负/0 路径单测 | §3 R2 ✅ 一致 |
| M3 不改现有 metadata | **可测·通过** | 断言 `brief/page.tsx` 的 TITLE/DESCRIPTION 常量逐字不变（源码字符串精确匹配，不用 toContain 子串） | §5「契约不触碰 metadata」✅ 一致 |
| P1 四页基线门禁 EXIT=0 | **可测·通过** | `node scripts/check-first-screen-baseline.mjs --base <同机>` EXIT=0，四页 max≤阈值（W301 已实跑门禁与变异） | §5「不涉本契约、实施期门禁」✅ 一致 |
| P2 `/brief` HTML ≤ 改造前×2 | **可测·需补断言细节** | 「改造前实测值实施时先采样入档」——必须先把基线写进 `scripts/perf/first-screen-baseline.json` 的 `/brief` 条目（当前基线**只有 4 页、无 /brief**），否则阈值无来源；断言方式：同机 3 次采样 max ≤ 基线×2 | §5「不涉本契约」✅ 一致；**缺基线条目**是实施前置 |
| P3 不移除 noindex 口径 | **可测·通过** | 断言 `/brief` metadata 的 `robots` 口径逐字不变（源码级 + 渲染 HTML meta 双重） | §5「不涉本契约」✅ 一致 |

**汇总**：14 条中【可测·通过】12、【可测·需补断言细节】2（S2 加载态捕获方式、P2 /brief 基线条目缺失）、【不可测·需改写】0。契约 §5 的 8/11 与逐条映射**无矛盾**；11 条口径 = D/S/M 11 条，P1-P3 由门禁验，符合契约边界。

## 2. 三个难点的可测性方案

### 难点 1 · AC-D2 源码级断言怎么钉（参照 W306 同型 source-pin）
1. 测试读 `packages/store/src/repository/hotlist.ts`（或实施新增的 `listDailyBriefs` 所在文件）与 route 实现源码文本；
2. 用**精确匹配** `/FROM\s+hotlist_entries/i` 断言 `not.toMatch`——不用 `toContain` 子串（子串会漏大小写/空白变体）；
3. 锚定到**函数体**：先定位 `export async function listDailyBriefs` 到其闭合大括号的切片，只在该切片内断言无 `FROM hotlist_entries`——避免「仓库别处合法使用 hotlist_entries 当前快照」误伤（repo 现状 `hotlist.ts:30/74/82` 就有三条合法使用）；
4. 变异自检（实施期）：往函数体插入 `SELECT * FROM hotlist_entries` → 断言必红、还原 sha 三方一致。这与 W290/W294 的 source-pin 同型（钉机制、不钉展示字面量）。

### 难点 2 · AC-S3 故障注入怎么造（模拟 DB 故障→断言非 200）
- **首选 API 层单测**（快、确定）：`vi.spyOn(repo, 'listDailyBriefs').mockRejectedValue(new Error('DB down'))`，`app.inject GET /api/brief/history` → 断言 `statusCode >= 500` 且 `body.days === undefined`（绝不能是 `days:[]`）。
- **备选真库隔离**：临时 SQLite 文件设只读权限/损坏句柄，或子进程持有独占锁模拟不可达；断言同上。
- 前端侧：用 `page.route('**/api/brief/history', route => route.fulfill({status:500, body:'...'}))` → 断言降级壳「每日简报暂时不可用」可见、时间线区不冒充数据（AC-S3 页面表现）。
- 关键判据：**故障 ≠ 空表**。空表是 200+days:[]（AC-S1），故障是 500+无 days——两者断言必须分开，不能把 500 降级成空数组（契约 §1.4 已明文）。

### 难点 3 · 性能 AC 的同机 A/B 口径（与 W301 门禁同源）
- P1 直接复用 `node scripts/check-first-screen-baseline.mjs`（W301 门禁，机器指纹不符即拒绝跨机比，阈值=基线 max×2 来自 3 次采样证据）。
- P2 在 `/brief` 上套同款方法：先把 `/brief` 加进基线 JSON（4 页 → 5 页），用 `--update` 在同机采样 3 次取 max 入档；断言改造后 `/brief` max ≤ 改造前基线×2。同机两次取中位观察波动并写进实施报告（W301 已证 /search 冷/热 spread 183% → 用 max 不用 median）。
- 禁止跨机比数字、禁止紧阈（阈值必须有 3 次采样定幅证据）——与 W301 §1 同纪律。

## 3. 待补断言细节（不阻塞签字，实施前落地）
1. **S2**：定义「加载中」的稳定捕获方式（mock 慢响应或 route 延迟），让骨架+aria-busy 断言可重复，不靠碰运气。
2. **P2**：实施第一步先把 `/brief` 采样入 `scripts/perf/first-screen-baseline.json`（当前只有 4 页），否则「改造前实测值」无来源，AC-P2 不可判。

## 4. 签字
测试工程师（AC 可测性）：**已签 ✅（2026-12-02）**——14 条逐条可测、无不可测项；2 条需补断言细节属实施前置，不构成签字阻断。契约 §5 映射与 AC 一致，双口径 R2 纪律与 W290/W294 实测一脉相承。三签齐，可放行实施。

## 补遗（W316）· AC-S2 加载态「慢响应捕获」可测性方案

问题：真实环境 /api/brief/history 常秒回，时间线骨架 + aria-busy=true 可能只存在几毫秒——测试若直接 goto 后断言，几乎必然在骨架卸载后才开始查，断言恒假红/恒假绿（取决于 timing），不是稳定可机器判的测试。这就是 W314 把 S2 标【可测·需补断言细节】的原因。

方案 A（首选，Playwright 拦截延迟）：用 page.route("**/api/brief/history", async route => { await sleep(1500); await route.continue() }) 把响应人为延迟 1.5s，把骨架存在窗口拉长；在 page.goto("/brief") 进行中（不 await）就断言骨架 testid 可见 + [aria-busy=true] 存在，await 导航完成后再断言骨架消失。关键：断言必须发生在发起导航后、骨架卸载前，用 route 延迟把瞬态变成可控窗口，而不是 sleep 碰运气。

方案 B（API mock delay，单元层）：vi.mock("@/lib/server/brief", () => ({ loadBriefHistory: () => new Promise(() => {}) })) ——永远 pending 的 Promise 让加载态永久保持，断言骨架/aria-busy 稳定可见；适合不需真浏览器的 loader 层验证。

为什么瞬间完成会让断言失效：骨架是「请求进行中」的暂态 UI，生命周期=请求耗时。耗时≈0 时用普通 expect 捕获，捕获时刻与 UI 状态强相关（race），同一代码可能这次绿下次红——违反「可机器判、可重复」的 AC 可测性要求。人为延迟把暂态变成可控窗口是修复，不是放宽断言。

实施期引用：前端在时间线加载态测试直接用方案 A；方案 B 作 loader 层兜底。两方案都不断言具体文案（不钉字面量），只断 aria-busy 语义 + 骨架存在/消失。

## 补遗（W316）· AC-P2 前置已完成

scripts/check-first-screen-baseline.mjs 的 PAGES 已加入 /brief，3 次采样入 scripts/perf/first-screen-baseline.json：640067 / 640067 / 640067，median=640067、阈值=max×2=1280134；既有 4 页阈值一字未动。门禁 5 页连跑两次全 PASS（/brief 640067 vs 639938，波动 129）。实施期断言「改造后 /brief max ≤ 1280134」即可，同机 A/B 口径与 W301 同源。
