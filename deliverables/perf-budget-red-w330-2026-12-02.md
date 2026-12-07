# W330 · 首屏预算红定性与修复方案

日期：2026-12-02 · 角色：性能安全师 · 性质：只读分析 + 方案（未改基线、未改源码、未 commit/push）

## 0. 结论（一句话）

CI run 46857337116 前端门禁 step15 `node scripts/check-bundle-budget.mjs` 判红是**真回增**，不是陈旧基线：`/vm/[mode]` 实测 **1,489,551 B > 预算 1,486,848 B，超 2,703 B**；干净树（HEAD `74ec98d6c`）与脏树数字完全一致。根因是 `/vm/[mode]` 独有的错误边界 chunk（`apps/web-overlay/src/app/vm/error.tsx` → `RouteError`）带来 **7,304 B**，而 `/` 与 `/vm/[mode]` 共用同一份 `page.tsx`，预算同值 1,486,848 B，`/` 实测 1,482,247 B 达标、只有 `/vm/[mode]` 被这 7,304 B 顶出预算。

修复方案：**方案 A（真回增→瘦身）**，把 `RouteError` 改为按需加载（动态 import）以削掉 `/vm/[mode]` 首屏的 7,304 B；不采用方案 B（重定基线），理由见 §4。

## 1. 证据：本地实跑预算门禁的数字（本次实跑）

### 1.1 脏树（主工作区，`74ec98d6c`）

命令原文：
```
cd C:\Users\88\Desktop\web\源码镜像
node scripts/check-bundle-budget.mjs
```
输出（原文关键行）：
```
[bundle] 1 条路由超出预算：
  - /vm/[mode]: 1455 KB > 1452 KB
  ✓  1448 KB  /  (预算 1452 KB)
[bundle] ⚠ 首屏源码脏 45 个文件，产物包含未提交改动——跳过硬门禁（改为警告）。
EXIT=0
```
精确字节（`node scripts/check-bundle-budget.mjs --json`）：
```
/vm/[mode]  bytes=1489551  limit=1486848   （超 2703 B）
/           bytes=1482247  limit=1486848   （余 4601 B，达标）
violations: [{route:"/vm/[mode]", bytes:1489551, limit:1486848}]
```
口径说明：本地脏树跳过硬门禁（EXIT=0）是脚本对 45 个在途脏文件的保护，不是"绿"；超限明细仍如实列出。

### 1.2 干净树（临时 `git worktree` 物化 HEAD `74ec98d6c`）—— CI 可信数字

为排除"本地产物是脏树旧产物"，按 AGENTS.md 在仓库外临时 worktree 复现 CI 前置链：
```
git worktree add --detach <TEMP>/w331-clean-74ec98d6 74ec98d6c     # exit 0，git status 全净
cd <TEMP>/w331-clean-74ec98d6
pnpm install --frozen-lockfile --offline                          # exit 0
node scripts/vendor-web.mjs                                       # VENDOR_EXIT=0
pnpm --filter navsphere build                                     # BUILD_EXIT=0
node scripts/check-bundle-budget.mjs                              # GATE_EXIT=1
```
输出（原文关键行）：
```
[bundle] 1 条路由超出预算：
  - /vm/[mode]: 1455 KB > 1452 KB
GATE_EXIT=1
```
`--json` 精确字节：
```
/vm/[mode]  bytes=1489551  limit=1486848
/           bytes=1482247  limit=1486848
violations: [{route:"/vm/[mode]", bytes:1489551, limit:1486848}]
```
**脏树与干净树数字逐字节一致 ⇒ 真回增，与 45 个在途改动无关，CI step15 判红可由本地干净树完全复现。** 这补上了运维取证时 403 没拿到的数字缺口（GitHub 匿名 API 对 run 46857337116 的 step15 日志返回 404/403，本仓远端 `xujinlong76-star/znwzdh`；本地干净树复现等价且更可复述）。

## 2. 归因：哪 7 KB 把 `/vm/[mode]` 顶出预算

`/vm/[mode]/page.tsx` 是 `export { default } from "../../page"` 的同源重导出，与 `/` 共用页面实现，预算也同为 1,486,848 B（见 `scripts/bundle-budget.json:105` 注释与 `:10`）。但两者实测差 7,304 B。

