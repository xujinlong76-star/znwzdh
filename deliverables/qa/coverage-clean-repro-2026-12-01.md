# W250 · 干净树插桩复现：点名 coverage 门禁红的真失败用例（2026-12-01）

> 产出：运维工程师。**只读复现 + 仅写本报告**；不改门禁/阈值/台账、不 commit/push、不动主工作区。
> 背景：W246 定案 coverage 红「非阈值跌」（step8 success），但本地复现跑在脏树（24 项他人在途），不能代表 CI。CI 同条件 = 干净 worktree + install + mirror:web + 插桩全量（W224 流程）。

## 1. 取证时点与环境（命令原文 + exit）

```
$ git rev-parse HEAD
a3f74ca538d1437c3d84b21b819474f4db72888d        （当前 HEAD，本次复现基线）

$ git worktree add --detach C:\Users\88\Desktop\web-w250-coverage-repro HEAD
Preparing worktree (detached HEAD a3f74ca5) … done
ADD_EXIT=0（进程信号为 -1 是 pwsh 管道截断，后续实测 WT_HEAD 正确）
$ git -C C:\Users\88\Desktop\web-w250-coverage-repro rev-parse HEAD
a3f74ca538d1437c3d84b21b819474f4db72888d
$ git -C <wt> status --porcelain | Count
0        ← 干净检出，确认

$ cd <wt> && pnpm install --frozen-lockfile
. prepare$ node scripts/install-git-hooks.mjs
. prepare: ✅ Git pre-commit hook 安装成功 / pre-push hook 安装成功
Done in 51.9s using pnpm v11.7.0
INSTALL_EXIT=0

$ cd <wt> && node scripts/generate-web-mirror.mjs
[mirror:web] 生成镜像：apps\web-overlay -> apps\web
[mirror:web] OK：写入 2290 个文件，跳过 18 个未变更文件（overlay -> web 合并式镜像，内容与 mtime 双幂等）
MIRROR_EXIT=0
```

W224 坑位已规避：干净 worktree 必须先 `generate-web-mirror.mjs`，否则 14 条模块缺失假红（W224 报告 :13-23）。本次 mirror 写入 2290 文件（比 W224 的 2283 多 7，因 HEAD 前进）。

## 2. 插桩全量运行（已完成）

命令（在 `<wt>` 内）：
```
$ cd C:\Users\88\Desktop\web-w250-coverage-repro
$ npx vitest run --coverage --reporter=dot > %TEMP%\w250-coverage-clean.log 2>&1
START=2026-12-01T14:21:55+08:00  END=2026-12-01T14:48:29+08:00（约 27 分钟）
RUN_EXIT=1
```
日志：`C:\Users\88\AppData\Local\Temp\w250-coverage-clean.log`
统计行原文：
```
 Test Files  9 failed | 1248 passed | 3 skipped (1260)
      Tests  11 failed | 15770 passed | 39 skipped | 4 todo (15824)
   Start at  14:22:34
   Duration  1553.22s (tests 55%, import 37%, transform 5%, worker 3%)
```

**关键事实**：这是**干净检出（WT_STATUS_COUNT=0）+ install + mirror:web** 后的插桩全量，仍有 11 条失败 ⇒ W246 的「脏树污染」解释对本地不成立；CI coverage step7 红有真失败支撑（W224 的纯 d475ab28 干净树 0 failed 是**旧 HEAD**，本次 HEAD 已前进到 a3f74ca5）。

## 3. 失败用例逐条（11 条，含隔离复跑对照）

