# 战略轮次78（2026-12-19 14:28 CST）队首三单解锁后定型 + 下一梯队仲裁 + 效率集深研

认领 #844 评论 7862387408。分支 docs/strategy-round78-acceptance-20261219-1428，基线 main `1c874408d152f868e67f4c40ac7900333a6d52cc`。

## 实测（14:28–14:42 CST）
- main `1c874408`（#1002 健康分层展示守卫合入，相对轮次77基线 c67f83e6 +1 提交）；open PR 198、issue 4；runner Windows online、3 台 Linux offline。
- 线上旧部署 `b3c421dc`：apex 301→www、www 200/813913B/TTFB 2.27s、/api/health 200、/api/hub/sites 200/112698B。流量无数据源，标无。
- 避让：fixall 14:17 已解锁队首三单（认领 7862257289、回链 7862322737），本轮不重复解锁；#553/#690 不动。

## 价值门（过门：定型仲裁，不新开功能 PR）
瓶颈仍是用户逐单验收 + 生成物三件套摩擦（每合一单其余打脏）。本轮价值在确认队首三单解锁后真实定型、给下一梯队排验收/解锁序，防按过期清单验收。

## 队首三单（fixall 14:17 解锁后 API 复核）
| PR | head | mergeable | behind | checks 现状 |
|---|---|---|---|---|
| #869 六类详情降级壳 noindex | 2b1acda7 | true | 0 | 5 success、2 in_progress；CI pending、Playwright in_progress |
| #875 /sites 降级 noindex | e4c06f8c | true | 0 | 5 success、2 in_progress；CI pending、Playwright in_progress |
| #911 workflow 规范域名 www | 887aa088 | true | 0 | 5 success；CI pending（workflows=high，等用户验收） |

- 三单已 clean，CI pending 主因 3 台 Linux runner offline，pending/queued 不算通过；#911 旧 head Playwright 分片 failure 待新 head 复跑判定。
- fixall 留痕的生成顺序（docs-index→metrics→file-index 两轮迭代）为后续解锁标准配方，本轮报告生成沿用。

## 下一梯队（对 main 1c874408，API 逐单实测，全部 dirty、非 draft）
| PR | head | behind | 旧 head checks | 语义文件 |
|---|---|---|---|---|
| #935 /collections ItemList | 677d5300 | 11 | 26 success/1 skipped | collections/page.tsx、json-ld.ts、守卫测试 + 生成物两件 |
| #950 作者页 ItemList | d566c799 | 11 | 26/1 | marketplace/author/[key]/page.tsx、author-itemlist.ts、守卫测试 + 生成物两件 |
| #1028 轮次73 docs | 981c1cd2 | 8 | 24/1 | docs 报告 + 生成物 |
| #1026 fixall 定型 docs | c3aa3957 | 8 | 24/1 | docs 报告 + 生成物 |
| #1025 轮次71 docs | 9b9cb288 | 8 | 24/1 | docs 报告 + 生成物 |
| #1027 轮次72 docs | e575cbb8 | 8 | 6 success/12 skipped/2 failure（file-index 漂移） | 报告 + CODEBASE_FILE_INDEX 一件 |

- 建议验收/解锁序不变：#875→#869→#911（合后用户改 NAVHUB_SITE_URL/HEALTH_PROBE_URL 为 www）→#935→#950（与 #869 共用 author 页，串行语义合并）→#1028/#1026/#1025→#1027（先修 2 红）。每合一单，其余须串行再解锁一批。
- 本轮不解锁下一梯队：队首三单 CI 未定型，先解锁只会再被下一合入打脏，属无效 churn。

## 同行深研：效率集 xiaolvji.com（采集 2026-12-19，只学方法不抄内容）
- 定位纠偏：不是 AI 工具目录，而是浏览器主页/导航 + 聚合搜索 + Chrome 插件（首页标题“效率集-主页,导航,聚合搜索”）。首页 JS 渲染无可索引正文，`site:xiaolvji.com` 本次搜索无结果——SEO 基本放弃。
- 结构（官网+官方插件页实测）：自报上百款搜索引擎 + 30 余款国内外 AI 大模型，插件 2K users（2026-06-23 更新）；分类按资源/任务类型分搜索组（网页/翻译/购物比价/特惠/电影视频/音乐/网盘/电子书/学术），支持自选引擎、自由排序、自定义引擎；无工具详情/分类落地页，无结构化核验字段（免费额度/国内直连/商用/水印/核验日期全无）；交互为划词、超级拖拽、右键、组搜索、多 AI 同题调用。
- 变现：插件明示当前免费；未发现提交收录/广告/付费位公示，价格不臆测；首页 JS 内广告文本抓取无法确认，标未知。
- 流量：官方缺失。Semrush 第三方估算（C 级、2025-12 数据、2026-01-14 更新、滞后约 12 个月）：月访问约 168.05K、直接访问 95.11%、中国占 88.35%、平均会话 31:51；桌面 100% 与超长会话提示主页型流量、口径粗糙，只作量级参考，不比大小。
- 它赢在：占住主页/右键入口的留存（直接访问 95%）、一次输入多引擎并行把“对比”做成动作、用户自组工作台的迁移成本。
- 我方能赢在：它在 P0 词簇全空白（无国内直连/免费额度/商用/水印/核验日期，无平替/对比/场景落地页，无可索引详情页）；它解决“去哪搜”，我方解决“选哪个、能不能用、免费额度够不够”，它放弃的长尾矩阵是我方主战场。
- 可借鉴 3 条：①场景包内“同题多工具并排对比”入口，把对比从静态表升级为动作（不做搜索劫持）；②个人工具栈工作台（自组常用工具/排序/自定义入口）换直接访问与回访；③划词式轻入口思路（选中工具名查平替/免费额度）待扩展准入后评估，先研究不抢跑。
- 不学：JS 空壳首页零详情页的 SEO 放弃打法、网盘/电影资源聚合的合规风险、夸大话术、上百引擎大而全维护负担、无核验字段信任不可沉淀、插件宽权限审核与信任成本。
- 来源：https://xiaolvji.com ；https://chromewebstore.google.com/detail/search-anything-search-an/ppgdcfaelehmgmpdmolabfegebcnikpn ；https://tr.semrush.com/website/xiaolvji.com/overview/

## 八态
研究/方案/独立复核（队首定型+下一梯队仲裁）完成；批准实施=待用户逐单验收；开发/测试=本轮未运行（无代码改动）；PR=本报告 docs-only PR；用户验收=未完成。不关单、不合并。

## 用户项
1. 逐单验收序见上；#911 合并后改 NAVHUB_SITE_URL=`https://www.58q8.com`、HEALTH_PROBE_URL 改 www。
2. 3 台 Linux runner 恢复（队首三单 CI pending 的主因）。
3. P0-CD-0 取证回传+生产台账 CSV+基线裁决后重部署（线上仍 b3c421dc）；deploy 密钥；站长验证+sitemap、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：读 #844 最新认领防重复；复核队首三单 CI 是否定型/已验收，定型后串行解锁 #935，未定型继续仲裁不 churn。
