# 战略轮次70（2026-12-19 06:28 CST）SEO 重复单仲裁：#863 vs #884（/similar）+ 同行优设 UISDC 深研

## 实测状态（06:28–06:33 CST，三线并行：状态/仲裁审计/同行深研）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 197、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9。
- runner 仅 Windows online、3 台 Linux offline；queued 58、in_progress 3。queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 跟随至 www 200，www 首页 200，/api/health ok，/api/hub/sites 200，robots 双 sitemap 均 www 口径、/search Disallow。流量无数据源，标无。
- 仓库变量实测：`NAVHUB_SITE_URL=https://58q8.com`、`HEALTH_PROBE_URL=https://58q8.com/api/health`，仍 apex 未改 www（用户解锁项）。
- 认领评论 7855204800（#844）。避让 fixall 06:17 #848vs#901、轮次69 #864vs#871/#846vs#857、#834/#869/#875 解锁诊断；#553/#690 不动。

## 价值门结论（过门：仲裁研究，不新开功能 PR）
open PR 197 + Linux runner 全 offline，瓶颈是队列与用户逐单验收，不是缺新切片。本轮定性一组未仲裁重复对并给出验收顺序，减少重复判断；只交仲裁决策 + docs 报告 PR，不关单、不合并、不凑功能交付。

## 仲裁：#863 vs #884 —— /similar 核心真重复、#884 超集；#863 有独有残余，不能直接关（API 实测 06:32 CST）
| PR | head / base | mergeable_state | 文件 | check-runs |
|---|---|---|---|---|
| #863 /similar 收录口径 + /vm canonical + 分类分页降级 noindex | `fd618e137caf` / `9a295695d7c3` 旧基线 | blocked | 7（+61/−13） | 27：12 success、14 failure、1 skipped |
| #884 /similar canonical 归一 + ?q= noindex + SSR 内链 | `64fa3912d067` / `df7c95e463b2` 当前 main | blocked | 6（+156/−17） | 27：22 success、3 failure（SQLite 1/3、覆盖率门禁、前端门禁）、1 queued、1 skipped |

- 同文件同 hunk：两单都改 `similar/page.tsx` 的 generateMetadata，语义一致——canonical 恒 `/similar`、og:url 去 `?q=` 自指、带 q 时 noindex,follow；唯一差异 #863 无 q 时显式 `index:true`、#884 省略（默认可索引），无口径冲突。
- #884 独有更完整：补 `await pageShareMetadata`（漏 await 致 og/twitter 整组丢失）、SSR H1+说明+5 条任务锚文本内链、守卫测试 `seo-similar-hub.test.ts`、策略文档；基线当前 main，3 红疑共享基线（未做基线对照，不归因）。
- #863 独有、#884 未覆盖：①`/vm/[mode]` canonical 恒 `/`（#896 只做非法 mode 真 404，不替代）；②分类深分页 p≥2 降级态 noindex,follow（#905 只补第 1 页）；③`/similar` 进 sitemap STATIC_PATHS 已被 #903（head `282058756b93`，base 当前 main，blocked，23 success/2 failure/1 queued）同内容覆盖。
- 处置顺序：先验收 #884（/similar 唯一载体，合并前确认 3 红为共享基线或修复）→ 再 #903（sitemap 配套）→ #863 不关单、瘦身后验收：rebase 新 main，剔除 similar/sitemap 两处已被吸收 hunk，只留 /vm canonical + 分类深分页 noindex；14 红多为旧基线产物，rebase 后以新 checks 为准。反序先合 #863 会让 #884 同 hunk 冲突并重做 await/SSR，成本更高，不推荐。
- 下一组候选：sitemap 簇 #881/#910/#971 同文件不同语义可深核；降级壳 noindex 系列 #869/#873/#876/#879/#882/#905 疑互补，仲裁价值较低。

## 同行深研：优设 UISDC（采集 2026-12-19，只学方法不抄内容）
避重：aigongjuwang.cn 轮次67、ai-bot.cn 68、toolify.ai 69 已研，台账无优设记录。
- 结构：设计师内容社区 + AI 工具导航 + 素材 + 课程；工具按生图/视频/音频/智能体等用途分类，简要说明后跳官网；独立导航子站 hao.uisdc.com 未一手核实，标待核。有分类承接、无选型事实层：无结构化国内直连/免费额度/商用授权/核验日期字段，第三方指出缺乏横向对比评分——平替/对比/直连/额度商用四 P0 簇无主页面承接，正是我方空位。
- 内容承接：英文 slug、标题带品牌后缀、正文锚文本指工具名/分类页；「工具实测 + 工作流拆解 + 可复制提示词」靠教程长尾吃搜索。
- 技术（第三方转述）：canonical 自指 www；robots 声明 wp-sitemap.xml、Disallow wp-admin/站内搜索/用户页、对 Baiduspider Crawl-delay 5；无 llms.txt、首页无 JSON-LD。搜索页封禁可参考，限速与无结构化数据不学。
- 流量：官方数据缺失。第三方口径互相打架（Similarweb 旧快照约 #125,618、约 181 天前，C 级过期；两家日访估算 3.2 万 vs 9.9 万，D 级），只能定性「中型垂直站」，不写官方、不宣称超越、不做量级对比。
- 可借鉴 3 条：①场景词学教程承接——场景包每步挂核验卡与平替入口，用任务长尾承接创作工具词；②免费额度商用词学其人群心智、反做深度——逐条额度数值+授权边界+官方来源+核验日期/TTL（其「免费商用」授权口径第三方互相矛盾，正证无日期标注不可信）；③国内直连/平替词——分类页显性标注 cnAvailability/免费档/平替直答/核验日期，锚文本用意图词而非仅工具名。
- 不学：新建课程/付费墙、资讯热榜信息流（均已判不做）、无核验字段目录扩量、Baiduspider 限速、无结构化数据、付费与免费混排授权不清。
- 来源：一手 uisdc.com/codex-anatomy-skill；第三方 qianzhifang.com/tools/you-she-1、ceonav.com、github.com/xx025/carrot、crawlcensus.com/site/uisdc.com、similarweb.com、webchart.org、hupso.com（估算非官方）。

## 八态
研究/方案/独立复核（仲裁审计）完成；批准实施=待用户逐单验收（#884→#903→#863 瘦身顺序等用户拍板）；开发/测试=本轮未运行（无代码改动，如实标未运行）；PR=本报告 docs-only PR；用户验收=未完成。本轮不关单、不合并。

## 用户项
1. open PR 197 逐单验收；本轮建议顺序 #884→#903→#863（瘦身后）。
2. 3 台 Linux runner 恢复（queued 58 主瓶颈）；本地 checkout/运行 #834/#869/#875 分支内容的明确同意（多轮被系统执行检查拦下，解锁配方已就绪）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；NAVHUB_SITE_URL/HEALTH_PROBE_URL 改 www；站长验证+sitemap 提交、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：读 #844 最新认领防重复；复核 runner 与 #884/#903 checks 定型，未定型继续 sitemap 簇 #881/#910/#971 仲裁或储备解锁，不新开功能 PR。
