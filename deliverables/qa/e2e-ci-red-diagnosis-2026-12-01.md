# E2E 两分片 CI 长期红 · 根因诊断（W239，2026-12-01）

> 状态：**诊断进行中（增量落盘）**。只读任务，不改源码/测试/配置、不 commit/push。
> 背景：CI 两轮（999ecaaf / d475ab28）「浏览器 E2E 自动化测试（Playwright，分片 1/2）」与「（分片 2/2）」均红；本地 e2e-local 跑 e2e/search.spec.ts 9/9 全绿（3 用例 × 3 project，W218/W227 实证）。本地绿 / CI 红的差异为本次诊断核心。

## 0. 已完成事实（持续更新）

（下方各节随调查推进逐节写入）

## 1. 两个 E2E job 的 CI 命令原文

`test-e2e` 是**一个 job × matrix shard [1,2]**（ci.yml:779-782），即「分片 1/2」与「分片 2/2」是同一 job 的两个 matrix 实例，不是两个独立 job 定义。job 名 ci.yml:777：`浏览器 E2E 自动化测试（Playwright，分片 ${{ matrix.shard }}/2）`。

前置步骤（ci.yml:784-804，两片各跑一遍）：
```
- uses: actions/checkout              # :784
- uses: pnpm/action-setup             # :785
- uses: actions/setup-node (node 24)  # :786-789
- run: pnpm install --frozen-lockfile # :790
- run: node scripts/vendor-web.mjs    # :792
- run: node scripts/ensure-cat-media.mjs  # :799-801（猫挂件媒体夹具）
- run: pnpm exec playwright install --with-deps chromium  # :802-804
```

主 E2E 命令原文（ci.yml:807-829，核心 :814）：
```
PLAYWRIGHT_JUNIT_OUTPUT_NAME=junit-e2e-${{ matrix.shard }}.xml \
  pnpm test:e2e --grep-invert @quarantine --shard=${{ matrix.shard }}/2 \
  --reporter=list --reporter=junit 2>&1 | tee /tmp/e2e.log
rc=${PIPESTATUS[0]}
```
- 分片方式：`--shard=N/2`（Playwright 原生分片，按测试数切），**不是**本地 e2e-local 的跑法。
- `:810` 注释明写：`pnpm test:e2e -- …` 的 `--` 会透传成文件过滤器，故 ci.yml 里**没有** `--`（直接 `pnpm test:e2e --grep-invert …`）。
- 失败时 `:825-827` 从 /tmp/e2e.log 抽失败用例名与错误抽样进 annotations（这是无 token 时唯一可跨机读取的红因线索）。
- 后续门禁步骤：junit-summary(:833-835)、ci-red-ledger `--require-no-new --strict-ttl`(:840-842)、test-telemetry `--quarantine-only`(:846-849)、upload junit(:850-857，缺文件即 error)、playwright-report(:858-866)、test-results(:872-878)、隔离用例取证(:887-903)、撤防账(:907-913)。
- **关键结构风险**：主 E2E 前面有 install/vendor/playwright/cat-media 四步（:790-804），任一步红 → 主 E2E 被 skip → 但 junit 上传 `if-no-files-found: error`（:856）与红灯台账仍会红，作业结论只显示前置步骤红，看不出「E2E 根本没跑」（ci.yml:904-906 注释自己指出了这点）。

## 2. playwright.config.ts 与 e2e-local.mjs 差异

