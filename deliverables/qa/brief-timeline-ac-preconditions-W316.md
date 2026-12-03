# W316 · W314 判定表两件前置落地（P2 基线 + S2 补遗）

> 只改 `scripts/check-first-screen-baseline.mjs`（PAGES 加 /brief）、`scripts/perf/first-screen-baseline.json`（追加 /brief 条目）、`deliverables/qa/brief-timeline-ac-testability-W314.md`（补遗两节）；既有 4 页阈值一字未动、未改业务代码、未 commit/push。

## 1. P2 前置：/brief 改造前实测入基线
- 取样时点：`/brief` 视图源码 `git status --porcelain apps/web-overlay/src/app/brief/` 为空（改造前形态），HEAD=472741b1，服务为自起生产构建 `next start -p 3847`（只杀自己 PID 39700，收尾 3847 FREE、3005/8787 未碰）。
- 3 次采样（命令 `node w316-sample.cjs`，内部 Playwright domcontentloaded 取 HTML 长度）：
  **640067 / 640067 / 640067 → median=640067、maxObserved=640067、阈值=max×2=1280134**。
- baseline JSON 变更：PAGE_KEYS `/,/search,/category/[slug],/hot` → `/,/search,/category/[slug],/hot,/brief`；sha `eb099347… → 178ebcb5…`。
- 既有 4 页阈值复验（未动）：`/` 6306532、`/search` 490008、`/category/[slug]` 706440、`/hot` 651148。

## 2. 门禁 5 页全 PASS + 同机 2-run 波动
```
node scripts/check-first-screen-baseline.mjs --base http://127.0.0.1:3847
G1_EXIT=0
页面                      基线max      当前max         阈值 判定
/                     3153266    3153352    6306532 PASS
/search                245004     245004     490008 PASS
/category/[slug]       353220     353220     706440 PASS
/hot                   325574     325947     651148 PASS
/brief                 640067     640067    1280134 PASS
[first-screen-gate] OK 首屏 HTML 体积未劣化（同机 A/B）

第二次 G2_EXIT=0：/ 3153266、/search 245004、/category 353220、/hot 325574、/brief 639938（vs 640067，波动 129），全 PASS
```
⇒ 实施期 AC-P2 断言「改造后 /brief max ≤ 1280134」即可，同机 A/B 口径与 W301 同源。

## 3. S2 补遗（已写入判定表）
`deliverables/qa/brief-timeline-ac-testability-W314.md` 追加两节：
- **AC-S2 慢响应捕获**：方案 A Playwright `page.route('**/api/brief/history', route => sleep(1500) → continue)` 把骨架窗口拉到 1.5s，导航进行中断言骨架 testid 可见 + `aria-busy=true`，导航完成后断言骨架消失；方案 B `vi.mock` 返回永远 pending 的 Promise 让加载态常驻做 loader 单测。并写明「瞬间完成为何让断言失效」——骨架生命周期=请求耗时，耗时≈0 时捕获时刻与 UI 状态强相关（race），同代码忽绿忽红，人为延迟把暂态变可控窗口是修复而非放宽断言。
- **AC-P2 前置已完成**：/brief 入基线数值与阈值。

## 4. 其他门禁
- `node scripts/gen-docs-index.mjs --check` → DOCS_EXIT=0（159 md / 57 check-*.mjs，零告警；未新增 check-*.mjs，无需新登记）。
- `node scripts/typecheck.mjs` → TC_EXIT=0（5 包，19.6s）。
- `node scripts/check-pseudo-guards.mjs` → EXIT=0（扫描 515 文件：C1 34/C2 0/C3 0）。

边界：既有 4 页阈值未动、未跨机比、未 skip、未改业务代码、未 commit/push；临时脚本/日志已清，自起服务已按 PID 精确清理。
