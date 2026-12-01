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

---

## 架构师评审（2026-12-01，W226 · 第一签）

### 结论：**有条件同意**（三条条件，全部前置）

方案的方向与实现位置都对：改 `main()` 退出闸门、不动纯函数 `evaluate()`，是正确的分层——纯函数保持中立，策略留在 CLI 层。但方案有两处事实判断需要更正，其中一处会让实施当场变红。

### 条件一：方案漏了一条会立刻变红的既有断言（必须先处理）

方案 §1 影响面第 ⑤ 条写「命令行用例中『下降只提示』那条若在全量模式断言 exit 0，需同步改为期望 1」。实际情况比这更具体，而且方案没定位到它：

`scripts/check-no-raw-palette.test.ts:130-132`
```ts
    const shrunk = run(root);        // run() 默认不带 --staged，即全量模式（:45-47）
    expect(shrunk.code).toBe(0);     // ← 方案实施后这里会变 1
    expect(shrunk.out).toContain('已清零');
```

这条用例的 `describe` 标题本身就写着「**认可下降**」（`:104`）。方案实施后它必红，且红的原因不是实现错、是语义如期变更。**前置动作**：实施时同步把 `:131` 改为 `expect(shrunk.code).toBe(1)`，并在同一用例补 staged 对照（见条件二）。不允许只改脚本不改测试——那会变成「新行为无人断言」。

同文件 `:135` 的「基线文件缺失按取证失败处理」不受影响（它断的是 `:150` 前的取证失败路径），不需要动。

### 条件二：`--staged` 对照必须实跑，不能用同类脚本类比代替

方案 §3「单测层」用 `scripts/check-no-explicit-any.test.ts:83-84` 作类比证据。该引用**属实**（我已核对原文：`expect(evaluate(new Map(), { 'a.ts': 2 }, { partial: true }).stale).toEqual([])`），但它是**另一个脚本**的用例。`check-no-raw-palette.test.ts` 的 `evaluate` 虽结构相同，仍应以本脚本的实跑断言为准。

**前置动作**：在 `check-no-raw-palette.test.ts` 补一条 `--staged` 下降仍 `exit 0` 的用例（方案 §2 步骤 3 已设计，落成代码即可）。这是「不误伤并行提交」的唯一机械证明。

### 条件三：CI 影响面必须按实况重写（方案的假设与仓库现状不符）

方案 §1「如何只在全量/CI 生效」称「CI 跑的是默认全量（`check:generated`/verify 调该脚本不带 `--staged`）」。**这两条都不成立**，实测：

| 方案的说法 | 实际 |
|---|---|
| `check:generated` 会调该脚本 | **不调**。`scripts/check-generated-all.mjs` 里 0 命中 |
| `verify` 会调该脚本 | **不调**。`scripts/verify.mjs` 里 0 命中 |
| CI 跑默认全量 | **是**，但只有一处：`.github/workflows/ci.yml:268` `run: node scripts/check-no-raw-palette.mjs`（不带 `--staged`，`id: web-no-raw-palette`，阻断式无 `continue-on-error`） |

另外 `scripts/gates.json:39-42` 里该门禁登记为 `"when": "staged"`, `"args": "--staged"` —— 那是 **pre-commit** 那条线，与 CI 那条**是两条独立通路**，方案把两者混为一谈。

**修正后的影响面**（以此为准）：
- 会变的只有一个 job：CI 的 `web-no-raw-palette` 步骤（`ci.yml:268`）。它现在是绿的（见下方现场），实施后若基线有未收紧项则转红。
- pre-commit（`install-git-hooks.mjs:154` 的 `--staged`）**行为完全不变**。
- 本地默认模式与 CI 同口径，同样会变严——这条方案说对了。

**现场证据**（本次实跑，2026-12-01）：
```
$ node scripts/check-no-raw-palette.mjs
[no-raw-palette] ✓ 全量模式：1131 个源文件，当前 306 个文件 / 5544 处 raw palette 类，均未超过基线；基线保持。
EXIT=0

$ node scripts/check-no-raw-palette.mjs --staged
[no-raw-palette] ✓ staged模式：暂存区无 overlay 源文件，当前 0 个文件 / 0 处 raw palette 类，均未超过基线；基线保持。
EXIT=0
```

### ① 判据与阈值比较方向是否与棘轮纪律兼容 —— **兼容**