用 `page_client-reference-manifest.js` 逐 chunk 对比（脚本在 `%TEMP%` 临时目录，跑完即删）：
```
root_files=28 vm_files=29
onlyVm_count=1 onlyVm_bytes=7304
  ONLY_VM  7304  static/chunks/2kmnk0zhvp-o-.js
onlyRoot_count=0 onlyRoot_bytes=0
```
该 chunk 头部原文：
```
(globalThis.TURBOPACK||...).push([...,e=>{"use strict";var t=e.i(711780),r=e.i(643030);
e.s(["default",0,function({error:e,reset:i}){return(0,t.jsx)(r.f,{error:e,reset:i,scope:"展示模式变体"})})},...])
```
`scope:"展示模式变体"` 唯一定位到源文件：
- `apps/web-overlay/src/app/vm/error.tsx:16` —— `<RouteError error={error} reset={reset} scope="展示模式变体" />`
- 该文件**在 HEAD 里**（`git cat-file -e HEAD:...error.tsx` exit 0），干净、非本轮在途改动。

**归因结论**：`/vm/[mode]` 比 `/` 多了 `app/vm/error.tsx` 这条错误边界（及其 `RouteError` 依赖），首屏多带 7,304 B。`/` 余量 4,601 B < 7,304 B，故同源实现下只有 `/vm/[mode]` 越线。

## 3. 修复方案（方案 A：真回增→瘦身）

**改动点**：`apps/web-overlay/src/app/vm/error.tsx`（事实源）+ 逐字节同步 `apps/web/src/app/vm/error.tsx`（镜像）。

**做法**：把 `RouteError` 从顶层静态 import 改为错误发生时的按需加载（Next `dynamic(() => import("@/components/route-error").then(m => m.RouteError))`，`ssr:false` 不适用错误边界——用同步 fallback 占位即可）。错误边界只在页面崩溃时渲染，正常首屏不需要它的代码；改成动态 chunk 后，7,304 B 从 `/vm/[mode]` 首屏 client reference 集合移出，落到错误时才加载的异步 chunk。

**预估收益**：7,304 B 全部移出首屏 ⇒ `/vm/[mode]` 从 1,489,551 B 降到约 1,482,247 B（与 `/` 同源同量），低于预算 1,486,848 B，余量约 4,601 B，门禁转绿。

**验收命令（修复落地后）**：
```
node scripts/vendor-web.mjs                 # 同步镜像
pnpm --filter navsphere build
node scripts/check-bundle-budget.mjs --json  # violations 必须为空，GATE_EXIT=0
pnpm check:overlay                          # exit 0，镜像零漂移
```

**注意**：① 这是 **error.tsx**，不是 page 主体，瘦身不影响 Zero-CLS / ISR 契约（`/vm/[mode]` 的 `revalidate=60`、`generateStaticParams` 保持不变）；② 改动态 import 后须确认错误边界仍能捕获并显示 `RouteError`——需在浏览器实测触发一次错误态，不能只看预算绿；③ 镜像两边必须逐字节一致，否则 `check-web-overlay` 红。

## 4. 为什么不采用方案 B（重定基线）

`--report` 给出的上调候选是 `/vm/[mode]` 1,455 KB → 建议 1,528 KB（+5% 口径）。**不采用**：
- 根因是明确的 7,304 B 可瘦身 chunk，属"超了先优化"的典型情形，而 `bundle-budget.json:_comment` 明确"禁止为过门禁无依据上调"；
- 上调会把一条本可降到与 `/` 同量的路由永久锁死在更高基线，违背棘轮只降不升；
- 若确需上调（例如评估后认为错误边界必须静态内联），须走架构师 + 总管双签，本单只出方案、不动手。

## 5. 附带发现（非本单阻断项，供整改线参考）

干净树构建过程中发现：HEAD 的 `apps/web/src/lib/video-catalog-read.ts` 不存在于 git 树，必须由 `node scripts/vendor-web.mjs` 从 overlay 生成——CI 在 build 前正确执行了 `web-vendor`（ci.yml），所以 CI 没这个问题；但任何人在干净 worktree 里直接跑 `pnpm --filter navsphere build` 而漏掉 vendor 都会遇到 `Module not found: @/lib/video-catalog-read`（29 处重复报错）。这是本地构建流程注意项，不是 CI 缺陷。

## 6. 合规与边界

- 改动文件：仅本方案文档 `deliverables/perf-budget-red-w330-2026-12-02.md`（新建）。
- 未改 `scripts/bundle-budget.json`（SHA256 前后 `431C8840E52E2FF5`）、未改 `scripts/check-bundle-budget.mjs`（SHA256 前后 `3CF3DDD46690D343`）、未改任何源码、未 commit/push。
- 临时 worktree 已 `git worktree remove --force` + `prune` 注销（物理目录因 Windows 长路径残留于 %TEMP%，按 AGENTS.md 不强删）；临时分析脚本在 %TEMP%，跑完即删。
- 全仓 3,900+ 项他人在途改动全程未碰。
