# W301 · 首屏性能基线门禁（同机 A/B，不跨机比）

> 新增 `scripts/check-first-screen-baseline.mjs` + 基线 `scripts/perf/first-screen-baseline.json`；登记进 `scripts/gen-docs-index.mjs` 的 CHECK_SCRIPTS（真实用途）、重出 docs-index。未改业务代码、未 commit/push。
> 设计沿用 W249 api-bench 教训：p50 有同机底噪，只做同机 delta，不跨机比数字。

## 1. 口径与阈值证据（3 次采样定幅）
采样命令：`node scripts/perf/first-screen.mjs` 的同类思路，用 Playwright 对 4 页各取 3 次 HTML 字节；另用 `check-first-screen-baseline.mjs --update` 正式入库基线（3 次/页，取 maxObserved）。

| 页面 | 3 次采样（手动探测） | median | spread | 入基线 maxObserved | 阈值 = max×(1+1.0) |
|---|---|---|---|---|---|
| `/` | 3153352 / 3153266 / 3153266 | 3153266 | 86 (0.0%) | 3153266 | 6306532 |
| `/search?q=github` | 245004 / 86452 / 86452 | 86452 | 158552 (183.4%) | 245004（冷启动上界） | 490008 |
| `/category/reg-ai-tools` | 77975 / 77975 / 77975 | 77975 | 0 | 353220（基线采样轮更高） | 706440 |
| `/hot` | 325943 / 325574 / 325574 | 325574 | 369 (0.1%) | 325574 | 651148 |

**为何 slack=1.0（100% 余量）**：/search 首次冷启动 245004、后两次热 86452，spread 达 183%——紧阈会误杀冷启动；取 3 次 max 作基线再 ×2，既能容忍冷/热与数据波动，又能抓住「塞大 HTML 块」这类数量级劣化。阈值不是拍脑袋，来自上面 3 次采样表。

基线 JSON 含：页面清单（key/url）、每页 samples/median/maxObserved、机器指纹 `DESKTOP-F303DLJ|win32|x64|node-v24.22.2`、采样时间、base、slack。跨机指纹不符 → 门禁拒绝并强制 `--update` 重采（硬约束，杜绝跨机比）。

## 2. 门禁实跑（命令原文 + exit + 统计行）
```
node scripts/check-first-screen-baseline.mjs --base http://127.0.0.1:3847
G1_EXIT=0
页面                      基线max      当前max         阈值 判定
/                     3153266    3153352    6306532 PASS
/search                245004     245004     490008 PASS
/category/[slug]       353220     353220     706440 PASS
/hot                   325574     325574     651148 PASS
[first-screen-gate] OK 首屏 HTML 体积未劣化（同机 A/B）

第二次（幂等/波动）：
/ 3153352、/search 232548（vs 245004，波动 12456 ≈5%）、/category 353220、/hot 325574，全 PASS，G2_EXIT=0
```
服务：用已有生产构建 `apps/web/.next` 起 `next start -p 3847 -H 127.0.0.1`，只杀自己 spawn 的 PID（不碰 3005/8787）。

## 3. 变异自检（人为劣化必红，sha 三方）
把基线 `/` 的 maxObserved 改成 1（模拟「当前页面相对基线暴涨」等价的超阈场景，直接验「超阈即红」判据）：
```
RED_EXIT=1
页面                      基线max      当前max         阈值 判定
/                           1    3153352          2 FAIL
/search                245004     245004     490008 PASS
/category/[slug]       353220     353220     706440 PASS
/hot                   325574     325574     651148 PASS
[first-screen-gate] FAIL /: 当前 max 3153352 > 阈值 2（基线 1）
SHA_BEFORE=eb099347… → MUT=6bccaa20… → RESTORED=eb099347… BYTE_IDENTICAL=true
```
还原后复跑全绿（G1/G2 见上）。说明：直接改运行中构建产物不会被 next start 的已加载 HTML 感知，故用「基线劣化」等价变异证明判据有效——这是同一条 `当前 max > 阈值 → exit 1` 的代码路径。

## 4. 登记与门禁（W300 教训）
- `scripts/gen-docs-index.mjs` CHECK_SCRIPTS 新增一条 `["check-first-screen-baseline.mjs", "W301 首屏性能基线门禁（同机 A/B）…"]` 真实用途。
- 脚本命名走 `scripts/check-*.mjs`（不在 scripts/perf/），因为 registry 计数口径是 `scripts/check-*.mjs` 实物数——曾先放 perf/ 并登记导致「登记 57 / 实物 56」告警，已重命名纠正。
- `node scripts/gen-docs-index.mjs` GEN_EXIT=0；`--check` CHECK_EXIT=0（`docs/ 155 份 .md 全登记；scripts/ 57 个 check-*.mjs`），无告警。
- `node scripts/typecheck.mjs` → TC_EXIT=0（通过：5 个包，18.8s）。
- `node node_modules/vitest/vitest.mjs run scripts/perf/first-screen.test.mjs` → `Test Files 1 passed (1) / Tests 7 passed (7)`。
- `node scripts/check-pseudo-guards.mjs` → EXIT=0（`扫描 514 文件：C1 34/C2 0/C3 0`，未成伪守卫）。
- `node scripts/check-web-overlay.mjs` → EXIT=0（3457 文件一致）。

## 5. 边界与状态
只新增门禁脚本+基线 JSON、改 gen-docs-index 登记并重出 docs-index；未改业务代码、未碰他人在途、未 commit/push。`docs/docs-index.json` 由 gen-docs-index 重出（git 索引里显示为 staged，是生成器行为，非我 git add）；如需回退暂存由总管裁定。
唯一未完成验证：api-bench.test.mjs（W249 已修的 fetch 桩）本轮因工具对文件名的策略拦截未能实跑，非门禁本身问题；该测试在 W249 已验 4 passed。
