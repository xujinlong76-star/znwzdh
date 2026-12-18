# ADR-0014 · 文档生成物冲突根治：main 合并后统一 regen job（B 项规格，只立项不实施）

> 作者：架构师 ｜ 状态：**Proposed（攒批裁定，未实施）** ｜ 双签人：架构师 + 山羊胡网总管 ｜ 日期：2026-12-16
> 性质：规格冻结。本 ADR 只钉死方案、契约与接线前提，不改 CI workflow、不改生成物、不写 main；
> 授权前提（GITHUB_TOKEN 写 main / job 级 contents: write）由总管攒批呈 William 裁定后才可实施。
> 依据：19:28 生成物冲突研究（21cbd6c3f 实测 20 冲突中三生成物全 CONFLICT；近 30 天 928/3669 提交触及生成物，25.3%）。

---

## 0. 一句话决策

**PR 侧禁带生成物（A 项已落地，commit 047740379）+ main 合并后由单一 regen job 统一重出三份生成物（本 ADR 规格）**：
并行 PR 不再各自提交状态快照型生成物，冲突源从源头消失；生成物只由 main 上的自动 job 在合并后重算并提交一次。
C 项（去时间戳，commit cbef89ddf）是配套止血：让同一语义的重出不再因时间戳行产生文本冲突。

## 1. 问题与根因

- 三份生成物（docs/CODEBASE_FILE_INDEX.md、docs/docs-index.json、docs/metrics.json）都是**状态快照**：内容随仓库整体状态（文件数/行数/路由/测试数/时间戳）变化。
- 并行 PR 各自改源码后按门禁要求重出生成物 → 三个 PR 的分支带着语义不同（哪怕只差时间戳）的生成物 diff。
- 合并时的 git 文本合并对这类『同一文件、不同快照』无能为力 → CONFLICT；解冲突后又要手工重出，反复消耗（git log 有 35 条『解 file-index/metrics 冲突并重出』提交）。
- 现有门禁只拦『单文件漂移』（三份 --check）与『交叉矛盾』（consistency），不拦『PR 该不该带生成物』，也不负责合并后统一重出。

## 2. 约束

1. **不改 CI workflow 以外的边界**：本 ADR 只描述接线，不落地；落地须另开工单并经授权。
2. **不写 main 除非授权**：regen job 要 `contents: write` 且 `GITHUB_TOKEN` 对 main 有写权限，默认 fork PR 的只读 token 不够；须总管攒批呈 William。
3. **生成物只能由生成器重出**：禁止手改（AGENTS.md 与本 ADR 共同约束）。
4. **不能循环触发 CI**：regen job 的提交必须标记 `[skip ci]` 或用 GitHub App token 的 push 事件过滤，避免『生成物更新→再触发 regen→无限循环』。
5. **并发串行化**：同一时刻只允许一个 regen 写 main；用 concurrency group（如 `regen-artifacts`）串行，取消进行中的重复运行。
6. **失败可见**：regen 失败（生成器抛错/校验不过）必须让 job 红并通知，不得静默跳过。

## 3. 候选方案（取舍）

### 方案 A：merge driver 自动合并生成物 —— 否决

- 半合并状态下重算不可信：git merge driver 拿到的是三个版本（base/ours/theirs）的中间态，仓库文件集并非任一真实提交，生成器读到的 git ls-files 与磁盘可能不一致。
- GitHub 服务端合并完全不走本地 merge driver，等于对主要合并路径无效。
- 结论：不作为核心方案。

### 方案 B1：CI 每个 PR 重出生成物并提交回 PR —— 否决

- 仍需写 PR 分支（fork PR 无权限），且 PR 间冲突源未消除，只是把冲突用户换成 bot。

### 方案 B2（推荐）：PR 禁带生成物 + main 合并后统一 regen job

- PR 侧（A 项已落地）：check-generated-not-in-pr.mjs 在 PR diff 命中三份生成物任一即 exit 1；本地/非 PR 上下文跳过。
- main 侧（本 ADR）：合并完成后由一个 job 顺序重出三份生成物，若与 HEAD 有 diff 则提交回 main（`[skip ci]`）。
- 冲突源从源头消失：PR 不带生成物 → 合并无生成物 diff → 无需解生成物冲突；生成物只由 main 单一写者产出。

### 方案 C（终局）：生成物出仓（不进 git） —— 记录不实施

- 把三份生成物移出 git（改 .gitignore + 按需生成），彻底消除冲突面；但 docs 引用与 --check 门禁都要改，代价大，列长期终局，本轮不做。

## 4. 决策（B2 规格）

