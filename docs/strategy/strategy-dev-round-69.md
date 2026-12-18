# 战略轮次69（2026-12-19 05:28 CST）SEO 重复单仲裁：#864vs#871、#846vs#857 + 同行 toolify.ai 深研

## 实测状态（05:28–05:35 CST，三线并行：状态/仲裁审计/同行深研）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 196、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9。
- runner 仅 Windows online、3 台 Linux offline；queued run 67、in_progress 0。queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www（urllib 跟随至 www 200/541165B），www 首页 200，/api/health ok，/api/hub/sites 200，robots 双 sitemap 均 www 口径、/search Disallow。流量无数据源，标无。
- 仓库变量实测：`NAVHUB_SITE_URL=https://58q8.com`、`HEALTH_PROBE_URL=https://58q8.com/api/health`，仍为 apex 口径未改 www（用户解锁项，见下）。
- 认领评论 7853909781（#844）。避让 fixall 05:17 #875、#901/#848 仲裁、储备序 #925→#924→#883→#901；#553/#690 不动。

## 价值门结论（过门：仲裁研究，不新开功能 PR）
open PR 196 + Linux runner 全 offline 下，瓶颈是队列与用户逐单验收，不是缺新切片。本轮把两组未仲裁重复对定性、给出保留/处置/验收顺序，减少用户验收时的重复判断成本；只交深研仲裁决策 + docs 报告 PR，不凑功能交付、不关单、不合并。

## 仲裁一：#864 vs #871 —— 真重复，#871 是超集整合单（事实，API 实测 05:30 CST）
| PR | head | mergeable_state | 文件 | check-runs |
|---|---|---|---|---|
| #864 tool-facts 27→30、direct 7→10 | `92fc7d4f8670` | blocked（可合并） | 8 | 10：7 success、1 skipped、2 queued，无 failure |
| #871 整合国内三项+TTL+cn-direct 快照 30 条 10 direct | `6bc08a6aa267` | dirty（真冲突） | 18 | 27：22 success、4 failure（CI 整体、覆盖率门禁、SQLite 1/3、2/3）、1 skipped |

- #871 正文自述吸收 #864 国内三项 + #861 日期/TTL 逻辑（不叠加全球三项）+ #854 `/cn-direct` 页；#864 的 8 文件全在 #871 的 18 文件内，round-38 报告/竞品台账/关键词台账逐字相同，tool-facts 两单同为 30 条/10 direct/末三项相同，#871 另有 `isValidToolFactDate` 与 cn-direct 页面/快照/测试。#864 无独有内容未被吸收。
- 处置：留 #871 为唯一验收对象——先同步 main 解 dirty、重生成快照与生成物、CI 转绿或确认红为共享基线后验收；#871 合入后关 #864（superseded）。备选小步（先合无冲突的 #864）多一次 rebase 与重复验收，不推荐。
- 注：SQLite/覆盖率红多单重复出现，疑似共享基线红，本轮未做基线对照，不归因单 PR。

## 仲裁二：#846 vs #857 —— 文件零重叠，决策口径冲突（事实，API 实测）
| PR | head | mergeable_state | 文件 | check-runs |
|---|---|---|---|---|
| #846 SEO 解锁清单+五项拍板（裸域口径） | `8551684518f2` | blocked | 1 | 25：22 success、2 failure（CI 整体、门禁接线）、1 skipped |
| #857 canonical 仲裁 www 为准 | `05c63172ef84` | blocked | 3 | 25：19 success、4 failure（SQLite 2/3、3/3、Playwright 1/4、门禁接线）、1 skipped、1 queued |

- #846 拍板裸域为规范域名；#857 以线上 robots/sitemap/canonical 全 www 实测推翻、定 www 为准，与 apex 已 301 跳 www 的现网一致（本轮复测仍成立）。
- 处置：两单都留。先验收合并 #857 定口径；再把 #846 清单中裸域相关步骤（301 方向、NAVHUB_SITE_URL、站长提交与复测 URL）按 www 修订后合并——#846 的解锁清单主体与 docker compose 未透传 5 个验证变量的缺口是独有价值，未修订前合入会把错误口径写进仓库。两单共有门禁接线红，合并前确认生成物索引过期或基线问题。

## 同行深研：toolify.ai（采集 2026-12-19 05:32 CST，只学方法不抄内容）
避重：ai-bot.cn 轮次68、aigongjuwang.cn 轮次67 已研，本轮改选 toolify.ai。
- 承接结构（站方口径）：31,733 工具/459 分类吃细分长尾；详情页 `/tool/<slug>` 一页内嵌 Alternatives+Pricing+FAQ+流量分析，程序化承接「X alternatives/pricing/is free」；榜单页（Most Used 按 SimilarWeb 流量排序）吃 best 词；`/free` 独立免费页但 title 与首页重复、只有 Free 标签无额度数值；10 语言自动翻译，中文版无国内直连标注——正是 58q8 差异化空位。
- 内链/robots：首页→分类→详情→Alternatives 横向互链；robots Crawl-delay: 5、详情页自 canonical（第三方 2026-12-14 复核）；有 llms.txt（与我方已下线口径相反，不重开）；sitemap 存在但本轮未一手核量级，标未核。
- 流量分开标：站方自报 5.1M+ 月访问（提交页营销口径，未审计）vs 第三方估算 Semrush 2026-11 约 1.15M（等级 B-，2026-12-19 采集）、HypeStat 约 0.909M（等级 C）——差 4–5 倍，只能称「第三方估算月访问约百万级」；中国占比估算仅约 8%，是全球英文长尾打法，不可直接对标。无官方流量数据。
- 可借鉴 3 条（均做核验版，对应 P0 词簇）：①详情页一页承接平替/免费额度/国内能用四类意图，换成已核验平替+额度数值+商用条件+核验日期；②榜单聚合页承接 best/国内直连词，排序口径透明、不用流量估算；③免费额度独立聚合页，修正其重复 title 与粗标签，只收 tool-facts 已核验额度。
- 不学：$99 付费收录卖 dofollow、link insert/guest post 链接买卖、AI 批量薄页+多语言复制、付费位混排、自报流量注水——与已判不做（付费卖排名等）冲突。
- 来源：一手 toolify.ai 首页、/free、/tool/activepieces；第三方 saascity.io/directories/toolify（2026-12-14）、semrush.com/website/toolify.ai/overview/、hypestat.com/compare/vizcom.ai/toolify.ai。

## 八态
研究/方案/独立复核（仲裁审计）完成；批准实施=待用户逐单验收拍板（#871 修复、#857→#846 顺序、关 #864 均等用户）；开发/测试=本轮未运行（无代码改动，如实标未运行）；PR=本报告 docs-only PR 待创建后回链 #844；用户验收=未完成。本轮不关单、不合并。

## 用户项（不变，附本轮实测更新）
1. open PR 196 逐单验收；本轮仲裁建议顺序：#871（修复后）→关 #864；#857→修订 #846。
2. 3 台 Linux runner 恢复（queued 67 的主瓶颈）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；仓库变量 NAVHUB_SITE_URL 与 HEALTH_PROBE_URL 改 www 口径（本轮实测仍 apex）；站长验证+sitemap 提交、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：先读 #844 最新认领防重复；复核 runner 与 #871/#883 checks 定型情况，未定型则继续重复单仲裁或储备解锁（动手前先认领），不新开功能 PR。
