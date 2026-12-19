# 战略轮次79（2026-12-19 15:28 CST）队首定型：三单 clean 全绿 + 四单失败定性 + AI工具集（ai-bot.cn）复核深研

认领 #844 评论 7863168575。SEO/流量第一优先，只仲裁/定性不合并，#553/#690 不动。

## 实测状态（2026-12-19 15:28–15:35 CST）
- main `1c874408d152f868e67f4c40ac7900333a6d52cc` 未前进；open PR 199、#844 评论 396（认领前）。
- runner：Windows online / 3 Linux offline，queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200/813901B/TTFB 1.71s、health ok（degraded）、hub 200/112698B。流量无数据源，标无。
- 并发避让：fixall 15:17 已解锁 #1026/#1025；维护线 14:28 解锁 #935；6 单解锁（#829/#831/#901/#913/#991/#1027）只定性不改分支。

## 队首定型（behind 均为 0，mergeable=true）
| PR | head | mergeable_state | checks | 判定 |
|---|---|---|---|---|
| #869 | 2b1acda7 | clean | 26 success+1 skipped | 全绿，可优先逐单验收 |
| #935 | bd6d3e38 | clean | 26 success+1 skipped | 全绿，可优先逐单验收 |
| #875 | e4c06f8c | clean | 26 success+1 skipped | 本轮内由 25+1queued 定型全绿，可优先验收 |
| #950 | e03f9099 | blocked | 23 success+2 in_progress+1 skipped | 未定型，无失败 |
| #1027 | 9769bfd7 | blocked | 23 success+1 queued+1 skipped | 未定型，无失败 |
| #1028 | 40126625 | blocked | 18 success+3 in_progress+2 queued+1 skipped | 未定型，无失败 |
| #991/#913/#831 | daf5c314/401a2668/575e9779 | blocked | 无失败、余 queued/in_progress | 未定型 |

验收顺序建议：#869 → #935 → #875（均为 SEO 代码单、全绿 clean）；每合一单其余 behind>0 需串行重解锁，不并行推。

## 四单失败定性（日志证据，2026-12-19 取 job logs）
1. **#901（2a3be617）双真红，不可验收**：
   - 门禁接线：文件行数棘轮违规——`apps/web-overlay/src/components/site-detail-view.tsx` 基线 1775 → 实际 1795（+20，巨型文件只降不升）。
   - ISR 抽查：`next build` 预渲染 `/site/[id]` 判红——`Date.now()` unstable value（解锁时嫁接的 nowMs 在预渲染路径调用），`Export encountered an error on /site/[id]/page`。
   - 修复配方（下一修复轮，本地克隆执行）：dateModified 逻辑抽到 lib 新模块（同时把 site-detail-view 压回 ≤1775 行）；预渲染路径禁用 Date.now()，改用站点 updatedAt 等确定性日期或显式 dynamic/connection 边界；本地 json-ld 单测 + next build 预渲染验证后再推原分支。不降棘轮基线、不加 continue-on-error。
2. **#911（887aa088）E2E 分片 3/4 红，疑 flaky/共享状态污染，未定型**：4 用例失败（quicklinks-sync 跨设备同步、search 一键收藏 AC-F2/F3/F4），日志见建站点 RATE_LIMITED（quota 30 耗尽）与重复标题 strict-mode 冲突；本单只改 workflows 规范域名+守卫测试+生成物，与失败面无代码交集；同基线 #869/#935 Playwright 全绿，排除 main 确定性红。本轮尝试 rerun-failed-jobs 被拒（run 50454078444 仍在跑，403 already running）。处置：run 定型后只重跑失败 job 一次判 flaky；再红则按 E2E 隔离问题单独修，不强合。#911 合后用户改 NAVHUB_SITE_URL/HEALTH_PROBE_URL 为 www 的用户项不变。
3. **#1030（937be525）生成物漂移真红**：gen-file-index --check 首个差异行 24，docs 计数当前 254/246 vs 生成 255/247——本单新增报告未被索引计数（重生成顺序/轮次问题）。配方：在原分支按 docs-index→metrics→file-index 两轮真重生成至 --check exit 0 后推。
4. **#1029（91cce7e6）生成物缺失真红**：仅 1 文件（轮次77 报告）、未带生成物三件套，file-index 判红连带 All Checks 红。配方同 #1030：补三件套真重生成。
5. **#829（45ed3399）本轮新红**：覆盖层检查 gate-generated——core 镜像漂移 `probe-policy.ts`（overlay 与 web 两副本与事实源不一致），修复 `node scripts/sync-core-mirrors.mjs` 后重生成三件套；其余 13 queued 未定型。