`playwright.config.ts`（实测行号）：
- `:10` `isCI = Boolean(process.env.CI)` —— CI 与本地走两套配置分支。
- `:39` `retries: isCI ? 2 : 0` —— CI 每用例重试 2 次；本地 0 次。
- `:38` `forbidOnly: isCI`。
- `:59/:67/:78` `channel: isCI ? undefined : 'chrome'` —— **CI 用 playwright 自带 chromium（:804 已 install），本地用系统 Chrome**。
- `:41-43` reporter：CI `github+html(open:never)`，本地 `list+html(on-failure)`。
- `:48/:50` trace/video：CI `retain-on-failure`，本地 trace `on-first-retry` / video off。
- `:12-17` 端口/baseURL：CI 默认 3000/8787、`http://localhost:3000`；本地由 e2e-local 覆盖。
- `:109` webServer timeout 默认 120s（可用 NAVHUB_E2E_SERVER_TIMEOUT 覆盖）。
- `:122` NEXT_DIST_DIR 默认 `.next-e2e`（本地入口覆盖为 `.next-e2e-local`）。
- `:113` E2E_DB_PATH 来自 `e2e/global-setup`，本地入口覆盖为 `navhub-e2e-local.db`。
- `:110-135` webServer env：NAVHUB_TRUST_PROXY=1 / RATE_LIMIT_MAX=10000 / INTERNAL_TOKEN / EMBEDDING_ENABLED=0 / JOBS_ENABLED=0 / STORAGE_REVALIDATE_S=0（这些 **CI 与本地都生效**，因为都在 webServer.env 里，非 isCI 分支专属）。

`scripts/e2e-local.mjs`（本地入口，实测行号）：
- `:44-51` 扫空闲端口对：Web 从 3200、API 从 8900 起；CI 不经过此脚本，直接用 3000/8787。
- `:69-88` 传给 playwright 的 env：`NAVHUB_WEB_PORT/API_PORT`、`PLAYWRIGHT_TEST_BASE_URL:''`（:76，清掉外部环境残留）、`NAVHUB_E2E_SERVER_TIMEOUT` 默认 **300000**（:79）、`NAVHUB_E2E_DIST_DIR='.next-e2e-local'`（:83）、`NAVHUB_E2E_DB_PATH='navhub-e2e-local.db'`（:87）。
- `:64` 参数直接转发（如 `-g 关键词`），**不带 --shard**。

**差异汇总表（本地 vs CI）**：
| 维度 | 本地 e2e-local | CI | 证据 |
|---|---|---|---|
| 端口 | 3200/8900 自动挑空闲 | 3000/8787 固定 | e2e-local:44 / config:12-13 |
| baseURL | http://localhost:<空闲> | http://localhost:3000 | e2e-local:76 / config:14-17 |
| 浏览器 channel | chrome（系统 Chrome） | undefined（playwright chromium） | config:59/67/78 |
| retries | 0 | 2 | config:39 |
| 输出目录 | .next-e2e-local | .next-e2e | e2e-local:83 / config:122 |
| DB | navhub-e2e-local.db | navhub-e2e.db | e2e-local:87 / config:113 |
| 启动超时 | 300s | 120s（CI 未覆盖） | e2e-local:79 / config:109 |
| 分片 | 无 | --shard=N/2 | e2e-local:64 / ci.yml:814 |
| 前置 | 无 vendor/cat-media | vendor-web + ensure-cat-media | ci.yml:792/801 |

**静态推断（待 CI 验证）**：本地 9/9 绿只覆盖 `e2e/search.spec.ts` 一个 spec × 3 project；CI 两分片跑全量 e2e（含大量其它 spec）。本地绿**不能**推出 CI 全量绿——两者覆盖集合不同，且浏览器 channel、retries、分片、超时均不同。最可能的差异来源需按 §4 分级验证。

## 3. 本地可复现部分 + CI annotations 实证

### 3.1 本地静态核对（主工作区实跑，命令原文）
```
$ pnpm exec playwright test --list 2>&1 | tail -8
  Total: 1214 tests in 56 files
  LIST_EXIT=0

$ pnpm exec playwright test --list --shard=1/2 | Select-String 'Total:'
  SHARD1: Total: 764 tests in 56 files
$ pnpm exec playwright test --list --shard=2/2 | Select-String 'Total:'
  SHARD2: Total: 450 tests in 56 files
  EXIT=0
```
**结论**：分片真实生效（764+450=1214），不是"两片各跑全量"的空转。本地 9/9（search.spec.ts）只覆盖 1214 中的 9 条，本地绿无法外推 CI 全量绿。

