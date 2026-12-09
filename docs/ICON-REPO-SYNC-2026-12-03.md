# 图标仓库同步报告（2026-12-03）

## 背景

图标深挖线终报发现：William 电脑实况树 overlay 有 5,760 个 brand-icons 文件，仓库 main 仅 403 个；历次扩站/图标线把图标落在电脑上但未全部进仓，从仓库部署会缺图标。本线把「电脑实况文件集 − main 文件集 − 在途 PR 已含文件集」中被站点引用的文件同步进仓。

## 盘点口径与结果

盘点时点 2026-12-03 05:2x CST。电脑侧：实况树 apps/web-overlay/public/brand-icons 全量清单（名+大小+sha256）+ 库内 sites.icon_key 引用（7,032 站）。仓库侧：main（ca028e8e）与在途分支 feat/site-expand3-1202（堆叠 #294/#296）、feat/icon-deepdive-1202、fix/wasm-pack-url-1202（堆叠 #288/#289）逐分支 git ls-tree，内容比对用 git cat-file --batch 全量 blob sha256。

| 类别 | 数量 |
|---|---|
| 电脑 overlay 文件 | 5,760 |
| main 已有（内容一致） | 403 |
| 在途 PR 已有 | 5,101 |
| **本线同步（被引用、仓库全无）** | **207** |
| 孤儿（无站引用，不进仓） | 49 |
| 在途 PR 有但电脑版内容不同 | 19 |
| 被引用但电脑 overlay 缺（web 树有、且在途 PR 已含） | 295 |

## 同步集（207）

全部为库内站点 icon_key 引用的本地图标，仓库 main 与全部在途分支均无此文件。落仓后逐个 sha256 与电脑侧清单核对：207/207 一致（提交时 7 个 SVG 经仓库 .gitattributes 做 CRLF→LF 规范化，逐个验证仅行尾差异、内容等价：agent-polis-com.svg、auto-sina-com-cn.svg、edu-sina-com-cn.svg、geeksforgeeks-org.svg、jiaodianai-com.svg、pptgo-cn.svg、yuanjisong-com.svg）。代表：13e3ef59.png（朝夕光年）、360kuai-com.png（360 快资讯）、5i5j-com.png（我爱我家）、682ae72f.png（Jimdo）、998-com.png（格林豪泰）、agent-polis-com.svg（AgentPolis）、aidemos-meta-com.png（Segment Anything（SAM））、airbrush-com.svg（AirBrush）、ajmide-com.png（阿基米德FM）、ansible-com.svg（Ansible）、any-do.svg（Any.do）、app-4399-cn.png（4399游戏盒） 等。完整清单见证据 sync-set.json。

## 孤儿文件（49，不进仓）

电脑 overlay 中无任何站点引用的文件，多为哈希命名残留：

- 0526e01a.png
- 069543e6.png
- 149385ed.png
- 16811bcb.png
- 175d25a9.png
- 1a4931a1.png
- 2048e9f5.png
- 26e3b0f2.png
- 281294b9.png
- 2a6342e5.png
- 30cbaef2.svg
- 333c3efc.svg
- 35de9467.png
- 362d6f98.png
- 46dff571.png
- 499fca86.png
- 4d8c5304.svg
- 553e394e.png
- 573d1562.png
- 5b1d66ab.png
- 64af9fff.png
- 69704ca9.png
- 705948c3.png
- 71b793e5.png
- 82e8610e.png
- 84171371.png
- 8b1a40c2.png
- 8ba4ff24.png
- 8e5c7c8a.png
- a0f484f9.png
- a95910b0.png
- acac2e52.png
- ad8aff69.svg
- afbb4bc9.png
- allurereport-org.png
- b2ad419b.png
- bb58c734.svg
- bb99eac3.svg
- c20ba4ef.png
- c2cc7b2a.png
- d8c0b036.png
- de0b5bb0.svg
- dfad8323.svg
- e41435a7.svg
- eaebd8b3.svg
- eee206d8.png
- gemhues-com.svg
- linkedin-com.svg
- yew-rs.png

未删除电脑侧文件（只登记）；后续清理可另行处置。

## 与在途 PR 的去重说明

- 同步集已扣除 main（403）与在途分支并集（expand3 栈 3,618、图标深挖 1,569、popularity 栈 1,534），本线文件与任一在途 PR 零重叠，合入无文件冲突。
- 19 个文件在途 PR 已有但电脑版字节不同（colormind-io.svg、heidrick-com.svg、howstuffworks-com.svg、instapaper-com.svg、ldoceonline-com.svg、learningenglish-voanews-com.svg、livecodebench-github-io.svg、mybib-com.svg、news-sina-com-cn.svg、officeplus-cn.svg、overcast-fm.svg、sina-com-cn.svg、sourcery-ai.svg、ss64-com.svg、tousu-sina-com-cn.svg、tradingeconomics-com.svg、voachinese-com.svg、vogue-com-cn.svg、zdic-net.svg）：按「避免与在途 PR 重复冲突」口径未纳入本线；待相关 PR 合入后，建议再跑一轮对齐同步把电脑版字节带入。
- 295 个被引用文件电脑 overlay 缺失但 web 树有（mirror 残留），且全部已在在途 PR 文件集中，仓库侧无缺口；电脑 overlay 与 web 树不一致属实况树自身状态，未在本线处理。

## 门禁

- 前端 tsc（`node scripts/check-frontend-typecheck.mjs`，先 `pnpm mirror:web`）：错误 0 个。
- `pnpm typecheck`：通过 5 个包。
- 图标族定向 vitest（仓库根跑，`--configLoader native`）：nav-icons、site-favicon-dark-tile、site-favicon-gradient、p0b-topbar-icons-capsule、assets-icon-fallback、batch-and-favicon 共 6 文件 72 测试全绿。
- 本线为纯新增文件（207 图标 + 本报告），无代码改动；worktree 提交未跑仓库钩子（沙箱 hooksPath 限制），以上门禁为手工执行结果。