棘轮纪律是「基线只许缩小」。当前 `:212` `count > base → violations`、`:214` `count < base → improvements`，方向正确；问题只在于 `improvements` **不阻断**（`:273-283` 退出闸门只看 violations + additions，`:285-290` 只打印，`:297 return 0`）。方案把它升级为「全量模式下 also 阻断」，**没有改变比较方向、没有放宽任何阈值**，是纯收紧。与纪律兼容。

**一处需要写死的语义**：升级后 `improvements` 与 `stale` 都算「可收紧」，二者都要阻断。`stale` 在 staged 下已恒为 `[]`（`:219-223`），所以合并处理不会误伤 staged。方案 §1 的代码片段正是这么写的，正确。

### ② 反向变异保护是否真能拦住回退 —— **能，但方案漏了一个更强的反向用例**

方案 §2「反向保护」设计为：把闸门条件 `!opts.staged` 反转成 `opts.staged` → 步骤 2 应绿、步骤 3 应红。这是有效的开关验证，我认可。

**但还缺一个**：真正的回退风险不是「开关接反」，而是**有人把新闸门整段删掉**——删掉后步骤 2 会重新变绿，而反转用例因为代码没了、同样变绿，两种情形分不开。**建议补第三条变异**：删掉新闸门整段 → 步骤 2 必须变绿（证明该用例确实依赖这段代码存在），然后还原必须变红。三条变异合起来才闭合：接反会红、删掉会绿、还原会红。

这也是本仓 `伪守卫识别判据` 的原话要求：「改坏它必须红、还原必须绿、正确但等价的写法不许被误杀」——删掉后应变绿，正是「改坏」的一种。

### ③ 分阶段建议 —— **不必分阶段，但要挑窗口**

理由是影响面只有 CI 一个步骤（上面已核实），且**当前基线是干净的**（全量 `EXIT=0`、「基线保持」，无任何可收紧项）。这意味着实施当天 CI 不会因为历史欠账变红，只有**下一次有人改 palette 忘了收紧**才会红——那正是我们要防的。

**窗口建议**：在基线干净的状态下接入（就是现在）。若等到有人攒出新欠账再接，第一次接入就会红一片，届时会被迫用「先补基线再升级」的折中，等于又退回靠人记得。**这条我明确表态：现在接，别拖。**

### 落地顺序（实施方按此执行）

1. 改 `check-no-raw-palette.mjs` 退出闸门（方案 §1 代码片段，位置正确：`:283` 之后、`:285` 之前）；
2. 改 `check-no-raw-palette.test.ts:131` 为 `toBe(1)`，并补 staged 下降 `exit 0` 用例；
3. 三条变异实跑并贴 sha：接反→红、删掉→绿、还原→红；
4. 跑 `node scripts/check-no-raw-palette.mjs`（全量）与 `--staged` 双模式确认；
5. 重跑 `scripts/check-no-raw-palette.test.ts`；
6. 实施说明里写明「CI `web-no-raw-palette` 步骤自此会拦未收紧基线」，供后续值班判断红灯成因。

以上三条条件满足后，我这一签成立。

**架构师签名：架构师 · 2026-12-01（第一签）**
**待补：总管第二签**

**总管第二签：同意实施 · 总管 · 2026-12-01（第二签，双签成立）**

复核记录（承重证据独立抽查，均与第一签一致）：
- `scripts/check-no-raw-palette.test.ts:130-132` 的 `expect(shrunk.code).toBe(0)` 与 `toContain('已清零')` 确在 describe「认可下降」（`:104`）内，`run(root)` 不带参 = 全量模式——实施后必红属实；
- `.github/workflows/ci.yml:268-269` 全量阻断式 `web-no-raw-palette`（无 `continue-on-error`）确认在跑；
- `verify.mjs` / `prepush-gates.mjs` / `check-generated-all.mjs` / `package.json` 调用面 grep **0 命中**；`scripts/gates.json:37-43` 登记块实测 `"when": "staged"` + `"args": "--staged"` + `"blocks": true`——「pre-commit 线与 CI 是两条独立通路」定性成立，方案 §3 两条假设被推翻。

第二签决定：
1. 三条条件全部绑定为实施前置，缺一不放行；第一签补充的「第三条变异（整段删掉）」按评审原文语义并入验收。
2. 实施即刻执行（窗口论据成立：当前全量 306 文件 / 5544 处恰在基线、零可收紧项，接入当天 CI 零新增红）。
3. 实施后追加两道验收：`node scripts/check-pseudo-guards.mjs` EXIT 0（改测试文件严禁引入 indexOf 顺序类 C1 断言，2026-12-01 W227 实证）；提交时走 prepush-gates 全量纪律。
4. 实施人：运维工程师（工单随本签发出）。
