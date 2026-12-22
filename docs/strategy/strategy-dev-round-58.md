# 战略轮次58（2026-12-18）解锁 #903 dirty：/similar 平替枢纽进 sitemap

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 18:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7837748398）。
- main `6937dc3c50a3d267af75295b20bda879155a6f2f`（自 round57 的 04a43300 推进 8 提交：#796/#880/#840/#919 等合入）；open PR 159、open issue 4。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813907B/TTFB 2.33s，health ok、hub 200/112634B，canonical https://www.58q8.com（18:29 CST curl 实测）。流量无数据源，标无。
- 关键 SEO 单 #871/#866/#903/#854/#884/#915/#962 全部 dirty（base 9a295695 落后 main 10 提交/69 文件）；并发 fixall 线已认领解锁 #953/#960/#967 与新切片 #975/#976/#977/#981，本轮取未认领的 #903。

## 价值门（过）
#903 = /similar 平替枢纽进 sitemap STATIC_PATHS（P0 平替词簇承接页，round46 落地、round57 验收优先级链一环）。dirty 使 CI 无法启动、用户无法逐单验收；源码/测试/报告 3 路径未被 main 自 base 起触碰（compare 69 文件清单核对），冲突仅生成物三件套，解锁成本低、风险可核。反证：sitemap 只是发现提示不保证收录——价值在补齐部署后收录回路，不承诺流量。

## 本轮落地（已执行，未合并）
- 以 main 为第二父构造 merge commit `8da488961c061d5c87ea42f2d47be75c94cfc25d`（parents=[bfd574f3, 6937dc3c]，tree b5a598d5）推回 #903 原分支 `fix/seo-similar-sitemap-20261218`，非强推，推前核对分支 head 与 main 未动。
- tree 以 main 为底叠加 #903 源码/测试/报告原样 blob（ccd04567/08e7ba33/f525f57a，一字未改）；生成物三件套以 main 版为底并入 #903 增量并逐项核自洽：file-index docs 254→255、合计 12007→12008、sitemap-entries 251→254、indexation-policy 47→57、docs-index.json 1748→1754 行；docs-index counts disk 236→237/tracked 87→88 + round-46 登记行；metrics web-overlay/src 315090→315093、docsMd 236→237。时间戳保留 main 版。
- 验证：PR #903 mergeable=True、mergeable_state=blocked（等 checks/验收，dirty 已解除）；相对 main 仍原 6 文件 +58/−9，无额外卷入；check-runs 9 个已启动（8 queued + 1 skipped），queued/skipped 不算通过，CI 结果待后续轮次复核。

## 深研证据（采集 2026-12-18 18:31–18:45 CST）
- 官方一手（Google Search Central）：sitemap 只放希望出现在搜索结果的 canonical URL，重复 URL 只放首选；提交只是提示，不保证抓取/收录，收录信号弱于 rel=canonical；priority/changefreq 被忽略，lastmod 只写真实更新；不想索引的 URL 进 sitemap 是抓取问题，分面/参数 URL 过多损害抓取与索引。百度官方原文本轮未直接取得，二手转述（普通收录含 sitemap 提交、不保证收录、索引型 sitemap 可能需交叶子文件）标 C 级，部署后在百度平台内复核。
- 同行（只学方法）：AlternativeTo 平替页为核心落地页、平替/标签/分页互链成图，搜索/账户页不进索引面；SaaSHub 未核验 listing 先 noindex,follow、核验后才放开（第三方抽样），平替页横向互链；中文同行爱书签用编辑型平替文章枢纽（标题含「平替/国内可直接用」）链分类与详情。共同点：发现靠内链图+质量门，sitemap 只补发现不补内容价值；参数×分页批量页是反面参照。
- 流量/关键词：三家均无官方数据。AlternativeTo/SaaSHub 第三方估算（Semrush/Similarweb/HypeStat，2026-11 口径）互相冲突、只看数量级，标 C 级；爱书签无可信估算标缺失。不宣称超越。推测：同行流量来自多年平替/对比落地页与外链，单个 /similar 进 sitemap 预期只补发现与 canonical 一致性。
- 反方/失败：?q= 参数页、noindex 页进 sitemap 信号自相矛盾、浪费抓取；薄页批量模板命中 doorway/scaled content abuse 可降权/不收录（Google spam 政策）。#903 守卫已锁死只进无参数 /similar。
- 验收建议：部署后 GSC 提交并记已发现/已抓取/已编入索引/展现/点击分开读数；百度侧确认交索引还是叶子文件；/similar 枢纽内容与三处内链（导航/分类/详情「找平替」）与 sitemap 一起验收，无站长读数不宣称收录/流量。

## 八态与用户项
研究/方案/开发完成；测试待 CI（本地未实跑守卫，API 等价合并+diff 自洽核对为本轮证据）；PR #903 已更新未合并等用户验收；独立复核/部署/收录读数未完成。
用户项不变：逐单验收合并在途 PR（159 单，SEO 链建议序见 round57，#903 已可验收）；生产基线裁决后重部署（线上仍 b3c421dc）；站长平台验证/sitemap 提交；IndexNow/GA 配置；密钥对齐 #752；NAVHUB_SITE_URL 改 https://www.58q8.com。
下一轮第一动作：先读 #844 最新认领防重复，查 #903 CI 结果与 #871/#866 是否仍 dirty——仍 dirty 则按本轮等价合并法解锁下一个（#866 静态页 canonical 或 #871 快照，#871 文件多先核冲突面）。
