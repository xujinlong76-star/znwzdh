# W332 · make-drama 场景 dump flake 确定化

> 只改 `apps/api/test/scenes-make-drama.test.ts`（在 beforeAll 补足竞争种子）；未动 ai-finder.ts/scene-resolve.ts 实现、未改断言期望（:348「恰 1 个 location」原样）、未 commit/push。临时诊断脚本/副本均已删。

## 1. 扰动矩阵（拿到 CI 缺失的 location 名）
诊断副本：注入 `W332_SUPPRESS` 环境变量，逐项压制某类竞争站的 seed，打印 `LOCATIONS` 后跑原断言。命令：`node w332-perturb.cjs`（内含 4 场景顺序执行 vitest）。

| 场景 | 修前结果 | 修后结果 |
|---|---|---|
| baseline | EXIT=0，`["make-drama / 第六步：发布与变现"]` | 同（EXIT=0） |
| 压制小说站（8 个） | **EXIT=1**，多出 `write-novel / 第二步：选平台投稿签约` | EXIT=0，仅 1 location |
| 压制短剧创作站（4 个） | **EXIT=1**，多出 `make-manga-drama / 第四步：发布到短剧平台` | EXIT=0，仅 1 location |
| 压制设计站（4 个） | **EXIT=1**，多出 `design-poster / 第一步：找灵感` | EXIT=0，仅 1 location |

CI annotation 省略号吞掉的那 1 组，命中的就是这 3 个 location 之一（均为无 `categories` 的关键词回落步，DISTRIBUTE 站描述含「平台/投稿/分账/发布」反串）。证据原文（修前）：
```
=== no-novel-sites EXIT=1
  W332_LOCATIONS=["make-drama / 第六步：发布与变现","write-novel / 第二步：选平台投稿签约"]
  AssertionError: expected [ 'make-drama / 第六步：发布与变现', …(1) ] to deeply equal [ 'make-drama / 第六步：发布与变现' ]
```

## 2. 根因（测试侧确定化可行）
`scene-resolve.ts:109-128`：门控为空→整步回落关键词召回；无 categories 的步直接走关键词。SCENE_PACKS 中这 3 步无门控，靠种子的竞争站把 DISTRIBUTE 站挤出前 4 席：
- `write-novel/第二步`（queries 投稿/小说平台）→ 靠 8 个小说站；
- `make-manga-drama/第四步`（漫剧平台）→ 靠 DRAMA 类目站；
- `design-poster/第一步`（设计灵感/作品集）→ 靠 design-inspiration 站（含「作品集」字面）。
测试原注释 :101-112 已声明「种子须复现全量库竞争格局」——因此确定化 = 补足竞争种子，属测试域、不改期望、不改实现。

## 3. 修改（只加种子，不动断言）
在 `beforeAll` 末尾（塔读小说之后）追加 8 个高信号竞争站：
- 漫剧：`漫剧星球`/`漫剧工场`（DRAMA 类目，描述含「漫剧平台」）；
- 设计：`灵感集`/`创意灵感库`/`作品集网`/`创意作品集`（design-inspiration，含「作品集」压过 DISTRIBUTE 的「发布管理作品」）；
- 小说：`小说投稿网`/`网文平台`（novel-platform，含「投稿」）。
并把 `漫剧星球` 描述里的「投稿」改为「分发运营」（避免自己引入新的反串关键词）。
SHA：`fd74716d…`（改前）→ `3726d033…`（改后）；断言块（:320-355）逐字未动。

## 4. 验收
- **10 连跑全绿**：`node w332-10x.cjs`（循环 10 次 vitest run）→ RUN1..RUN10 全部 `EXIT=0 Tests 15 passed (15)`，`TOTAL green=10 red=0`。
- **扰动复验（修后）**：4 场景全 EXIT=0、并集恒为 1 location（见 §1 右列）。
- **变异自检（撤前置种子→原 flake 复现）**：修前压制小说站 → `EXIT=1`、`W332_LOCATIONS=[...,"write-novel / 第二步：选平台投稿签约"]`、`AssertionError …(1)`；修后同压制 → `EXIT=0` 仅 1 location。即「补seed 前红、补seed 后绿」，同一扰动条件下证明种子是有效防线。另做「压制全部竞争站」→ `EXIT=1`（beforeAll 被注入抑制后 skip，属极端反事实，非断言级证明）。
- 诊断副本在 finally 中删除，测试文件 sha 最终 `3726d033…` 稳定。
- `node scripts/check-pseudo-guards.mjs` → EXIT=0（扫描 516 文件：C1 34/C2 0/C3 0，新增种子未成伪守卫）。

## 5. 结论
走 option ②（测试侧确定化）成立，无需走 (c) 数据域加 categories。CI 那一次偶发红由「竞争种子召回偏弱→DISTRIBUTE 站经关键词回落反串」触发，现已用冗余高信号种子把三条回落路径都压住；10 连跑稳定、扰动矩阵全绿。未改期望凑绿、未动实现、未提交不推送。
