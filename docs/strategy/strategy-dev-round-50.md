# 战略轮次50（2026-12-18）favorites 四页分享卡 og:url 补齐

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 09:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7826971383，#916 登记排队候选）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba` 未变；open PR 100、open issue 4；runner 4 台 online idle。流量无数据源，标无。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/812,992B，health/hub 200。
- 避让：100 open PR 全文件扫描，favorites 四 layout 零命中；守卫并入 og-metadata.test.ts 尾部（#909 只改 MIGRATED 清单、#916 占 route-titles.test.ts，均避开）。

## 知识掌握（采集 2026-12-18）
- 缺口实测：四 layout 静态 metadata 只有 title/description/robots=noindex,follow，无 openGraph/twitter，根 layout OG 无 url，分享卡缺 og:url，与 #909/#914/#916 同病。
- 官方口径：OG 四必填 og:title/type/image/url，og:url 为对象永久 ID 应自指干净 URL（不带用户/会话参数）；Google 口径 noindex 只挡搜索展示、不挡链接访问与 OG 读取，也不是隐私屏障；Next metadata 浅合并，openGraph 被最后一个 segment 整体覆盖，须经 pageShareMetadata 工厂整套产出。
- 同行（只学方法，官方流量数据缺失标缺失）：ai-bot.cn/aigc.cn 个人收藏页 head 不可核实；Toolify 收藏传播在公开聚合榜（Most Saved）而非私人页。无一家有可验证的个人收藏页分享卡先例，不编造。

## 价值门（有条件过，定位卫生修复非流量增量）
私人页分享场景真实性存疑（收件人看到自己的收藏/空态），收益上限是 IM/社交预览确定性与不泄漏，不宣称收录/流量增量。条件：文案静态通用、零回显用户收藏（工具名/数量/用户名绝不进卡，平台会按 og:url 缓存）、robots 不动、无 canonical。个性化卡片与公开收藏单明确不做（后者另走价值门）。

## 落地切片
- 四 layout 改 async generateMetadata，spread `pageShareMetadata({url: 自指路径, title, description})`，原 title/description/robots 原样保留。
- `apps/web-overlay/test/og-metadata.test.ts` 尾部加四页守卫（工厂接入+og:url 自指+无裸 openGraph+robots 不变+无 canonical）。
- docs 生成三件套重生成（报告先 git add 再生成）。

## 决策四档
- favorites 四页补 og:url：**立即做**（本切片）。
- 个性化分享卡（收藏数/工具名/动态图）：**明确不做**（隐私+缓存撤回难）。
- 公开收藏单（公开开关+独立 URL）：**延后观察**（另走价值门）。
- /graph 补 Footer、/weather sitemap 孤儿：**排队**（分别等 #883、sitemap-entries.ts 占用 PR 合入后串行，见 #916 登记）。

## 八态与用户项
研究/方案/开发完成，测试本地实跑见 PR，PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。用户项不变：验收合并在途 PR（先解共享基线红）、服务器重部署、密钥对齐 #752、站长平台验证与 sitemap 提交、IndexNow/GA 配置。下一轮第一动作：先读 #844 最新认领防重复，候选 /graph Footer（等 #883）或 P0 词簇内链锚文本抽查。
