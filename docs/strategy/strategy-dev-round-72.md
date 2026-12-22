# 战略轮次72（2026-12-19 08:28 CST）SEO IndexNow 簇仲裁：#897/#907/#912/#913 + 同行爱站网深研

## 实测状态（08:28–08:34 CST，三线并行：状态/仲裁审计/同行深研）
- main `d7fb5335e6c3e0840142db4a1e4b337fab583b6a`（#885 合入后前进）；open PR 199、issue 4（#844/#752/#720/#202）。
- 4 台 runner 全 offline（Windows 亦掉线）；CI queued/pending 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813913B/TTFB 1.86s，/api/health degraded ok，/api/hub/sites 200/112698B/14.4s，robots 双 sitemap 均 www 口径、/search Disallow。流量无数据源，标无。
- 仓库变量实测：`NAVHUB_SITE_URL=https://58q8.com`、`HEALTH_PROBE_URL=https://58q8.com/api/health`，仍 apex 未改 www（用户解锁项）。
- 认领评论 7857403746（#844）。避让 fixall 08:17 #869/#879 仲裁（#1026）、轮次71 sitemap 簇仲裁、#901/#848 配方；#553/#690 不动。

## 价值门结论（过门：仲裁研究，不新开功能 PR）
open PR 199 + runner 全 offline，瓶颈是队列与用户逐单验收，不是缺新切片。IndexNow 是收录回路第一优先，四单并行改同一口径不同环节，定性重复/互补关系与验收顺序可防误关与口径分叉；只交仲裁决策 + docs 报告 PR，不关单、不合并、不凑功能交付。

## 仲裁：#897 / #907 / #912 / #913（API 实测 08:33 CST）
| PR | 环节 | head / base | mergeable_state | 文件 | check-runs |
|---|---|---|---|---|---|
| #897 提交脚本硬化 | workflow 全站提交 | `eeccd22c` / `df7c95e4` | dirty | 7（+237/−30） | 25：24 success、1 skipped、0 failure |
| #907 脚本 keyLocation 统一 | `pnpm seo:indexnow` | `c7688c32` / `2c8cfaf5` | dirty | 4（+116/−20） | 25：24 success、1 skipped、0 failure |
| #912 运行时 keyLocation 统一 | `submitUrlsToIndexNow` | `7c2cdf83` / `df7c95e4` | dirty | 5（+42/−7） | 27：26 success、1 skipped、0 failure |
| #913 key 路由别名回退 | `/indexnow-key.txt` 路由 | `41618806` / `df7c95e4` | dirty | 5（+61/−11） | 27：23 success、3 failure、1 skipped |

- 判定：互补，非真重复、非真冲突。四单生产文件两两零重叠，无同文件同 hunk、无口径互相覆盖；重叠仅 docs 生成物（CODEBASE_FILE_INDEX+metrics 四单全碰，docs-index 三单碰）。main 实测四单均未被吸收（两处默认仍 `/{key}.txt`、路由仍只读 `NAVHUB_INDEXNOW_KEY`、新纯函数与新测试不存在）。
- 每单独有：#897 抽纯函数（XML 实体单趟解码、同 host 过滤+丢弃计数、10000 分批、dry-run 免 key、30s 超时、无可提交 URL 非零退出）；#907 脚本 keyLocation 改运行时路由 + 反例守卫（key 只在 `/{key}.txt` 时 exit 1 不提交）；#912 运行时默认 keyLocation 改运行时路由、显式传参优先；#913 路由 `NAVHUB_INDEXNOW_KEY` 优先、`INDEXNOW_KEY` 回退、逐个校验、双缺/双非法仍 404。
- keyLocation 最终口径统一 `/indexnow-key.txt`：位于 host 根满足 IndexNow 官方要求；读 env 轮换不重构建、key 不进 URL 路径与 CI 日志；构建期 `/{key}.txt` 只配运行时 env 时不存在（#907 反例实证）。代价是依赖路由部署与 env 配对，#913 别名回退正是补这一环；保留 #912 显式覆盖口。
- 残留缺口（四单全合后）：`indexnow-submit.mjs`（#897）仍只认 `NAVHUB_INDEXNOW_KEY`，只配别名时 workflow 路径显式报错（非静默）；边缘不一致（分析）：NAVHUB 格式非法时 #913 回退合法别名，推送端 `||` 先取非法值校验失败，两端仍可能不一致。建议后续小单统一 env 读取，不在本轮新开。
- #913 三 failure：CI 整体、SQLite 分片 2/3、覆盖率门禁。SQLite 红为本单自带：新测试写 process.env 只用 afterEach、无 afterAll 清理钩子（mock-hygiene 守卫）；覆盖率红因未证实，不下结论。
- 验收顺序：①#897 先合（CI 绿、独立硬化主路径）→ ②#907、#912 任意序（CI 绿）→ ③#913 修 afterAll + 查清覆盖率红、CI 转绿后合。若生产实际只配 `INDEXNOW_KEY` 别名（未证实，需用户确认），#913 提前到 #907/#912 之前，否则 keyLocation 路由 404。无单需嫁接、无单可关，关任一单都留口径分叉。
- 多合风险只在生成物：四单对当前 main 均 dirty，生成物计数各单独立计算；每合一单其余须 rebase 新 main 并重生成三件套、重跑一致性校验，禁止手合并数字。#897/#913 索引生成时间行畸形（--check 忽略），重生成时消除。#912/#913 只改 apps/web-overlay，验收核 vendor 同步。

