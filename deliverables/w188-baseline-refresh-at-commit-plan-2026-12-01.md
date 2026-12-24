# W188 · no-raw-palette 基线收紧：收口提交那一刻执行方案（2026-12-01）

> 产出：运维工程师。**本轮只写方案，未改基线、未跑 --update-baseline、未 commit/push。**
> 依据：架构师 W187 补签「同意 W186 收紧」，但**推翻外科手术方案**，改裁定为全量 `--update-baseline`、且在收口提交那一刻执行。

## 0. 架构师裁定摘要（本方案的上游）

1. 用 `node scripts/check-no-raw-palette.mjs --update-baseline` **全量模式**一次收干净 4 项；**不许 --staged**（脚本 :260 自曝「--staged 只会把暂存集写进基线，会丢掉其他文件」）。
2. **不在现在跑，在收口提交那一刻跑**——全量扫工作树，现在跑会把并行会话在途 palette 改动静默烤进基线。
3. 4 项：search-palette.tsx 175→173、favorite-button.tsx 2→0、site-peek-dialog.tsx 73→71、workspace-switcher.tsx 16→0。后两项是「已发出的漏收紧」（git status 无未提交改动、代码已进 HEAD、基线没跟）。

## 1. 当前证据（命令原文 + exit code + 输出）

```
$ git rev-parse --short HEAD
c1e370a6
$ (git status --porcelain).Count
38

$ node scripts/check-no-raw-palette.mjs
[no-raw-palette] ↓ 已减少：apps/web-overlay/src/components/search-palette.tsx  175 → 173（建议跑 --update-baseline 收紧基线）
[no-raw-palette] ↓ 已减少：apps/web-overlay/src/components/site-peek-dialog.tsx  73 → 71（建议跑 --update-baseline 收紧基线）
[no-raw-palette] ↓ 已清零：apps/web-overlay/src/components/favorite-button.tsx（基线 2，可跑 --update-baseline 移除）
[no-raw-palette] ↓ 已清零：apps/web-overlay/src/components/workspace/workspace-switcher.tsx（基线 16，可跑 --update-baseline 移除）
[no-raw-palette] ✓ 全量模式：1131 个源文件，当前 306 个文件 / 5544 处 raw palette 类，均未超过基线；有 4 项可收紧。
EXIT=0
```

算术复核（印证「无隐藏漂移」）：

| 项 | 基线 | 实扫 | 差 |
|---|---|---|---|
| 文件数 | 308 | 306 | −2（两个清零文件移出基线） |
| 处数 | 5566 | 5544 | −22 = 2+2+2+16（四项减少量之和） |

```
$ node -e "...JSON.parse(baseline)..."
baseline files= 308 total= 5566
```

sha256（供执行时刻前后比对）：

| 文件 | sha256 |
|---|---|
| scripts/no-raw-palette-baseline.json | d0f0e3a0642d36ccfc468355e77442fd9e32327b2009bcd296b724e8845a83c4 |
| apps/web-overlay/src/components/search-palette.tsx | 84d026588f7d7bbe7935cf14f0b788dd1ffa26edc1829731e83558cfd447a91d |
| apps/web-overlay/src/components/favorite-button.tsx | 21481c8782e1f334cde57e3d46a0c7d339574fab24bdfd46a656ecca09b3a136 |
| apps/web-overlay/src/components/site-peek-dialog.tsx | 63cde56f4813bcaabd498a7bf5d7cda3a815591a2c4f0d4e10efb97e78a6ce7a |
| apps/web-overlay/src/components/workspace/workspace-switcher.tsx | 113bf63b8782b761c05c018415771e68ee430fbf308d38f592c31914e37a9e4a |

**关键现场（执行时刻的硬前置）**：当前 `git status --short` 显示 `search-palette.tsx` 与 `favorite-button.tsx` **仍是 M（在途未提交，W184 的 fill-yellow-400 修复还没进 HEAD）**；`site-peek-dialog.tsx` 与 `workspace-switcher.tsx` 无改动、已进 HEAD。这正是「现在跑会把在途改动烤进基线」的实证——**必须等前两个文件的修复提交进 HEAD、工作树对该四文件干净**，才能执行刷新。

## 2. 在 W128 八段清单里的位置：段5

归属 `deliverables/w160-w128-eight-commit-verification-checklist-2026-11-30.md` 段5「结构活 A：字号治理 / 设计 token」，理由：
- 该段文件清单含 `apps/web-overlay/src/styles/globals.css`、`docs/design/feedback-report-spec-2026-11-29.md`，W160 已把 `node scripts/check-no-raw-palette.mjs` 列为该段提交前验证命令；
- 4 项里 search-palette.tsx / favorite-button.tsx 的 fill-yellow-400 修复属设计 token 收敛（设计师 W184），与段5 同域；
- site-peek-dialog / workspace-switcher 的漏收紧是同族历史欠账，随该段一并收口，避免单开提交段。

**执行顺序（段5 内）**：先修 a11y 断言（W160 标注的段5 第一前置）→ 提交者确认 4 个源码文件已进 HEAD → 跑本方案 §3 命令序列 → 再进入段6。

## 3. 执行时刻完整命令序列（提交那一刻，逐条 exit 0 才继续）

