# 进化轮 2026-12-02 20:22 — W1：广东自考 PEAK 修复 rebase 并推新分支

## 任务
把远端旧分支 `fix/exam-peak-guangdong-zikao-2026-11-28` 的提交
`066b152b8f4d10a58419ee90a6d5126a9200c05f` rebase 到当前 main 并推新分支。
合入待 William 定；不合 main、不 force-push、不开 PR。

## 基底
- 工作区：`~/workspace/znwzdh-evolve-1202-2022-round`（未碰 `~/workspace/znwzdh-evolve`，内有他人未提交改动）
- 新分支：`fix/exam-peak-guangdong-zikao-2026-12-02`，基底 `origin/main ca028e8e8`
  （`test(api): make-drama 场景 dump flake 确定化 + CI 分诊归档（W332/W328/W329）`）
- 旧分支落后 main 约 170 提交，不能直接合入；来源提交 066b152b8 已核实含 4 条 PEAK 表目

## cherry-pick
- `git cherry-pick 066b152b8`：`apps/web-overlay/src/lib/exam-calendar.ts` 干净合入（+8 行 = 4 条 PEAK 表目 + 注释）
- 冲突仅一处：`apps/web-overlay/test/exam-1800-cutoff.test.ts`
  - 原因：旧分支世系在 merge-base 之后多加了一段「国考广东考区模拟核验」describe（47 行），
    主线已有同等覆盖（`exam-calendar.ts` 内 post_4985097 节点数据 + `exam-node-link-label-u124.test.ts`），
    且 066b152b8 本身只加了广东自考 describe（6 个 it，76 行）
  - 解法：只保留广东自考 describe（74 行，含注释），丢弃国考广东 describe；其余 main 新内容不动
  - 冲突后文件 1406 行，0 冲突标记，末尾换行已补
- 提交：`ab5ddfe488545d0e207de3fd33a968220c7ca3a9`（cherry-pick 后 amend 补 rebase 说明），2 文件 +83 行
- `NAVHUB_SKIP_PRECOMMIT=1`：定向测试与 typecheck 已在提交前跑过，原因写进提交信息

## 实跑验证（本轮，非沿用旧数）
- 定向测试：`apps/web-overlay/test/exam-1800-cutoff.test.ts` **96/96 全绿**（90 存量 + 6 新增），920ms
  - 注意：根 `vitest.config.ts` 不收录 `apps/web-overlay/test/**`（overlay 目录被 pnpm workspace 排除，
    其执行面是 vendor 镜像 `apps/web/test/**`，而本克隆 `apps/web` 只有 19 个文件的稀疏底座、无此测试镜像）；
    故用 `/tmp/vitest-overlay-2022b.config.ts` 最小独立配置单跑目标文件。
    第一次用 mergeConfig 误把全套件跑起来（include 被拼接而非覆盖），已杀掉重跑，只认第二次的干净结果。
- overlay `tsc --noEmit -p apps/web-overlay/tsconfig.json`：全仓 37051 错，**改动两文件 0 错误**、
  0 条引用改动文件的错误；全部错误都是本克隆缺 react/next/lucide 等模块解析的环境噪声
  （TS2307 1562 条；TS7026 等为其级联），与本次改动无关。
  仓库前端门禁脚本 `scripts/check-frontend-typecheck.mjs` 在本克隆跑不了（缺 `apps/web/tsconfig.json`，稀疏底座）。
- 结论：本次改动引入 0 类型错误；定向测试全绿，可推。

## 推送
- `git push origin fix/exam-peak-guangdong-zikao-2026-12-02`，PUSH_EXIT=0
- 远端 hash `ab5ddfe488545d0e207de3fd33a968220c7ca3a9` == 本地 HEAD，一致
- PR 链接由远端提示给出，未开 PR（按任务要求）

## 遗留问题
- **合入死线：考生报考 2026-12-04 17:00、网上缴费 2026-12-05 17:00。**
  若 12-04 17:00 前未合入 main 并上线，考生报考节点当天 17:00 后仍显示「进行中」直至午夜，
  与 11-27 两节点同一毛病复发；缴费节点同理（死线 12-05 17:00）。请 William 尽快定合入。
- 11-27 两节点（新生预报名 12:00、正式报名 17:00）已过截止日本身无碍，表目仍有回归价值。
- 本克隆 `git fsck` 的 broken link（commit 77287641 缺失，来源克隆悬空提交）已忽略，未 gc。
- `git -c http.version=TLSv1.2` 在本机 git 报 `unknown value` 警告，但推送成功，无影响。
- 下一轮候选：William 点合入后，核对 :3000 上 12-04/12-05 两节点在 17:00 前后文案翻转。
