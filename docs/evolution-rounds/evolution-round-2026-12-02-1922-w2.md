# W2 worker 笔记 — drama 门控真实库验证（2026-12-02 19:22 进化轮）

## 结论先行

**1. 真实库非空性（live 库只读快照，2026-12-02 19:25 CST，398 站）：**

| 分类 id | 总数 | live（active + enabled + 未删除） | broken |
|---|---|---|---|
| `reg-video-platforms`（视频平台） | 1（哔哩哔哩） | **0** | 1 |
| `reg-short-drama-platform`（平台短剧） | 12 | **4**（抖音、咪咕视频·短剧、繁花剧场、喜番短剧） | 8 |
| `reg-short-drama-free`（免费短剧） | 8 | **1**（GoodShort） | 7 |
| `reg-short-drama-distribute`（创作者分发） | 4 | 4 | 0 |

门控按 `categoryId` 过滤（`scene-resolve.ts:95-128`，不看 `sub_category_id`；这两个 id 也无任何站用作 `sub_category_id`）。检索只取 `statuses: ["active"]`（`copilot.ts:172-176`），broken 站不进召回。

**2. 两步召回（真实库快照 + 门控提交 f7a74788e，2 轮结果逐字一致）：**

- **第一步正常**：`fallback=false`，4 席全在门控内——咪咕视频·短剧、喜番短剧、抖音（平台短剧）、GoodShort（免费短剧）。
- **第二步确定性回落为空**：门控召回 0 站 → `fallback=true`，回落兜底 4 席（AIVA、学习强国、OpusClip、Pexels），页面按 `fallback` 标「相关推荐」徽章 + 「这一步暂无对口工具」提示（`apps/web-overlay/src/app/scenes/[id]/page.tsx:145-153`，代码核实，未做浏览器实访）。
- **分发站泄漏 0**：两轮 watch-drama 展开均无 4 个分发站；真实库下「在线视频」召回 top-12 里根本没有分发站（快手不在列），比 W4 合成种子测得的第 6 位更远离截断线。

**3. 是否需要修正：需要登记问题，但本轮不动手。** 第二步回落是门控按设计工作的结果（堵住了泄漏），暴露的是数据缺口而非代码 bug：真实库根本没有「长剧/电影」观看类库存——唯一的视频平台站哔哩哔哩是 broken，平台短剧的 4 个 active 站里只有咪咕视频·短剧能被第二步查询召回，且已被第一步跨步去重消耗。最小修正不在代码侧（见 §4 方案登记），且任务约束实现 lane 是 W7 的事，本 worker 不写 worktree 文件。

**4. 「4 站泄漏」原始观测来源：已找到，不是线上真实库，是 main CI。** GitHub Actions main CI run **46841076414**（commit `c68001afa`，2026-12-02 08:25:04Z），job「测试（SQLite 分片 1/3）」（job id 143343490850），`apps/api/test/scenes-make-drama.test.ts:320–349` 三轮全场景 dump 断言失败：`expected ['make-drama / 第六步：发布与变现', …(1)] to deeply equal ['make-drama / 第六步：发布与变现']`。同错复现于 run 46847519519（`bd629df90`，09:05:34Z）；1822 轮复核时分片 1/3 已 success（见 1822-w2 对照表）。精度 caveat：vitest diff 原文只证明并集多出 **1 个**位置元素，1722-w3「4 个分发站泄漏进 watch-drama 第二步」是概括表述，diff 本身不能证明 4 站齐漏；且该测试用的是合成种子库，不是线上真实库。此后本地 5 次 vitest + 6 轮探测 + 本轮真实库 2 轮均未复现。

---

## 1. 方法（只读、可复现）

- **数据源**：live 库 `/home/hatch/workspace/znwzdh-dev-stack/data/navhub.db`（:3000/:8787 服务所用库，服务未重启、未写库）。用 `sqlite3 "file:...?mode=ro" ".backup /tmp/w2-live-20261202.db"` 做一致性快照（WAL 安全），探测只读该副本。快照时间 2026-12-02 11:25 UTC（19:25 CST）；运行时重启清掉 /tmp 后 11:27 UTC 重备一份，站数与分类计数逐字相同（398 站；平台 active 4、视频平台 active 0、broken 259）。
- **代码**：1822-round worktree（含门控提交 `f7a74788e`），只 import 不修改；探测脚本放 /tmp（Node 24 类型剥离直跑，与 W4 同法）。复现：`cd <worktree>/apps/api && node /tmp/probe-w2-live.ts`（脚本已随 /tmp 清空丢失，逻辑 = `createContext(lite, 快照路径)` + `resolveSceneDetail(watch-drama)` 2 轮 + 逐查询 `retrieveCopilotCandidates(pinCategory:false, lexicalOnly:true)`）。
- **本轮 worktree `znwzdh-evolve-1202-1922-round` 不存在**（W7 尚未建），故用上轮 worktree 代码核实；未在任何 worktree 写文件。
- **硬边界遵守**：未碰 `~/workspace/znwzdh-evolve`；未占 :3000/:8787（只读了 :3000 `/api/health` 一次确认服务在跑，未发写请求）；未合 main、未开 PR、未花钱、未碰服务器与账号、未对外发消息、未删数据；除本笔记外未写任何文件。

