# 测试与门禁盘点（C 线 · 第一阶段认知工程）

> 基线：main `99f86ad48e16daab112792909302aabdb664d995`（2026-12-17 18:05 CST 复测，本地 `origin/main` 与 GitHub 一致）；打开 PR 33（同刻复测）。
> 方法：只读。代码以 `git show origin/main:<path>` 为准；GitHub 状态经直连 helper `ghapi.py GET` 实测（2026-12-17 约 18:06–18:10 CST）。可信度：**高**（一手代码/API），标注「台账」者为既有记录转引。
> 范围：只盘点，不修。Playwright 隔离/flake 与六智能体战役对台账（`fixall-ledger.md`、`code-deep-1215-d-quality-ci.md`），不重复修。

## 1. CI workflow 清单（13 个，main 实测）

| workflow | 触发 | 运行器 | 性质 |
|---|---|---|---|
| `ci.yml`（CI，1503 行） | push / PR / 手动 | PR=GitHub-hosted `ubuntu-26.04`；main push=自托管 Linux（见 §5） | **主门禁**，`cancel-in-progress: false` |
| `codeql.yml` | push main / PR / 周一 03:27 UTC / 手动 | ubuntu-latest | 必需检查（见 §3）；2026-12-15 由 Default setup 切高级配置，加 concurrency 取消旧 run；actions + javascript-typescript 两语言，security-extended |
| `links-pr.yml` | PR / 手动 | ubuntu-26.04 | 必需检查（站内链接） |
| `diy-layout-e2e.yml` | push / PR / 手动 | ubuntu-26.04 | DIY 排版 Playwright，按 project 矩阵；**非必需检查** |
| `pr-labeler.yml` | pull_request_target | ubuntu-26.04 | 自动打标，非门禁 |
| `bundle-diagnose.yml` | 手动 | ubuntu-latest | bundle 归因诊断，非门禁 |
| `health-probe.yml` | 每半小时（:07/:37） | ubuntu-26.04 | 线上探活+开 issue；当前因 CRON_SECRET 不一致连红（台账，用户项） |
| `indexnow.yml` | 周一 03:23 UTC | ubuntu-26.04 | IndexNow 全站提交；无 key/站点变量时优雅跳过（是否已配置未验证，见 SEO 基线） |
| `seo-audit-weekly.yml` | 周二 03:41 UTC | ubuntu-26.04 | SEO 周体检+页面载荷预算；无站点地址跳过 |
| `links-weekly.yml` | 周日 19:00 UTC | ubuntu-26.04 | 全量链接检查 |
| `responsive-nightly.yml` | 每日 04:17 UTC | ubuntu-26.04 | 响应式 6 视口全量 |
| `video-harvest.yml` | 每 6 小时 | ubuntu-26.04 | 视频采集（CRON_SECRET 不一致致 401，用户项） |
| `video-health-sweep.yml` | 周日 03:17 UTC | ubuntu-26.04 | 视频健康巡检 |

## 2. CI 主门禁 job（ci.yml，15 个 job 定义 / 展开约 20 实例）

`changes`（docs-only 路径过滤，5min）为前置：纯文档变更跳过全部重 job。`ci-passed`（「CI 整体通过 (All Checks Passed)」）聚合 13 个 needs，`if: always()` 评估。

| job | 内容 | 分片/超时 |
|---|---|---|
| test-sqlite | Vitest 单元/接口（SQLite 默认方言）+ 红灯光谱/台账/junit | 3 分片，20min，fail-fast 关 |
| test-postgres | PostgreSQL 跨方言套件 | 20min |
| test-web | Web typecheck / lint / build + 首屏 bundle 预算 | 25min |
| check-isr-live | CI 内自建预览做 ISR 线上抽查 + sitemap 族下限 + 限流豁免集成 | 30min |
| check-web-overlay | overlay↔apps/web 镜像与扩展规范性 | 15min |
| test-e2e | Playwright E2E（见 §4） | 4 分片，45min，fail-fast 关 |
| test-responsive-pr | 响应式 PR 档（390+1366） | 20min |
| docker-smoke | api/web/migration 镜像构建与启动冒烟 | 30min |
| audit | 依赖审计（高危阻断，已由软门禁收紧） | 10min |
| coverage | 全量测试+覆盖率插桩+阈值判定（见 §3） | 30min |
| mcp-http-smoke | MCP HTTP 真进程 + /health 冒烟 | 10min |
| verify-gates | 门禁接线：文件行数棘轮/依赖边界/文档数字/文件索引/文档索引/跨生成物一致性 | 10min |
| seo-audit-prod | 运行时线上检查，**仅手动+配站点变量，非 PR 门禁**，不进 ci-passed needs | 30min |

