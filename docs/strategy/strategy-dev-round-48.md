# 战略轮次48（2026-12-18）/videos/player 分享 metadata 补齐

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 07:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7824592875）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；open PR 92、open issue 4（#844/#752/#720/#202）；runner 4 台 online。流量无数据源，标无。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/812,992B，health/hub 200。
- 避让：92 open PR 全量 files 核对，`videos/player` 与 `lib/seo/metadata.ts` 触碰数=0；fixall 07:17 主 sitemap 部分失败切片不冲突。

## 知识掌握（采集 2026-12-18）
- 缺口实测：player `generateMetadata` 只有 title/description/keywords/robots/icons，无 openGraph/twitter——Next 对 openGraph 整体替换，页面不写则分享卡无图无站名，微信/X 只能猜标题乱抓图；同站 /videos 列表页早已接 `pageShareMetadata` 工厂，player 是漏网。
- 同行（只学方法，官方流量数据缺失标缺失）：ai-bot.cn 详情标题「条目名 | 站名」；aigc.cn 详情页自带横版封面图；Toolify 详情页条目名+分类词+站名。共同点：一页一标题、一张横版封面、站名品牌位；无一家靠播放器页收录，与我方 /videos/v/[id] 可索引、player noindex 分工一致。同行 head 标签未实测（文本抓取不暴露），不编造。
- 官方口径：OG 协议四必填 og:title/type/image/url，og:url 为对象永久 ID 应自指；X 大图卡 summary_large_image，缺 twitter 字段回退 OG；Google canonical 指南不推荐 noindex 与跨页 canonical 并用（冲突信号、长期 noindex 降抓取使 canonical 更难被看到）——故 player 不写指向 /videos/v/[id] 的 canonical，og:url 自指 player 地址，robots noindex,follow 不动。

## 价值门（过，定位分享体验修复非收录增量）
成本低（复用已有标题/描述 + 工厂默认大图，一处 generateMetadata），收益在分享卡确定性；OG 不改变 noindex 收录，不宣称流量增量。反方：若用户多分享详情页收益有限，但维护负担≈0，风险仅信号冲突已规避。

## 落地切片
- `apps/web-overlay/src/app/videos/player/page.tsx`：title/description 抽变量，spread `pageShareMetadata({url: /videos/player?id=…（无 id 时裸路径）, title, description})`。
- `apps/web-overlay/test/og-metadata.test.ts`：MIGRATED 清单加 `videos/player/page.tsx` 守卫锁。
- vendor 镜像同步 apps/web；docs 生成三件套重生成。

## 决策四档
- player 补 OG/Twitter 分享卡：**立即做**（本切片）。
- player canonical 指向 /videos/v/[id]：**明确不做**（与 noindex 冲突）。
- og:video / twitter player card：**明确不做**（无稳定直链 mp4、需审批）。
- 逐视频封面作 og:image：**延后观察**（先默认大图，待部署后分享读数）。

## 八态与用户项
研究/方案/开发完成，测试本地实跑见 PR，PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。用户项不变：验收合并在途 PR（先解共享基线红）、服务器重部署、密钥对齐 #752、站长平台验证与 sitemap 提交、IndexNow/GA 配置。下一轮第一动作：先读 #844 最新认领防重复，候选 siteOrigin 请求头兜底（与 #872 协调）或 P0 词簇内链锚文本抽查。