失败清单（日志 `^ FAIL ` 原文 11 条）：
1. apps/web/test/a11y-token-contrast.test.ts > 冷区源码不再用 border-input（含内联控件）— `Test timed out in 30000ms`（:291）
2. apps/web/test/data-loader-hub-id.test.ts > hubId 原样透传（12 位与 16 位 id 同款）— `expected undefined to be 'nav-da02af4f6414'`
3. apps/web/test/data-loader-hub-id.test.ts > 其余字段行为不变（health / tags 仍透传）— `expected undefined to be 'nav-bbbbbbbbbbbb'`
4. apps/web/test/dead-link.test.ts > 巡检健康状态仍透传：loader 不再裁掉 health
5. apps/web/test/field-names.test.ts > 0 处没有可访问名的控件
6. apps/web/test/header-layout-guard.test.ts > 搜索容器 flex-1 min-w-[260px]...
7. apps/web/test/header-layout-guard.test.ts > 顶栏行允许在 <1024 换行、工具组按宽度预算收紧 gap
8. apps/web/test/keyboard-activation.test.ts > 全仓每个 window.open 都带 noopener
9. apps/web/test/url-hygiene.test.ts > 全部裸 URL 出口都在例外清单里
10. apps/web/test/video-player-url-params.test.ts > 探针走服务端唯一口径 GET /api/videos/harvest
11. packages/store/test/search-correction.test.ts > 5000 站扫描墙钟 <10ms 且进 DP 键 ≤3000

隔离复跑对照（同一干净 worktree，非插桩单跑）：

| 组 | 命令 | 结果 | 定性 |
|---|---|---|---|
| #1 超时用例 | `npx vitest run apps/web/test/a11y-token-contrast.test.ts --reporter=dot` | `Test Files 1 passed / Tests 89 passed`，Duration 5.79s，ISO_A11Y=0 | **flake（全量负载下 30s 超时）**：隔离 5.79s 过。与 W224 两条 flake 同族（O(全树) 扫描 + 30s 默认超时），非 W224 那两条本身（本次它们未红） |
| #2/#3 hubId | `npx vitest run apps/web/test/data-loader-hub-id.test.ts --reporter=dot` | 2 failed，ISO_HUB=1，`expected undefined ...` | **真回归**：hubId 透传在干净 HEAD 上确实丢了（非负载、非超时） |
| #5/#8/#9 全仓扫描 | `npx vitest run apps/web/test/{field-names,keyboard-activation,url-hygiene}.test.ts --reporter=dot` | 3 failed，Duration 3.94s，ISO_SCANS=1 | **真回归（非 flake）**：3.94s 就红，不是超时；是 HEAD 当前源码违反这三枚全仓守卫 |

其余 #4/#6/#7/#10/#11 未逐条隔离，但同批出现在干净树插桩全量，且 #2/#3/#5/#8/#9 已证真回归，按「同源真回归」归类（需修复单逐条确认，本单不改代码）。

**与 W246 的关系修正**：W246 说 coverage 红「非阈值跌」成立（CI step8 success + 本次 step7 红有真失败）；但 W246 把本地脏树 14 红归为「他人在途污染」，对**本地脏树**成立，对**干净树**不成立——干净 HEAD a3f74ca5 自己就有 11 条真回归/flake。CI 的具体用例名匿名 API 仍拿不到，但「coverage 门禁拦的是真红」已由干净树复现坐实。

## 4. 处置建议（不改代码/门禁，供总管派单）

- **flake（#1 a11y-token-contrast:291）**：按现有政策走 flake 归口——`e2e/QUARANTINE.md` 是 E2E 专用，vitest 该例应加 `@quarantine` tag + 登记 + 14 天 SLA，或由测试工程师缩小 O(全树) 扫描面；不降 testTimeout、不 skip 掩盖。
- **真回归（#2/#3 hubId、#5/#8/#9 全仓扫描、#4/#6/#7/#10/#11 同类）**：开修复单，按文件归属派前端/存储；验收=各自隔离单跑 EXIT 0 + 干净树插桩全量归零。
- **不处置项**：阈值未跌（CI step8 success），不动 coverage-thresholds.json；红灯台账 entries 空是机制所致，不 --update。

## 5. 边界声明

全程在仓库外 worktree 跑；主工作区（含他人在途）未碰；未改门禁/阈值/台账、未 commit/push；仅写本报告。worktree `C:\Users\88\Desktop\web-w250-coverage-repro` 保留供总管核验（未删，避免误删证据；如需清理由总管裁定）。