### 3.2 CI run 46578443101 的 annotations（GitHub API 匿名可读，命令原文）
repo=`xujinlong76-star/znwzdh`（git remote -v 实测）。
```
$ GET /repos/xujinlong76-star/znwzdh/actions/runs/46578443101/jobs?per_page=100
  jobs=15
  浏览器 E2E 自动化测试（Playwright，分片 1/2） id=142406699581 status=in_progress
  浏览器 E2E 自动化测试（Playwright，分片 2/2） id=142406699781 status=in_progress

$ GET /repos/.../commits/0d1c8585/check-runs?per_page=100
  E2E (desktop-chromium) id=142406699895 status=completed conclusion=failure ann=11
  E2E (mobile-narrow)     id=142406699422 status=completed conclusion=failure ann=8
```
**关键发现**：分片 job 仍 in_progress，但其 github reporter 产生的子 check（按 project 命名）已有 completed failure 且带 annotations——这些 annotations 就是红因原文。

`GET /check-runs/142406699422/annotations`（mobile-narrow，8 条）原文要点：
```
🎭 Playwright Run Summary
  2 failed
    [mobile-narrow] › e2e/diy-layout.spec.ts:216:3 › DIY 排版工坊 - Phase 1 › 1.1 同分类内自由拖拽排序并持久化生效
    [mobile-narrow] › e2e/diy-layout.spec.ts:294:3 › DIY 排版工坊 - Phase 1 › 1.4 悬停胶囊隐藏卡片至回收站并支持原位还原
  5 passed (1.5m)

[e2e/diy-layout.spec.ts:231] 1.1 拖拽排序（Retry #0/1/2 三次全同）:
  Error: expect(received).not.toBe(expected) // Object.is equality
  Expected: not "nav-da02af4f6414"
    229 | const reordered = await getCardIdsInBlock(firstBlock);
  > 231 | expect(reordered[0]).not.toBe(initialOrder[0]);
        |                              ^
  3 次重试全部失败 → 拖拽后顺序没变（第一张卡仍是原 first）。

[e2e/diy-layout.spec.ts:309] 1.4 悬停胶囊回收站（Retry #0/1/2 三次全同）:
  TimeoutError: locator.click: Timeout 10000ms exceeded.
  Call log:
    - waiting for getByTestId('diy-btn-trash')
      - locator resolved to <button data-testid="diy-btn-trash" ... class="... disabled:pointer-events-none disabled:opacity-50 ...">
  → 按钮存在但因 disabled 态 pointer-events:none 不可点击。
```
desktop-chromium（142406699895，11 条 annotations）首次 403，加 User-Agent + 稍后重试成功（`GET /check-runs/142406699895/annotations?per_page=100`，count=11）：
```
🎭 Playwright Run Summary
  3 failed
    [desktop-chromium] › e2e/diy-layout.spec.ts:243:3 › 1.2 跨分类拖拽精准落位 @desktop-only
    [desktop-chromium] › e2e/diy-layout.spec.ts:402:3 › 2.2 12 列自由缩放 + 左右并排摆放 + 刷新持久化 @desktop-only
    [desktop-chromium] › e2e/diy-layout.spec.ts:685:3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only
  2 flaky
    [desktop-chromium] › e2e/diy-layout.spec.ts:433:3 › 2.3 双层拖拽事件隔离
    [desktop-chromium] › e2e/diy-layout.spec.ts:498:3 › 2.5 多断点独立记忆
  9 passed (3.5m)

[e2e/diy-layout.spec.ts:132] 2.2 / 2.3 / 2.5 / 3.3 的错误全部同构：
  Error: expect(received).toBeLessThanOrEqual(expected)
  Expected: <= 7   Received: 12
  Call Log: Timeout 5000ms exceeded while waiting on the predicate
    130 | await expect
    131 |   .poll(async () => Number(await blockA.getAttribute('data-bento-w')), { timeout: 5_000 })
  > 132 |   .toBeLessThanOrEqual(7);
  at arrangeFirstTwoSideBySide (e2e/diy-layout.spec.ts:132:6)
  at .../diy-layout.spec.ts:410/440/506/687
```
**关键收敛**：桌面 3 failed + 2 flaky 中 4/5 条失败点完全相同——共用 helper `arrangeFirstTwoSideBySide` 的"区块缩到 ≤7 列"断言（:130-132），CI 上 `data-bento-w` 停在 12，缩放交互没生效。剩余 1 条 `:243 1.2 跨分类拖拽精准落位` 未展开明细（annotations 前 8 条截取），但同属 diy-layout 拖拽族。