## 2. 真实库分类计数（SQL 实测，快照库）

```sql
-- category_id 分组：total / live_active(deleted_at IS NULL AND enabled=1 AND status='active') / broken
reg-short-drama-distribute  4   4  0
reg-short-drama-free        8   1  7
reg-short-drama-platform    12  4  8
reg-video-platforms         1   0  1
-- 全库：398 站；active 138；broken 259（与 MEMORY 记的 259 一致）
```

- `reg-video-platforms` 唯一站：哔哩哔哩（`nav-851b8e2cbc38`，broken）。描述含「视频」（「国内视频社区…」），故**一旦状态修回 active，第二步查询「在线视频」→改写「视频」即可词法召回它**——见 §4 方案 A。
- `reg-short-drama-platform` 4 个 active：抖音、咪咕视频·短剧、繁花剧场、喜番短剧。8 个 broken：快手、爱奇艺、腾讯视频、优酷、芒果TV、央视频、ReelShort、DramaBox——其中 6 个中文站描述均含「短剧」；腾讯视频、央视频标题含「视频」，修回 active 后也可能进第二步召回（须复测，见 §4）。
- `reg-short-drama-free` 唯一 active：GoodShort；红果短剧等 7 站 broken。

## 3. 逐查询召回（真实库，lexicalOnly + active，`retrievalQueryOf` 后）

| 查询 | 命中 | 门控内命中 | 备注 |
|---|---|---|---|
| 「短剧」 | 9 | 5（#1 咪咕视频·短剧、#2 喜番短剧、#3 抖音、#7 GoodShort、#9 繁花剧场） | #4 SkyReels、#5 河马剧场、#6 红果漫剧、#8 番茄小说在门控外 |
| 「影视」 | 1 | 0（仅 AIVA，`reg-ai-audio-voice`） | 与 W4 合成种子「0 命中」一致方向 |
| 「在线视频」 | 12 | 1（#7 咪咕视频·短剧） | 其余为学习强国、OpusClip、Pexels、Mixkit、剪映专业版、Genmo、Pixabay、Runway、SkyReels、iStock、即梦AI；**无分发站、无哔哩哔哩**（broken 被 active 过滤排除） |

## 4. 两轮完整展开（`resolveSceneDetail`，逐字一致）

```
ROUND 1/2  retrievalFailed=false  siteCount=8
  STEP 第一步：找短剧平台  fallback=false  n=4
    - 咪咕视频·短剧 / 喜番短剧 / 抖音 / GoodShort（全在门控内）
  STEP 第二步：看长剧与电影  fallback=true  n=4
    - AIVA（reg-ai-audio-voice）、学习强国（reg-online-courses）、
      OpusClip（reg-ai-video-editing）、Pexels（reg-stock-media）
  DISTRIBUTE-LEAK in watch-drama: 0
```

回落链：第二步门控召回 = 「影视」0 站 + 「在线视频」仅咪咕 1 站；咪咕已被第一步跨步去重（`usedAcrossSteps`）消耗 → 门控召回 0 → 整步回落关键词召回（不过滤），`fallback=true`。回落取词顺序是查询顺序：先「影视」的 1 站 AIVA，再「在线视频」补 3 席（学习强国、OpusClip、Pexels）。

**回落兜底机制正常，但内容不对口**：AIVA 是 AI 音频工具、学习强国是在线课程站，都不是「看长剧与电影」的站。页面诚实标注「相关推荐」+「这一步暂无对口工具，下面是按关键词找到的相关网站，仅供参考」，无冒充；但用户按「看长剧与电影」点进来，第二步给出的 4 站没有一个能看长剧/电影——这是体验缺口，不是标注缺口。

## 5. 为什么第二步为空（根因，三点缺一不可）

1. `reg-video-platforms` 在真实库只有哔哩哔哩 1 站且 status=broken → 检索 `statuses: ["active"]` 直接排除，贡献 0。
2. `reg-short-drama-platform` 的 4 个 active 站里，只有咪咕视频·短剧能被「影视」/「在线视频」召回（#7）；抖音、繁花剧场、喜番短剧的标题/简介不含「影视」/「视频」，零命中。
3. 唯一的候选咪咕视频·短剧已被第一步「短剧」查询先取走（跨步去重），第二步无站可用。

附带：8 个 broken 平台站里 6 个中文站描述含「短剧」不含「视频」，即使修回 active 也只会先挤进第一步，对第二步的直接贡献只剩标题含「视频」的腾讯视频、央视频（+ 哔哩哔哩）——须复测，不能先下结论。

## 6. 修正方案登记（本轮不动手）

