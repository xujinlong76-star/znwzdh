# PR #1828 Round 4 合并前核查清单（MERGE-CHECKLIST · 2027-01-01）

- **状态**：**可独立复核合并 · 未合并 · 未部署**
- **PR**：[#1828](https://github.com/xujinlong76-star/znwzdh/pull/1828)（分支 `feat/search-merge-1228`）
- **基线**：`github/main@4c5dff7663c49340046406995b10e3bcc6296c4f`（0 behind，零冲突）
- **绑定代码 SHA**：`67c97e39a975328ad6405836ac3c2c9f3e8a96f1`（后续提交仅入仓 R4 证据与 CHANGELOG，对业务代码零变更）
- **核心合并顺序**：先独立复核合入 `#1828` → 再将 `#1834`（阶段 3）base 改指 `main` 变基审核；`fix/home-dual-search-closeout-1231@0d140d7ee` 的死代码清理与四视口守卫已完整吸收对账进 `#1828`，无需重复合入该孤立分支。

## 一、核心 5 项验收闭环

| # | 验收项 | 状态 | 实跑证据 |
| :-: | :--- | :---: | :--- |
| 1 | 变基最新 `main` 零冲突 | ✅ | `git fetch github main` → `4c5dff766`，`git rev-list --left-right --count github/main...HEAD = 0 12`（0 behind），PR diff 零文档生成物三件套 |
| 2 | CI 32 项逐项归因（新增 `delta = 0`） | ✅ | 见 `CI-ATTRIBUTION-R4.md`：`12 success / 1 skipped / 19 failure`；SQLite 3 片 `32 文件 / 41 例` 与 `main` 完全同集合（`ONLY_IN_PR=[]`），覆盖率 W5 阈值 ✅，响应式 1 红优于 `main` 2 红，棘轮 19 项超 1947 行优于 `main` 20 项超 1960 行，8 片 E2E 全为 2GB 堆 OOM，DIY 3 项同 `main`；分支引入红 `delta = 0` |
| 3 | 真实生产全栈 1920/390 整页截图 + 同屏重复清单 | ✅ | `next build --webpack` (`BUILD_EXIT=0`, 394.6s) + 真实 Fastify API (隔离 SQLite 179MB) + 自签 HTTPS 反代 + Chrome 实拍 4 图（绑定 `67c97e39a`）；DOM 与独立视觉 QA 子代理 `f3c781bb` 双签 **4/4 PASS**：双端均 `visibleSearchInputCount=1`、`bodySearchInputCount=0`、`visibleSearchFormCount=1`、`consoleErrors=0`、`pageErrors=0`、`sameOriginFailed=0`、`degradedBanner=[]`、0 破图、`headingOccludedByHeader=false`、390 品牌 `58q8导航` `59/59px` 零截断、`duplicateButtonCount=0` |
| 4 | 首页双搜索对账（`0d140d7e`）+ 守卫先红后绿证伪 | ✅ | 已彻底删除 `task-intel-bar.tsx`（overlay+web 镜像）与 `navigation-content-lazy.tsx` 死导出；守卫在 `main@4c5dff766` 证伪 **RED (`9 failed | 1 passed (10)`, `EXIT=1`)**，在 `8b4055c5b` 清理前证伪 **RED (`1 failed | 3 passed (4)`, `EXIT=1`)**，清理后双镜像 **GREEN (`24/24 passed`, `EXIT=0`)** |
| 5 | 定向测试、官方双端 `tsc`、零跳门禁与边界红线 | ✅ | 19 套定向 Vitest **`236/236 passed`**（18 前端 `231/231` + API `search-suggestions-degraded` `5/5`）；`fullscan-a8` `7→6→5`；`check-web-overlay` `9899/9899` 一致；`--source-only`/`check-hooks-fresh`/`import-boundaries`/`pseudo-guards`/`comment-only` 全 `EXIT=0`；官方前端 `tsc` 0 错（69.8s）、后端 `6/6` 包 0 错（60.7s）；与 M3（`#1953/#1962/#1963/#1964`）与 CI 迁移 **0 文件重叠**；全程零 `--no-verify`、不合并、不部署 |