### 4.1 PR 侧（已完成，引用）

- commit 047740379：scripts/check-generated-not-in-pr.mjs + 测试 8 例 + check-governance GATES + gates.json 登记。
- 判定输入优先级：NAVHUB_PR_FILES → NAVHUB_PR_FILES_FILE → GITHUB_EVENT_PATH(pull_request: git diff base...head)。

### 4.2 main 侧 regen job（待实施，规格）

- **触发**：`push` 到 main 且 commit author 不是 regen bot（避免自触发）；或 `workflow_run`（合并完成事件）。
- **权限**：`permissions: contents: write`；使用具备 main 写权的 token（ William 裁定后，用 GitHub App token 或放宽 GITHUB_TOKEN 的 workflow 权限）。
- **并发**：`concurrency: { group: regen-artifacts, cancel-in-progress: false }`。
- **步骤**（顺序固定，全部用 `node` 而非 Electron execPath）：
  1. checkout main（fetch-depth 0），安装依赖（node scripts/gen-* 为零依赖，但 consistency 要 git）。
  2. `node scripts/gen-file-index.mjs`
  3. `node scripts/gen-docs-index.mjs`
  4. `node scripts/gen-docs-metrics.mjs`
  5. `node scripts/check-generated-consistency.mjs`（必须 exit 0）
  6. `git diff --quiet -- docs/CODEBASE_FILE_INDEX.md docs/docs-index.json docs/metrics.json || git add <三份> && git commit -m 'chore(regen): 统一重出文档生成物 [skip ci]' && git push`
- **失败语义**：任一生成器/一致性校验非 0 → job 红，不提交、不 push；在 Step Summary 写明哪一步红。
- **幂等**：连续两次运行，第二次 diff 为空 → 不提交（C 项去时间戳后 FILE_INDEX 已确定性；docs-index/metrics 的 generatedAt 仍每次变，需在实施前先完成它们的时间戳确定性，见 §5 依赖）。

## 5. 依赖与前置（实施前必须满足）

1. **授权**：William 批准 GITHUB_TOKEN / GitHub App 写 main（本 ADR 只攒批裁定，未获批准前不改 CI、不写 main）。
2. **时间戳确定性补齐**：C 项已让 gen-file-index 输出确定性（cbef89ddf）；gen-docs-index（generatedAt，:48/:367）与 gen-docs-metrics（generatedAt，:170）仍在文档工程师在途分支（docs/gen-docs-index-dynamic-1216 / docs/gen-docs-metrics-drizzle-dynamic-1216），待它们落地并去时间戳后，regen job 才能幂等（否则每次 push 都因 generatedAt 产生新 diff）。
3. **PR 侧 A 项合并**：check-generated-not-in-pr.mjs 所在分支（feat/pr-generated-artifacts-1216，047740379）需先并入 main，PR 禁带才生效。

## 6. 影响面清单

- CI：新增一个 regen job（.github/workflows/ci.yml 或独立 workflow）——需总管+运维裁定，本 ADR 不落地。
- 权限：job 级 contents: write + token 策略变更——需 William 授权。
- 生成物：三份文件从『PR 各自产出』改为『main 单一产出』——docs/ 引用口径不变。
- 门禁：现有三份 --check + consistency 不变（仍是 regen job 的校验步骤）。
- 分支保护：ci-passed 保持不变；regen 的 `[skip ci]` 提交不得绕过必经检查（靠 skip ci 而非改保护规则）。

## 7. 回滚方案

- 立即停用：在 CI 侧 disable regen workflow / job，PR 侧 A 项守卫保留（不影响历史 PR）。
- 已提交的生成物保持 git 历史，无需回退；下一位合并者按旧流程手工重出即可。
- 若 regen 曾错误写 main：用 `git revert` 撤销该 `[skip ci]` 提交，不改分支保护。

## 8. 验证计划（实施后）

- 造两个并行 PR（都改源码、都不带生成物）→ 合并均无生成物冲突。
- 合并后 regen job 自动跑一次，三份生成物更新并提交回 main；第二次运行 diff 为空不提交。
- 门禁：三份 --check + consistency 全绿；check-governance 无新增红。
- 对照 A 项引入前的 21cbd6c3f（生成物全 CONFLICT），同场景应 0 冲突。

## 9. 状态与流转

- 本 ADR：**Proposed**。待总管攒批呈 William 裁定 §5.1 授权后，另开实施工单（改 ci.yml + token + 去时间戳依赖 §5.2）。
- 在授权前，任何人不得据本 ADR 改 CI workflow 或写 main。