## 同行深研：爱站网 aizhan.com（采集 2026-12-19，只学方法不抄内容）
- 结构：2009 年上线，六引擎（百度/搜狗/360/神马/头条/必应）权重/收录/反链/排名/历史 + 域名/IP、站群监控，近年加 GEO 检测；子域矩阵分工（分引擎权重、ci 挖掘、pl 批量查、lishi 历史、ciku 行业词库、apistore、tongji、geo）。免费/付费边界（二手汇总 2026-11 口径）：单次查询免费，批量/导出/历史/监控/API 收钱（VIP ¥365/年起，API 单独计费）。
- 流量：官方数据缺失。第三方估算仅量级：Amrut AI 估 2026-09 全球排名 #23,396、Google 搜索约 1012 次/月（只测 Google，严重低估百度与品牌直达，不可当总量）；历史报道 Alexa 约 400、会员 80 万（无日期）。不写官方、不宣称超越。
- 推测方法：查询型工具词长尾（每工具一落地页 + `/cha/<域名>/` 程序化长尾）+ 品牌直达复访（监控/历史沉淀）+ 工具↔词库↔API 内链闭环 + 权重/收录涨跌榜新鲜度。
- 与我方差：爱站赢在 17 年品牌与查询数据库存量，短期不可复制；我方无站长工具矩阵、无收录回路（部署未解锁），能赢的是 tool-facts 核验可信度，正是其权重估算软肋。
- 可借鉴 3 条：①查询型承接页一簇一主页面——P0 五簇（国内直连/平替/免费额度商用/对比/场景）做可筛选查询页而非纯文章，目录结构实现不开子域矩阵；②免费单查→深度留存——详情/对比免费全开获客，核验时间/变更历史/额度变动提醒作收藏订阅留存层，页面明示最后核验日期；③程序化长尾严控质量——只生成有 tool-facts 支撑的详情/对比页，详情↔对比↔场景↔平替互链，无核验不生成，防薄内容。
- 不学：刷量/快排/刷点击、权重买卖与老域名权重交易、采集抄袭堆页、站群互链、估算包装成官方。反方证据：百度从未公布权重，0–9 级为第三方按自有词库反推、同站多工具数值不一致；第三方搜索量同词可差数倍，只能看相对排序。
- 来源：aizhan.com 官网实测、16idc.com、datacircle.dev、amrut.ai、ucjz.com、up2china.com（第三方，非官方）。

## 八态
研究/方案/独立复核（仲裁审计）完成；批准实施=待用户逐单验收（#897→#907/#912→#913 修复后合顺序等用户拍板）；开发/测试=本轮未运行（无代码改动，如实标未运行）；PR=本报告 docs-only PR；用户验收=未完成。本轮不关单、不合并。

## 用户项
1. open PR 199 逐单验收；本轮建议顺序 #897→#907/#912→#913（修红后）；确认生产 IndexNow env 配的是 NAVHUB_INDEXNOW_KEY 还是 INDEXNOW_KEY 别名（决定 #913 是否提前）。
2. 4 台 runner 恢复（CI 全 queued 主瓶颈）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；NAVHUB_SITE_URL/HEALTH_PROBE_URL 改 www；站长验证+sitemap 提交、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：读 #844 最新认领防重复；复核 runner 与 #897/#881/#991 定型，未定型继续下一组未仲裁簇（og:url 分享卡簇或 ItemList 簇）或储备解锁，不新开功能 PR。