治理特征（代码实测）：全 ci.yml **无 `continue-on-error: true`**（0 处）；每 job 末尾有「撤防账」步骤点名没跑成的门禁；红灯台账（跨轮对比+TTL）、flaky 汇总、junit/trace/report artifact 均已接线。已知摩擦：file-index 等生成物漂移是近期多单门禁红的单一根因（fixall 台账第 1–2 轮实测 #830/#831/#829 均此类），旧基线分支 rebase 后须重生成索引。

规模（`docs/metrics.json`，2026-12-17 生成）：测试文件 1678、vitest 收集约 1611、E2E spec 58、REST 路由 426、页面 105、MCP 工具 42、表 96。

## 3. Required checks 与覆盖率阈值

**分支保护（GitHub API 实测 2026-12-17）**：main 必需检查 3 项——`CI 整体通过 (All Checks Passed)`、`links-pr`、`CodeQL`；strict（须与 main 同步）= false；必需评审数 0；enforce_admins = false（owner 可绕过，维护规范靠纪律不靠平台强制）；禁 force push/删除；必需对话解决 = true。

**CodeQL 开放告警 9 条**（API 实测，most_recent_instance 均在 main 99f86ad4）：high 5（#332/#331 regex 缺锚 scripts/qualityGuard.ts、#326 同类 video-multi-platform-harvester.ts、#294 remote-property-injection store events、#262 file-system-race api jobs）、medium 4（#341 stack-trace-exposure mcp http-server、#259/#252/#251 log-injection）。fixall 台账记 #829/#831 已覆盖其中 7 条、合入后复测关闭；#341/#262 待定位判定。本线只盘点不修。Dependabot 开放告警 **0**（API 实测）。

**覆盖率**（`coverage-thresholds.json`，单一事实源，stage W5，2026-12-03 全量实测重钉；2026-12-08 仅文件数按 tree 重钉，百分比仍 12-03 快照——**基线已两周未全量重生成**）：
- 全局 floor（api+packages，不含 web）：lines 86.6 / functions 86.47 / branches 72.04 / statements 83.68（实测 88.6/88.47/74.04/85.56 −2pp）。
- 区域 floor：api 82.25、core 91.65、store 89.91、ai 89.9、mcp 86.9（lines）；apps/web overlay 自研集单列 lines 32.49（实测 34.49，662 个零覆盖文件为存量欠账）。
- criticalFiles：5 个安全/数据边界文件 + 全部 api 路由文件逐文件 floor（零容差、只升不降，低于 floor 或不在覆盖产物即红）。
- patch 覆盖 ≥50%（分母 <10 行跳过，生成文件逐条 exclude）；新增文件 lines 覆盖 ≥50%、0% 直接 fail。
- 规则：收紧须独立 PR、禁功能 PR 悄悄调低；连续 3 个功能 PR 因同一阈值红 → 回退 1pp 并留痕。code-deep 台账（12-15）记覆盖率门禁曾是第一大红源（17.5%），多为真拦截。

## 4. Playwright 分片与隔离/flake 机制现状

**配置**（`playwright.config.ts` main 实测）：testDir `e2e/`（58 spec）；单例 timeout 60s、expect 10s；CI retries=1、本地 0；CI workers=4（6/8 实测更差回退，注释留痕：OOM 杀 next-server、CPU 超订）；fullyParallel 仅 CI；forbidOnly 仅 CI；trace on-first-retry、截图 only-on-failure、video 关；projects：desktop-chrome / desktop-chromium 1440×900 / mobile-narrow / mobile-touch 390×844；webServer 独占启动（reuseExistingServer=false，E2E 库隔离），prod-server 路径含构建超时 900s。DIY 专项 workers 压 2 保拖拽可靠性。

**分片**：CI 4 分片 `--shard=N/4`，主跑 `--grep-invert @quarantine`；每片产 junit + 红灯光谱 + **Flaky 汇总（retries 转绿清单，`scripts/flaky-summary.mjs` 已接线）** + 红灯台账 `--require-no-new --strict-ttl` + 测试遥测。注：code-deep 台账 12-15 称「retries 转绿不留清单」为信号盲区——main 现已接 flaky-summary，该盲区在代码层已补（读数是否有人消费未验证）。