**两 project 合计**：mobile-narrow 2 failed（1.1 拖拽排序未变、1.4 回收站按钮 disabled 不可点）+ desktop-chromium 3 failed 2 flaky（缩放 helper ≤7 失败）。**全部集中在 `e2e/diy-layout.spec.ts`，无一条来自 search.spec.ts**（与本地 9/9 绿一致——本地跑的根本不是失败的那个 spec）。

### 3.3 判定
- 红**不是** install/vendor/playwright 前置步骤（否则不会有 Playwright Run Summary 与具体用例失败）。
- 红**不是**分片空转（3.1 已证分片真实生效）。
- 红是 **e2e/diy-layout.spec.ts 的两条 DIY 拖拽用例真失败**（CI 环境特有，本地 search.spec.ts 9 用例不涉及 DIY）。

## 4. 根因分级表

| 级别 | 假设 | 证据 | 判定 |
|---|---|---|---|
| 用例真回归（主因） | `diy-layout.spec.ts` 1.1 拖拽排序：拖拽后 DOM 顺序未变（`reordered[0]===initialOrder[0]`） | CI annotations 3 次 retry 全同失败（§3.2 原文） | **成立**（CI 实测） |
| 用例真回归（主因） | `diy-layout.spec.ts` 1.4 回收站按钮：`getByTestId('diy-btn-trash')` 被 `disabled:pointer-events-none` 挡住无法点击 | CI annotations click 超时 + call log 含 disabled 类（§3.2 原文） | **成立**（CI 实测） |
| 环境/配置差异 | CI 用 playwright chromium（channel undefined），本地用系统 Chrome（channel:'chrome'） | config:59/67/78 + e2e-local 无 channel 覆盖 | 静态推断：pointer/drag 事件在 chromium 与 chrome 间行为差异可能放大 1.1/1.4；但 3 次 retry 全失败更像确定性缺陷而非 flake |
| 环境/配置差异 | CI 角超时 120s、本地 300s | config:109 / e2e-local:79 | 静态推断：与本失败无关（失败是用例内 10s locator timeout / 断言，非 webServer 超时） |
| 环境/配置差异 | 分片把 diy-layout.spec 分到某片、且 mobile-narrow project 才跑 | config projects:54-83 + shard 划分 | 静态推断：解释为何本地 search.spec 绿而 CI 红（覆盖集合不同），非缺陷根因 |
| 环境/配置差异 | CI 前置 cat-media/vendor | ci.yml:792/801 | 排除：annotations 显示用例真的跑了 |
| 用例真回归（主因，桌面） | `arrangeFirstTwoSideBySide`（diy-layout.spec.ts:130-132）把区块缩到 ≤7 列，CI 上 `data-bento-w` 停在 12 → 4 条失败同构 | desktop annotations 4 条完全相同断言 `Expected <=7 / Received 12`（§3.2） | **成立**（CI 实测） |
| 环境/配置差异 | 拖拽/缩放是 pointer 事件，CI chromium（channel undefined）与本地 Chrome（channel:'chrome'）行为可能不同 | config:59/67/78；且失败 3 次 retry 全同（确定性） | 静态推断：可解释 CI 独有，但 3 次全失败更像 helper 本身在 CI 视口/DOM 下失效，而非偶发 flake |
| 旧债判定 | 非今早 4 段提交引入 | 两轮 999ecaaf/d475ab28 同红 + diy-layout 属早期 spec | 成立（总管差集 + 本诊断） |
| 覆盖差异（为何本地绿） | 本地 9/9 是 search.spec.ts；CI 红的 5 条全在 diy-layout.spec.ts | §3.1 分片清单 + §3.2 annotations | **成立**：本地样本根本不含失败用例，本地绿不构成反证 |

