# 进化轮 2026-12-02 20:22 — W3 主干/CI 复核

- 角色：W3 主干/CI 复核工（只读，未碰任何克隆工作树，未合并、未推送）
- 复核时间：2026-12-02 20:25–20:35 CST
- 基底：19:22 轮 main 为 `74ec98d6c`；20:22 前 fetch 到 `ca028e8e8`

## 1. main 尖端：19:22 之后新增 2 提交，均为测试类

| 提交 | 内容 |
| --- | --- |
| `5dd103a27`（2026-12-02 11:22 UTC） | test(store)：覆盖率 W1 ratchet 清偿（一）——四存量文件补真测试（W331，site-dedupe 两测试随源延后） |
| `ca028e8e8`（2026-12-02 11:22 UTC） | test(api)：make-drama 场景 dump flake 确定化 + CI 分诊归档（W332/W328/W329） |

- 尖端仍为 `ca028e8e8`，与 20:22 前 fetch 结果一致，19:22 之后无新增功能/修复提交。
- 两提交均只改测试，无产品代码变化；对 bundle /vm 超预算问题无直接影响。

## 2. main 最新 CI：仍红，唯一实质红项未变

- CI 工作流 run `46872718800`（尖端 `ca028e8e8`，2026-12-02 11:35 UTC 创建，12:07 UTC 完成）：**failure**。
- 失败 job 清单（共 2 个 job 判 fail，其中 1 个为派生）：
  - `前端门禁（Web typecheck / lint / build）` — **failure，唯一实质红项**。test-web 10 道门禁全部跑过，其中 1 道判红：
    - `node scripts/check-bundle-budget.mjs`：`/vm/[mode]` **1455 KB > 预算 1452 KB（超 3 KB）**，与 19:22 轮完全相同。其余路由全过（`/` 1448/1452、`/favorites` 1180/1216、`/hot` 977/1023 等）。
    - bundle 账已上传 artifact `bundle-budget-report`（ID 15598129325，3 KB；ledger：raise=1 addMissing=0 tighten=86）。
  - `CI 整体通过 (All Checks Passed)` — failure，派生项（Web: failure 导致 exit 1）。
- 其余全部绿：SQLite 三分片、PostgreSQL、覆盖层检查、覆盖率门禁、依赖审计、镜像构建冒烟、MCP HTTP 冒烟、线上 ISR 抽查、响应式验收。
- E2E 两分片（Playwright 1/2、2/2）均为 **cancelled**——系 web 门禁失败后的连带取消，非自身失败。
- 另：同一尖端另有一条 `Push on main` run `46872716839` 为 **success**（非 CI 工作流，疑似推送/同步类流程），不改变“CI 仍红”结论。
- 结论：**19:22 轮的唯一实质红项（bundle 1455>1452）原样存续，未收窄、未恶化**。

## 3. 分支 fix/favorites-cloud-sync-lazy-2026-12-02：无分支 CI，回收量仍未实测

- 分支尖端 `760c60a13`（2026-12-02 11:59 UTC），基底为 `74ec98d6c`（即 19:22 轮 main，未含其后 2 个测试提交——两者均为测试类，实质无冲突）。
- 分支在 main 基底之上 4 提交：
  - `9cbf41428` fix(web)：收藏同步引擎懒加载——移出首页首屏 chunk
  - `ac80ac0de` test(web)：收藏同步守卫断言跟随引擎新位置
  - `3e7f5da02` fix(web)：收藏同步 chunk 加载失败兜底（W9 补修）
  - `760c60a13` docs(evolution)：2026-12-02 19:22 轮次笔记（总笔记 + w1–w9）
- **该分支在 GitHub Actions 上 0 次 run、无 open PR**（`actions/runs?branch=…` total_count=0，PR 搜索 0 结果；commit check-runs 为空）。因此：
  - bundle 预算是否通过：**无分支 CI verdict，无法判定**。
  - 回收量是否测出：**未测出**。19:22 轮本地未测出的状态延续。参考值：main 尖端 CI 中 `/favorites` 仍为 1180 KB/1216 KB（分支未合入，该值反映的是旧实现）。
- 待办：需开 PR（或以其他方式触发 CI）才能拿到分支 bundle 实测；合入前须以分支 CI 的 `/favorites` 与首页 chunk 实测为准，本地估算不作数。

## 4. open PR：135 → 137（净 +2）

- 19:22 之后新开 3 个，关闭 1 个：
  - 新开 `#295`（11:34 UTC）fix(ci)：修三项 main 基线失败——/vm 预算、搜索决胜键、palette 基线收紧。**其自身 CI：前端门禁 pass（bundle 门禁在其分支上已过），但 E2E (desktop-chromium) fail、E2E (mobile-narrow) fail、links-pr fail、Playwright 两分片 fail；CI 整体 fail。** 即 #295 修了 bundle 红，但 E2E/links 另有红项待查（本轮未深挖失败原因，留给下一轮）。
  - 新开 `#296`（11:39 UTC）feat(sites)：扩站二轮 263 站——金融/游戏深挖与薄弱叶补强（popularity .7）。
  - 新开 `#297`（12:10 UTC）fix(categories)：分类准确性深审——547 处错归纠正（SEKO 计量泵定性纠正）。
  - 关闭 `#287`（11:34 UTC 更新）fix(web)：/vm 首屏预算修复——错误边界与重组件改动态加载（与 #295 同主题，需注意两者是否重复/冲突，留给合并决策轮核对）。
- 其余 open PR 未逐一核对；总数以 GitHub search `is:pr is:open` 为准：**137**。

## 5. 下一轮候选（供总协调）

1. **bundle 1455>1452（超 3 KB）仍是 main 唯一实质红项**。#295 声称修此项且其前端门禁已过，但 #295 自身 E2E + links-pr 仍红——合入 #295 前须先弄清 E2E/links 失败是 #295 引入还是既有 flake。
2. **favorites 懒加载分支无 CI、无 PR**：回收量至今无实测，开 PR 触发 CI 是唯一可信的验证路径；未开 PR 前不要把“回收”写进任何完成口径。
3. #287 与 #295 同主题（/vm 首屏预算），合入前核对去重，避免双份改动冲突。

## 证据来源

- `git ls-remote origin main` → `ca028e8e8`；`gh api …/commits?sha=main`
- `gh run list --branch main` → run 46872718800（CI，failure）/ 46872716839（Push on main，success）
- `gh run view 46872718800 --job 143430813945 --log`（/tmp/web-gate.log，本机临时文件）→ bundle 1455>1452 实测行
- `gh api …/actions/runs?branch=fix/favorites-cloud-sync-lazy-2026-12-02` → total_count 0；`gh api …/commits?sha=fix/…` → 4 提交
- `gh api search/issues?q=…is:pr+is:open` → total_count 137；`gh pr checks 295` → 前端门禁 pass、E2E/links fail