### 步骤 A · 前置 no-hidden-drift 复核（**不许盲跑 --update-baseline**）

```bash
# A1 重跑门禁，确认 4 项数字与本报告 §1 完全一致；有任何新增/变化立即停下报告
node scripts/check-no-raw-palette.mjs
#   期望 EXIT 0，且仍只报这 4 项、数字仍为 175→173 / 73→71 / 2→0 / 16→0、
#   全量仍为「306 个文件 / 5544 处」；若出现第 5 项或任一数字变化 → STOP，见 §5 fail-safe

# A2 确认 4 个源码文件的在途改动已提交、工作树对它们干净
git status --short -- \
  apps/web-overlay/src/components/search-palette.tsx \
  apps/web-overlay/src/components/favorite-button.tsx \
  apps/web-overlay/src/components/site-peek-dialog.tsx \
  apps/web-overlay/src/components/workspace/workspace-switcher.tsx
#   期望输出为空。若仍见 M / ?? → STOP：W184 修复未进 HEAD，全量刷新会烤进在途内容

# A3 记录刷新前 sha256（与本报告 §1 表比对；baseline json 应仍为 d0f0e3a0…）
node -e "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha256').update(f.readFileSync('scripts/no-raw-palette-baseline.json')).digest('hex'))"
```

### 步骤 B · 执行刷新（全量，非 staged）

```bash
node scripts/check-no-raw-palette.mjs --update-baseline
#   期望 EXIT 0；输出应显示基线已收紧（4 项落地）
```

### 步骤 C · 刷新后验证

```bash
# C1 门禁仍绿，且不再提示「有 4 项可收紧」
node scripts/check-no-raw-palette.mjs
#   期望 EXIT 0，且输出不再含 "↓ 已减少 / ↓ 已清零 / 有 4 项可收紧"

# C2 diff 只落在本基线文件（外科手术式结果核验）
git diff --stat -- scripts/no-raw-palette-baseline.json
#   期望：仅该文件，4 项计数变化；其他文件基线值一个字节不动

# C3 刷新后 sha256（应与刷新前不同，记录入提交说明）
node -e "const c=require('crypto'),f=require('fs');console.log(c.createHash('sha256').update(f.readFileSync('scripts/no-raw-palette-baseline.json')).digest('hex'))"
```

### 步骤 D · 变异自检（证明收紧后回退必红）

自包含 node 脚本（**临时副本里做，finally 字节还原**，不碰主工作区已跟踪文件）：

- 变异点：`apps/web-overlay/src/components/search-palette.tsx:3564` 的 `fill-primary` 改回 `fill-yellow-400`（即 W184 修掉的那处）。
- 期望：`node scripts/check-no-raw-palette.mjs` → **EXIT 1**，报「回增 173→175」（新基线 173，改回后计数 175）。
- 还原：finally 用 `fs.writeFileSync` 写回原始字节，复验 sha256 == §1 表中 search-palette.tsx 的 84d02658…；再跑门禁 → EXIT 0。
- 报告贴三方 sha：变异前 / 变异后 / 恢复后，且恢复后 == 变异前（逐字节一致）。
- 注意（踩坑）：不用 PowerShell `.Replace()`/`Set-Content`（吞引号、破坏 UTF-8 中文）；用 Node fs 字节安全读写。变异必须在临时 worktree 或把文件读到临时副本后改，绝不直接改主工作区已跟踪文件。

## 4. fail-safe：执行时刻计数已变怎么办

| 情形 | 处置 |
|---|---|
| A1 出现第 5 项收紧提示，或 4 项数字与 §1 不一致 | **停止**，不跑 --update-baseline。报告新增项属于哪个在途改动、数字变化，交总管裁定是否扩大刷新范围 |
| A2 四文件中任一仍为 M/?? | **停止**。W184 修复未进 HEAD；先让前端提交，再回到 A1 |
| A1 全量处数不再是 5544 或文件数不再是 306（且非上述 4 项差异） | **停止**。说明有并行会话在途 palette 改动，全量刷新会把它烤进基线；等其提交或回退后再复核 |
| B 执行后 C1 仍提示可收紧 | 说明基线未写全，检查 `--update-baseline` 是否用了全量（无 --staged），重跑 B（仍需先过 A） |
| D 变异自检 EXIT 0（未报回增） | 说明基线没真正收紧到 173，回退仍无守卫——**撤销本次刷新**（git checkout HEAD -- baseline json），报告并停止 |

## 5. 后续项（架构师提议，单独走双签，本轮不做）

把 `scripts/check-no-raw-palette.mjs` 的 `count < base` 从「提示跑 --update-baseline」升级为**失败**（仅全量/CI 生效，`--staged` 保持提示），根治「收紧靠人记得」——这样基线一旦有可收紧项就红灯，强制随代码同批收口。改动门禁判据须架构师 + 总管双签，本方案仅登记为后续项，不执行。

## 6. 本轮边界遵守声明

- 未改 `scripts/no-raw-palette-baseline.json`（sha256 仍为 d0f0e3a0…）；
- 未跑 `--update-baseline`；
- 未改 `scripts/check-no-raw-palette.mjs` 判据；
- 未改 apps/、packages/ 业务代码；
- 未 commit / push；
- 唯一写入：本方案文件（deliverables/）。
