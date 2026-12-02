# W294 · 守卫复核认领 + 去字面量化 + it.todo 激活

> 只改 `apps/web-overlay/test/displayed-counts-truth.test.ts` + 镜像；未动 src/README、未动 site-description.test.ts、未碰他人在途、未 commit/push。

## 1. W292 改写块逐条复核结论（:78-82）
| 断言 | W292 改写后 | 对照裁定（总管 FYI 覆盖 W290 (a)） | 结论 |
|---|---|---|---|
| :77 `homeMetaDescription\(` | 保留 | 入口不变 | **认领** |
| :80 `totalCollected = rawCounts.reduce` | 改为 sites 表在架聚合 | 裁定 `totalCollected ← 在架实算（sites 表在架口径）` | **认领（正确）** |
| :81 navItems 由 navigationItems 展平 | 保留 | 目录导航口径源 | **认领** |
| :82 `curatedNavigable = navItems.length` | 改为目录导航计数 | 裁定 `curatedNavigable ← navItems.length（目录导航口径）` | **认领（正确）** |
| :83 两实参都传 | 保留 | 不变 | **认领** |
| :72 注释「收录=目录实算」 | 旧映射 | 与新裁定相反 | **修正**：改为「收录=sites 表在架活跃（rawCounts.reduce）、精选=目录导航（navItems.length）」 |

⇒ W292 越界改写方向**全部正确**，按文件所有权锁本轮复核认领入册，并清掉过时注释。

## 2. 标注断言去字面量化（:87-88 → 语义模式）
- 修前钉整句 `/sites 表在架口径/`、`/目录导航口径/`——内容运营师把标注改成「**sites 表在架活跃口径**」（16 条口径缺口裁定：6024 = 在架∧active）后立刻假红（本轮实跑复现：`Tests 2 failed | 16 passed | 2 todo`，site-description.test.ts 也同因红）。
- 修后钉**语义要素**：
  - `labelLines`（含「口径/status/deleted_at/enabled」的行）须含「在架」+ 活跃状态限定（活跃/active/status）；
  - 目录侧须含「目录」或「导航」；
  - SQL 判据原文 `deleted_at IS NULL` 与 `status='active'` 必须在注释里可追（防只写漂亮话无真实口径）。
- 这正是 W290 自己总结的「钉字面量=换文案假红」教训落地：文案从「在架口径」→「在架活跃口径」不再误红，真删口径说明/状态限定才红。

## 3. it.todo 激活为 README 结构断言（非数字恒等）
W292 已对齐 README :9/:11（带 2026-12-02 快照日期 + `取数命令：`），激活条件成熟。按 W288 设计警示**不做「数字==实算」恒等**，改为：
- 站点数口径行（含「累计收录…站点」）必须有 `20\d{2}-\d{2}-\d{2}` 快照日期 + 取数命令（`取数命令|SELECT COUNT|node -e|git show`）；
- 视频数口径行（含「视频…videos.json」）同样带日期 + 命令。
修前 TODO 注释与 it.todo ×2 一并移除。

## 4. 验收证据
```
node scripts/generate-web-mirror.mjs -> MIRROR_EXIT=0
npx vitest run apps/web/test/displayed-counts-truth.test.ts --reporter=dot --no-color
Test Files 1 passed (1) / Tests 4 passed (4)   MYFILE_EXIT=0
node scripts/typecheck.mjs -> TYPECHECK_EXIT=0（通过：5 个包，15.2s）
node scripts/check-pseudo-guards.mjs -> PSEUDO_EXIT=0（扫描 513，C1 34/C2 0/C3 0）
node scripts/check-web-overlay.mjs -> OVERLAY_EXIT=0（3456 文件一致）
```
**变异自检双向必红**：
- A 删 `page.tsx` 的 `homeMetaDescription({` → `RED_EXIT=1`，`Tests 1 failed | 3 passed`，失败断言点名「page.tsx 必须调用 homeMetaDescription」；sha `63cc62ee… → 95261e1c… → 63cc62ee…`，`IDENTICAL=true`。
- B 把模板 `收录 ${totalCollected}` 写死成 `收录 6312` → `RED_EXIT=1`，`Tests 1 failed | 3 passed`，失败断言「必须含插值 `收录 ${totalCollected}`」；sha `77919e2c… → 17bbdd3d… → 77919e2c…`，`IDENTICAL=true`。
两次变异后均复跑全绿（4 passed）并 mirror + check-web-overlay EXIT=0。

## 5. 时序说明与越界项（如实）
本轮先落语义断言（当时 site-description.ts 标注已由内容运营师改成「在架活跃口径」）→ 我的守卫立刻转绿；但**同批 `apps/web/test/site-description.test.ts` 仍红**（它钉旧字面量 `sites 表在架口径`，报 `expected '…在架活跃口径…' to contain 'sites 表在架口径'`）。该文件属内容运营师域，**按边界未动**，请总管派其同步去字面量化。我的守卫文件独占全绿、typecheck/两门禁全绿。

边界：未改 src/README、未改 site-description.test.ts、未碰他人在途、未 commit/push；临时脚本已清。
