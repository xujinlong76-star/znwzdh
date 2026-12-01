# count<base 升级为失败的验证方案（W209）

> 本单只出方案，**不实施**（判据改动需双签）。只读核过脚本，未改任何代码。

## 0. 判据原文（证据）

`scripts/check-no-raw-palette.mjs`：

- `:202` `export function evaluate(counts, baselineFiles, { partial = false } = {})`
- `:207-217` 对照三分支原文：
```
if (base === undefined) {
  additions.push({ file, count });          // :210-212 新增文件
} else if (count > base) {
  violations.push({ file, base, count });   // :212 回增
} else if (count < base) {
  improvements.push({ file, base, count }); // :214-215 下降：只记 improvement
}
```
（任务书说的「:212 判据」实为 `count > base → violations` 那行；`count < base` 在其后 :214-215。）
- `:218-223` `stale`：`partial ? [] : baseline 里有但扫描集没出现`——**staged 模式已经天然不算清零**。
- `:271` `evaluate(scanned.counts, baseline.files, { partial: opts.staged })`——partial 标志已经从 CLI 透进 evaluate。
- `:273-283` 退出码闸门只有 violations + additions：`if (violations.length > 0 || additions.length > 0) { …; return 1; }`。
- `:285-290` improvements/stale 只 `console.log("↓ …建议跑 --update-baseline")`，之后 `:297 return 0`。
- `:248` `opts.staged ? stagedScan(...) : fullScan(...)`，`:294` 日志按 `opts.staged ? 'staged' : '全量'` 分流。

结论：下降/清零目前是**纯提示**，全量跑完 exit 0，收紧完全靠人记得——与任务描述一致。

## 1. 改哪一行 / 影响面 / 如何只在全量·CI 生效

**推荐方案：只改 main() 的退出闸门，不动 evaluate()（单点、最小面）。**

在 `:283` `return 1;` 那段之后、`:285` 的 improvements 打印之前插入：

```js
if (!opts.staged && (improvements.length + stale.length) > 0) {
  for (const item of improvements) {
    console.error(`${P}✖ 基线可收紧（count<base）：${item.file}  ${item.base} → ${item.count}`);
  }
  for (const item of stale) {
    console.error(`${P}✖ 基线可收紧（已清零）：${item.file}（基线 ${item.base}）`);
  }
  console.error(`${P}全量/CI 不允许靠人记得收紧基线：跑 node scripts/check-no-raw-palette.mjs --update-baseline 后提交。`);
  return 1;
}
```

- **为什么不动 evaluate()**：evaluate 是纯函数、被单测直接调用（`scripts/check-no-raw-palette.test.*`）；改它会同时改单测语义和 staged 分类。把「是否阻断」留在 main 的 CLI 策略层，纯函数保持中立，影响面最小。
- **如何只在全量/CI 生效**：唯一开关是 `!opts.staged`。CI 跑的是默认全量（`check:generated`/verify 调该脚本不带 --staged），故新闸门自动生效；`--staged` 走 `:297 return 0`，保持提示。staged 下 `:219-223` 已令 `stale=[]`，不会把「本次没暂存该文件」误判清零；`improvements` 在 staged 下仍可能非空（暂存文件 count 比基线低），但被 `!opts.staged` 挡掉，不阻断。
- **影响面清单**：① CI/verify 的全量检查——凡是基线比当前计数高的文件会立刻红，直到跑 `--update-baseline`；② 本地默认模式同样变严（与 CI 同口径，符合"本地绿即 CI 绿"）；③ `--staged` 行为完全不变；④ `--update-baseline` 行为不变（仍是重写基线后退出 0）；⑤ 单测： evaluate 相关用例无需改；命令行用例中「下降只提示」那条若在全量模式断言 exit 0，需同步改为期望 1（这是**预期语义变更**，不是放宽）。

## 2. 变异自检设计（计数下降不改基线 → 必须红）

用进程内临时目录（仓库外）做，不改仓内文件；每个用例含 finally 字节级还原 + sha 三方对拍：

1. **基线建立**：temp root 写 `src/x.ts` 含 2 处 raw palette 类（如 `bg-emerald-500`），跑 `node scripts/check-no-raw-palette.mjs --update-baseline --root <tmp>` → exit 0，基线记 `{x.ts: 2}`。
2. **变异：计数下降**：把源文件改成只含 1 处 → 跑**全量**模式 → 期望 `EXIT=1`，输出含 `[check-no-raw-palette]✖ 基线可收紧（count<base）：… 2 → 1`。失败信息能看出文件与前后计数。
3. **保留 staged 对照**：同样 1 处、只暂存该文件 → 跑 `--staged` → 期望 `EXIT=0`，仍打印 `↓ 已减少`（提示），证明不误伤。
4. **清零分支**：把源文件 raw palette 全删 → 全量模式 → 期望 `EXIT=1` 且命中「已清零」分支（:288 stale），staged 模式仍 exit 0。
5. **还原绿**：恢复 2 处 → 全量 EXIT=0；或跑 `--update-baseline` 把基线收紧到 1 → 全量 EXIT=0（证明"收紧后放行"路径通）。

**反向保护（防把闸门改假绿）**：把新闸门条件从 `!opts.staged` 改成 `opts.staged`（反转）→ 步骤 2 应变绿、步骤 3 应变红——若没有这个反向变异，无法证明开关真的接在 staged 上。

## 3. 不误伤 --staged 的确认点

- 代码层：闸门唯一条件 `!opts.staged`；`--staged` 时 `:219-223` 已让 stale 为空，improvements 即便非空也被阻断条件挡掉。
- 单测层：`scripts/check-no-explicit-any.test.ts:83-84` 已证明同构 evaluate 的 staged 语义（`evaluate(new Map(), {a:2}, {partial:true}).stale === []`）；palette 的 evaluate 结构相同，可直接类比；实施时应在 palette 的命令行用例里补一条「staged 下降 exit 0」断言。
- 变异层：上面第 3、4 条 staged 对照必须实跑贴 exit，不能只靠阅读代码下结论。

## 4. 实施前置（本单不做的部分，供双签参考）

- 该判据属 CI 门禁语义变更，需总管 + 架构师双签（任务书已说明）。
- 实施后必须重跑：① palette 脚本单测；② `pnpm verify`（全量门禁口径）；③ 一次真实的 `count<base` 变异红/还原绿，贴 sha。
- 若 CI 当前存在未收紧的 palette 基线，第一次接入会让 CI 由绿转红——这是**预期暴露欠账**，不允许通过改阈值/加豁免绕过；应由责任人跑 `--update-baseline` 提交收紧。