**隔离机制**（`docs/TESTING-QUARANTINE.md` + `e2e/QUARANTINE.md` + `scripts/check-quarantine.mjs`）：flake 四判定（重试转绿/7 天≥2 无关 PR 红/repeat-each 复现/超时竞态签名）；`@quarantine` tag + 台账 5 列登记（测试名/首次日期/签名/归属人/到期日 ≤14 天）；主门禁 invert 排除、隔离用例在分片 1 内取证不阻塞（exit 0）；14 天未修须修好或删除；复活须连续 5 次全绿、复活后 7 天再 flake 直接删除禁二次隔离。**当前隔离台账 0 条**，e2e 内 `@quarantine` tag 实测 0 处，根 `quarantine.json` entries=[]。
- 文档漂移（盘点发现）：`docs/TESTING-QUARANTINE.md` §1 现状表仍写 retries CI 2 / workers 1 / timeout 90s / 25 spec，与 main 实测（1 / 4 / 60s / 58）不符，属过期文档，未修（本线只盘点）。

**已知 flake 家族清单**（`docs/ci-red-ledger.json`，更新于 2026-12-10，22 条全 open、到期 2026-12-24）：
- `seed-race` 16 条：display-mode.spec.ts 15 条（migration V2 hydration 种子导航收敛窗口未生效）+ first-visit-module-toggle 1 条（引导菜单 150s/27 轮询未收敛）——最大家族。
- `conn-refused` 4 条：user-center-audit.spec.ts 全系（localhost:3005 连接拒绝，疑服务被 OOM/重启窗口）。
- `rollback` 1 条：plugin-uninstall-rollback 回滚提示不可见。
- `view-modes` 1 条：view-modes-matrix 390×844 遍历展示模式 NOT-VISIBLE。
- 台账覆盖不全：仅 main 两次 run 的分片 3/4 junit，分片 1/2 缺失；12-10 后未刷新。code-deep 台账补充：E2E 分片失败率 3.8–10%（混旧基线真红，纯 flake 率不可分离）、admin 家族已消失、关键路径为分片 2/4。**TTL 风险：22 条 2026-12-24 到期，`--strict-ttl` 届时判红，须在到期前处置或按规续登（归属战役线，本线只预警）。**

## 5. Runner 现状（复测确认：3 台 Linux 自托管离线）

GitHub API 实测（2026-12-17 约 18:07 CST）：共 4 台——Windows `desktop-f303dlj-znwzdh` **online**（标签 znwzdh-ci，CI 不用）；Linux 三台（`...-linux` / `-linux-2` / `-linux-3`，标签 znwzdh-ci-linux）**全部 offline**。
影响面（代码实测）：ci.yml 全部重 job 的 runs-on 表达式为「main/master push → 自托管 Linux；其余（PR）→ ubuntu-26.04 hosted」。故 **PR CI 不受影响**（hosted），但 **main push CI 全部排队等自托管**——实测 main 99f86ad4 的 CI run 自 09:54Z 起 pending；最近 30 个 run 中 CI queued/pending 6 个。main 合入后无完整 CI 背书是当前最大门禁完整性缺口。恢复 runner 为用户项（机器在用户侧），本线只复测不处理。
CI 时长样本（API 最近 50 个已完成 CI run，2026-12-17）：success 12 个中位 22.4min / p90 37.0min；failure 20 个中位 21.3min；cancelled 18 个。排队等待另计（code-deep 台账 12-15：队列中位等 72min，属当时 61 PR 积压口径，现打开 PR 33）。

## 6. 剩余队列（盘点未覆盖/待后续）

1. ci-red-ledger 22 条 12-24 TTL 到期处置与台账刷新（分片 1/2 junit 补齐）——战役/维护线。
2. 覆盖率基线全量重生成（百分比停在 12-03）——待 CI 覆盖率产物可下载。
3. TESTING-QUARANTINE.md §1 现状表与 main 配置对齐（文档漂移）。
4. CodeQL 9 条中 #341/#262 定位判定；其余待 #829/#831 合入后复测关闭。
5. flaky-summary 读数消费与 flake 率量化（有清单后给数字）未验证。
6. main push CI 在 runner 恢复后的首轮全绿核销。
7. DIY E2E / responsive-nightly 红绿历史未盘（非必需检查，优先级低）。