## 5. 修复方案工单文本

> 本诊断不实施。以下交测试工程师 / 前端（DIY 域）按文件所有权认领。

**工单：修 E2E diy-layout.spec.ts 在 CI 的 5 条失败（2 desktop failed+2 flaky、2 mobile failed，合计Annotations 显示 desktop 3 failed+2 flaky / mobile 2 failed）**

现象（证据 §3.2，均为 CI run 46578443101 的 check-run annotations 原文）：
1. desktop：`arrangeFirstTwoSideBySide` helper（`e2e/diy-layout.spec.ts:130-132`）断言 `data-bento-w <= 7`，CI 实测 `Received: 12`，5s poll 超时；命中 1.2(:243)/2.2(:402)/2.3(:433)/2.5(:498)/3.3(:685) 共 4 failed/flaky 同因。
2. mobile-narrow：1.1(:216) `reordered[0] !== initialOrder[0]` 失败（拖拽后顺序未变）；1.4(:294) `getByTestId('diy-btn-trash')` click 超时（按钮存在但 `disabled:pointer-events-none`）。

定位方向（按优先级，供实现方核对，非结论）：
- A. `arrangeFirstTwoSideBySide` 的缩放操作：确认 CI chromium 下缩放手柄的 pointer 事件是否命中；`data-bento-w` 是组件真实属性还是测试桩？若组件在 CI 视口（desktop-chromium 1440x900，config:66）下缩放被 clamp 到 12，需修 helper 的拖拽坐标或等待条件，而不是放宽断言（断言 ≤7 是业务语义：12 列自由缩放应能缩到 ≤7）。
- B. mobile 1.1 拖拽排序：确认 sessionStorage 布局在 CI 冷启动是否已有持久化值导致 `initialOrder` 与拖拽目标相同；属造数隔离问题还是拖拽真失效。
- C. mobile 1.4 回收站按钮：`disabled:pointer-events-none` 说明按钮在断言时刻处于 disabled 态——前置步骤（先删一张卡）可能没成功，或 disabled 条件与测试预期不一致。

完成判据（可执行）：
- CI 上 `test-e2e` 两个 matrix 分片全绿，且 `e2e/diy-layout.spec.ts` 的 1.1/1.2/1.4/2.2/2.3/2.5/3.3 在 desktop-chromium 与 mobile-narrow 两 project 下通过；
- 不改 `playwright.config.ts` 的 `retries`/`timeout`/`channel`，不改 ci.yml 命令，不放宽断言（团队红线）；
- 若有 flake，按 TESTING-STRATEGY 走 `@quarantine` 流程留证据，不直接删用例。

边界声明：本轮只读，未改任何源码/测试/配置；本机 Playwright 可用（包 + chromium_headless_shell + 系统 Chrome 实测存在），但未跑全量 e2e（重启动 dev server + 1214 用例超出本次诊断需要），失败原因为 CI annotations 原文实证 + 静态对比；desktop 1.2(:243) 的展开错误明细未取到（annotations 截取前 8 条），其"跨分类拖拽"具体断言待下一轮 annotations 或 CI 复验补充。