## 同行深研：AI工具集（ai-bot.cn）复核（采集 2026-12-19，只学方法）
注：ai-bot.cn 轮次2/36/38 已研，本轮为复核补证；预设 ai-tools.cn 未能核实为官网（搜索返回 kldh.com/nvue.cn 等克隆站），正牌为 ai-bot.cn（关于页自声明唯一官网、蜀ICP备案、域名 2014-12 注册）。
- 功能：工具量级约 1000–1600（自报 1000+ 与正文「数百个」自相矛盾；第三方 sitemap 5068 URL 含资讯教程不可当工具数）；15 一级分类+资讯/教程内容线；分类页无结构化筛选（无价格/免费/直连/中文/商用 facet）；详情页长文叙述、无结构化字段表、无核验日期/来源/过期标记，抽样 ChatGPT 页定价数字明显失真且无出处；付费收录 99 元文章/399 元网址永久展示、48h 交付，付费出站链 nofollow sponsored，但首页「热门工具」与横幅无广告标识、排序依据不公开；更新为新增导向、永久收录无复核到期。
- 流量/SEO：HypeStat 月访约 1.545M（C 级单源估算、非官方，渠道结构无公开数据标缺失；Tranco #152132、DR72 交叉指向中文目录头部百万级量级）；词簇=品类页「N+ AI写作工具大全（2026最新整理）」+工具名问答长尾，免费/直连词结构性空白（无专题页无筛选）；中文快照 3 组 P0 词（国内直连平替免费额度/ChatGPT平替国内可用/免费AI视频国内直连商用）58q8 均零占位，占位者为清单+字段表型内容页——方向验证、执行前提仍是部署上线。
- 反方：通用名品牌被整站克隆稀释（须发唯一官网声明）；永久付费收录衰减+定价失真；付费混排不可辨；1600 工具无筛选翻页与有效发现背离；低价一次性收录变现天花板。
- 价值门：可学=①词簇页标题模板化「N 款国内直连 AI 视频工具（核验至 2026-12）」（数量须为已核验数+核验日期，触发=部署后 P0 词簇页批量生成，不一致即下线）；②详情页内嵌结构化平替对比表（直连/免费额度/商用+核验日期，无日期不展示）。先实验=免费收录申请表只作核验候选池（永不承诺展示）、「最近核验」滚动位替代「最新收录」。延后=教程长尾（收录回路打通后只做场景绑定指南）。明确不做（不重开）=付费永久收录、未标识热门位、大而全扩张、每日资讯流、聚合搜索框。

## 八态
研究/方案/独立复核完成（失败定性含 job 日志证据、同行深研子线独立完成）；批准实施待用户逐单验收；开发/测试未运行（只读定性+docs 报告，未改他人分支）；PR 本报告 docs-only 等验收；用户验收未完成。不合并、不关单、不强合红单。
用户项：按 #869→#935→#875 逐单验收；#911 定型后重跑判 flaky、合后改 NAVHUB_SITE_URL/HEALTH_PROBE_URL 为 www；3 Linux runner 恢复；P0-CD-0 取证+台账 CSV+基线裁决后重部署；站长验证/sitemap/IndexNow/GA；密钥对齐 #752。
下一轮：复核 #950/#1027/#1028/#991/#913/#831 定型与 #911 重跑结果；#901/#829/#1030/#1029 按配方修复（本地克隆执行）；main 前进则串行重解锁被打脏队首。