**登记问题 W2-1922-1：watch-drama 第二步在真实库下确定性回落（fallback=true），回落内容与「看长剧与电影」不对口。**

- **方案 A（推荐，数据侧，0 行代码）：修 broken 状态 → 复测。** 259 站 broken 里大量是 DNS-SSRF 误判（PR #208 已合入 main，巡检 12-02 18:54 起走真 DNS；但本快照 19:25 仍为 259 broken，巡检重查尚未翻回——状态修复进度待巡检侧确认）。若哔哩哔哩、腾讯视频、央视频翻回 active，第二步门控召回有望非空（哔哩描述含「视频」，腾/央标题含「视频」）。**修复后必须重跑本轮探测**（同一脚本换新快照），以实测为准，不可凭文案推断。成本：0 代码 + 一次复测。
- **方案 B（不推荐，定义侧扩门控）：** 把第二步门控扩到「在线视频」实际命中的分类（如 `reg-ai-video-editing`、`reg-stock-media`）——会把剪辑/素材工具贴上「看长剧与电影」标签，是错贴，不采纳。真实库无「长剧/电影」专属分类是数据模型缺口，新建分类 + 重分类是数据工程，不是 2 行门控能解决的。
- **方案 C（定义侧改文案/查询，约 2–5 行 + 测试，需 coordinator 定）：** 若方案 A 复测后第二步仍空，改第二步标题与查询去匹配真实库存（例如去掉「长剧与电影」承诺，或改查能召回哔哩哔哩等站的词），或接受回落并收窄回落口径。改动 ≤50 行且有测试覆盖才符合动手条件，但**实现 lane 是 W7 的事**，本 worker 只登记，不改、不提交。
- **现状可接受的底线**：门控本身按设计工作（泄漏 0 站），回落有诚实标注；第二步空不是回归，是门控把「无库存」显形了。不要为消灭 fallback 而放宽门控。

## 7. 「4 站泄漏」来源核实（已找到，见结论 §4）

- 首次出现：1722 轮 W3 笔记（`evolution-round-2026-12-02-1722-w3.md:64`）与 W2 笔记（`evolution-round-2026-12-02-1722-w2.md:38`），均指向 **main CI run 46841076414（commit `c68001afa`，2026-12-02 08:25:04Z），job「测试（SQLite 分片 1/3）」**，`scenes-make-drama.test.ts:320–349` 断言失败，diff 原文：`expected ['make-drama / 第六步：发布与变现', …(1)] to deeply equal ['make-drama / 第六步：发布与变现']`。
- 同错复现于 run 46847519519（`bd629df90`，09:05:34Z）；1822 轮复核时分片 1/3 已 success（1822-w2 对照表），即此后未再红。
- 定性：**来源是 CI 上的真实失败（两次），但测试跑的是合成种子库，不是线上真实库**；且 diff 原文只证明并集多出 1 个位置，「4 站齐漏进 watch-drama 第二步」是 1722-w3 的概括，未被 diff 原文逐字证实。W4 机制分析（仅快手可召回、排第 6、差 2 席）与本轮真实库实测（「在线视频」top-12 无分发站）均不支持「4 站齐漏」的字面读法。准确表述仍为 W4/1822 协调员笔记的版本：**1 站处泄漏临界，其余 3 站零命中；「4 站泄漏」未复现**。
- 0322-w3 提到的 4 分发站是 2026-12-01 15:15:12 入库记录，与泄漏无关。

## 8. 证据索引

- 门控定义：`apps/api/src/ai-finder.ts`（1822-round，`f7a74788e`）：watch-drama 第一步 categories `[reg-short-drama-free, reg-short-drama-platform]`、第二步 `[reg-video-platforms, reg-short-drama-platform]`。
- 展开/回落逻辑：`apps/api/src/scene-resolve.ts:21`（每步 4 席）、`:95-138`（门控分支、空则回落标 fallback）、`:216-237`（`resolveSceneDetail`）。
- 检索：`apps/api/src/routes/copilot.ts:172-176`（`statuses: ["active"]`）、`:175-186`（lexicalOnly 过滤）；改写：`packages/core/src/query-intent.ts:63,147-168`（「在线」剔除 → 「视频」）。
- 落地页标注：`apps/web-overlay/src/app/scenes/[id]/page.tsx:145-153`（fallback → 「相关推荐」徽章 + 提示文案）。
- 上轮定位：`evolution-round-2026-12-02-1822-w4.md`（根因、快手第 6 位）；上轮实施：`evolution-round-2026-12-02-1822-w9.md`、`f7a74788e` 提交信息。
- 来源：`evolution-round-2026-12-02-1722-w2.md:38`、`evolution-round-2026-12-02-1722-w3.md:64`、`evolution-round-2026-12-02-1822-w2.md:66-74`。
- 快照：`/tmp/w2-live-20261202.db`（已随运行时重启清空；复现方法见 §1）。
