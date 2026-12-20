# 战略轮次52（2026-12-18）分类页补 P0 枢纽内链 + 锚文本纠偏

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 11:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7829435796）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba` 未变；open PR 112、open issue 4（844/752/720/202）；runner 4 台 online idle；dependabot 0、CodeQL 存量 9。流量无数据源，标无。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813,907B（单次 TTFB 2.49s），health ok，hub 200，线上 robots 仍 Disallow /search（旧部署口径，部署后以 main 为准）。
- 避让：112 open PR changed-files 全量扫描，`category-board.tsx` 与 `plugin-market-categories.test.ts` 零占用。原候选 canonical 四页已被 #866 覆盖、marketplace 父页链子 hub 被 #865 占 `plugin-market-board.tsx`、footer/sitemap-entries/cn-direct 均被占，均不重复。

## 知识掌握（采集 2026-12-18 11:31 CST 前后）
- 官方口径（转引交叉核对，非直读原页，如实标注）：重要页至少被站内另一页以真实 `<a href>` 链接；锚文本应描述目标、简洁相关，禁堆词与「点击这里」式空锚；sitemap 只是提示、不保证抓取收录，不能替代内链。百度口径仅转引方向参考。
- 同行（只学方法，官方流量缺失）：ai-bot.cn 分类枢纽+任务专题双入口、文章页上下文链接导回场景/工具；aigc.cn 直连状态显性标记（反例：老合集页泛锚文本、无核验日期）；Toolify 分类页作枢纽横向切兄弟分类（风险：薄页与访问量榜替代核验）；搜选 sxuan.com 先判定标准再分组清单再进详情。第三方流量估算均为 C 级模型估算（ai-bot.cn 约 1.545M/月 HypeStat、Toolify 1.15M 与 aigc.cn 318.15K 为 Semrush 2026-11），不写官方、不宣称超越。
- 本站量化（main 原文，静态字面 href 口径）：/similar 仅工具栏下拉 1 处（Radix 下拉关闭态不进初始 DOM，爬虫基本看不到）；/scenes 入口多在交互面板；/cn-direct 路由不存在（#854/#871 双占在途）；/compare 有意 noindex 非孤儿；STATIC 15 页中 /drama /about /privacy /terms 无 canonical 已由 #866 在途覆盖。

## 价值门（过，限定范围）
分类页是可索引静态页，页头目录带是现成可爬内链位。在此补 /scenes「场景工作流」与 /similar「平替与相似工具」两条描述性锚文本真实 Link，直接服务「按场景选工具 / 找平替」P0 词簇主页面可发现性，零新页、零载荷增量（纯文本链接）。同时纠偏页头「插件市场」锚实际链 /marketplace/categories 的锚目标错位（改「插件分类」，与下方「按分类浏览插件」同目标锚义一致）。不过门部分：新建分类/标签薄页、页脚链接农场、访问量榜单——不做。不宣称收录/流量增量，效果以部署后站长平台读数为准。

## 落地切片
- `apps/web-overlay/src/app/category/[slug]/category-board.tsx` 页头目录带：插件锚纠偏 + 新增 /scenes、/similar 两链（样式与既有目录带一致，移动端单行横滑不折行）。
- `apps/web-overlay/test/plugin-market-categories.test.ts` 新增守卫：锚目标一致性（正/负例）+ 两枢纽静态内链断言。
- 本报告入 docs/strategy，生成物三件套重生成并核一致性。

## 决策四档
- 分类页补枢纽内链+锚纠偏：**立即做**（本切片）。
- /marketplace 父页链 /marketplace/categories：**排队**（等 #865 验收后串行）。
- /about 主要入口补 /scenes /similar：**排队**（about/page.tsx 被 #866 占，等其验收后小单）。
- /weather 索引口径、/cn-direct 建页：**延后观察**（前者先决策 noindex 或补 SSR，后者战略级另走价值门，#854/#871 双占待仲裁）。

## 八态与用户项
研究/方案/开发完成，测试本地实跑见 PR，PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。用户项不变：验收合并在途 PR（共享基线红 13 项待先解，#924/#927 另有文档索引门禁红）、服务器重部署、密钥对齐 #752、站长平台验证与 sitemap 提交、IndexNow/GA 配置。下一轮第一动作：先读 #844 最新认领防重复，候选 /about 入口补链（等 #866）或 P0 词簇内链锚文本下一批抽查。
