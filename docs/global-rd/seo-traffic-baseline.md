# SEO 与流量体系基线（C 线）

> 基线：main `99f86ad4`（2026-12-17 18:05 CST 复测）；线上为旧部署 build `b3c421dc`（`/api/health` 实测），**main 已实现 ≠ 线上已生效**，下表逐项区分。
> 方法：读 main 代码（`git show origin/main:`）+ curl 线上只读核对（2026-12-17 约 18:06–18:12 CST）。可信度高；排名/收录结论引台账 SERP 快照（单工具、时点），标明日期。

## 1. 技术 SEO 实测对照（main 代码 vs 线上旧部署）

| 项 | main 已实现（代码证据） | 线上现状（curl 实测） | 差距/风险 |
|---|---|---|---|
| robots.txt | `app/robots.ts`：Allow /，Disallow `/admin`、`/api/`、`/s/`；私密页走页面 noindex 刻意不 Disallow；sitemap 双声明（主+videos） | 200；另多 Disallow `/search`、`/videos?*`；Sitemap 指向 `https://www.58q8.com/...` | 线上规则与 main 不一致（旧版）；部署后 `/search` 将被放行抓取，须确认有意 |
| sitemap | `app/sitemap.ts`：静态+站点(active)+达标标签(≥3)+达标分类(≥5)+合集+场景+插件+作者；五路全失败抛错保 ISR 好版本；上限站点 2 万条 | 200，**7653 条 loc**，全部 www 域名；含 /scenes、/brief、/hot 等 | 条数健康；域名口径 www（见 canonical 行） |
| canonical | metadataBase 由 `configuredSiteOrigin()`（NAVHUB_SITE_URL）决定；分页 canonical 不带 query 有门禁断言（ISR 裁决文档） | 首页 canonical `https://www.58q8.com`；apex 与 www **双双 200、无 301** | **权重双入口**：www 301 为用户项（nginx）；部署时 NAVHUB_SITE_URL 须与最终规范域名一致 |
| meta/OG/Twitter | `lib/seo/metadata.ts` 工厂统一产出（防 Next 整体替换丢字段）；品牌名收敛防 NavSphere 漂移；6 类详情页动态 OG 图（site/category/collections/marketplace/scenes/tags）；详情 meta 核验事实后缀（轮次27） | 首页 title/description/OG 全套齐，og:image 1200×630；description 带收录数双口径（6780/6801） | 线上为旧文案（仍「网址导航」定位）；main 新定位文案待部署 |
| 结构化数据 | `lib/seo/json-ld.ts`：WebSite(+SearchAction)/Organization/BreadcrumbList/ItemList/SoftwareApplication(插件)/ProfilePage；**明文不输出 aggregateRating**；品牌名收敛+@id/alternateName（轮次31）。json-ld.ts 无 FAQPage 导出 | 首页 6 段 LD，实测 WebSite+Organization 名称「山羊胡导航」一致 | 详情页 LD 仅面包屑（+FAQ 呈现，台账轮次27），无 dateModified；SoftwareApplication 给工具详情已判延后 |
| 内链 | 平替区 SSR 直出+直答内链（轮次1/19）、场景包步骤内链、分类/标签聚合、/brief 周更；links-pr 必需检查守死链 | 首页 HTML 812KB，内链密度高（旧部署） | 内链锚文本质量未量化；812KB 首页载荷偏重（见性能） |
| SSR/ISR | Next Cache Components：数据层 cacheLife 分档、hubGet Data Cache、sitemap revalidate 300s 口径；check-isr-live CI 门禁抽查；收录路由裁决文档化 | X-Cache HIT，ISR 在供；首页 TTFB 1.92s/总 5.13s（单次 curl，812KB） | 性能弱：TTFB 与载荷均需部署后复测；bundle 预算门禁已在 CI |
| 移动端 | viewport 完整（device-width/cover/interactiveWidget）；响应式 PR 档 390+1366 门禁+夜间 6 视口；PWA manifest | lang=zh-CN；移动实机未测（部署后用户手机复测为既定项） | CWV 无真实用户数据（无 CrUX/GSC 接入） |
| hreflang | 无（纯中文单语站，og:locale zh_CN） | 无 | 与定位一致，非缺口；国际化若启动再建 |
| llms.txt | main 代码**未找到 llms 路由/文件**（grep 仅 popularity-data.json 命中）；台账轮次27 判 llms.txt 专项明确不做 | 线上 `/llms.txt` **200 且有完整内容**（旧部署产物，含收录数与入口清单） | ⚠️ **部署回归风险**：重部署 main 后 llms.txt 可能消失或内容过期；虽判不做 GEO 手段，但存量文件消失前应有意决策（保留静态版或明确下线），勿无声丢失 |
| IndexNow / SEO 周检 | workflow 已建：IndexNow 周一全站提交（无 key 优雅跳过）、SEO 周二体检+载荷预算；应用内 video-harvest 亦有推送链（workflow 注释） | **2026-12-22 复测**：线上 `GET /indexnow-key.txt` 200（32 位 key，生产 env 已配）；但仓库 secrets 仅 `CRON_SECRET`、无 `NAVHUB_INDEXNOW_KEY`，周 workflow 仍 0 提交空转（#1108 跳过可见化在途）；vars `NAVHUB_SITE_URL=https://www.58q8.com` 已对齐 | 用户项：把生产同值 key 填入仓库 secret `NAVHUB_INDEXNOW_KEY` 后手动 dispatch 验证（key 值不进文档） |
| 站长验证 | **2026-12-22 更正**：验证 meta 通道在首页 `apps/web-overlay/src/app/page.tsx` `searchEngineVerification()`（非 layout），7 家 env（Google/Bing/百度/360/搜狗/Yandex/字节，`.env.example` 已登记，空值不输出）；GA_ID 经白名单注入（layout） | **2026-12-22 复测**：线上首页已有 google/msvalidate/baidu/360 四家验证 meta（生产 env 已配）；搜狗/Yandex/字节未配（可选）；无 gtag（GA_ID 未配） | 验证标签已就位≠站长后台已认领/已提交 sitemap，后台状态仍待用户确认；GA 配置为用户项 |

## 2. 关键词库结构（复用 seo-keyword-opportunities.md，2026-12-16/17 台账）

台账现约 40 簇，一簇一主页面。结构汇总：

- **P0 实验中（核验事实层承接）**：{头部工具}平替、{工具}免费额度/水印/商用、{工具}国内能用/中文、约束型任务词、平替首段直答、X和Y哪个好（核验五格）、场景词（短视频/小红书/PPT 工作流）、GEO 被引（meta 后缀+固定问句探针待部署）、国内可用+真免费簇、AI 视频免费商用簇。共同差距：tool-facts 仅 27 条覆盖、无独立专题页、中文真实搜索量未验证。
- **P1 延后/待数据**：品类裁决榜单、免费{品类}筛选、教程轻承接、信任规则词、价格总表聚合、生命周期（停服/还能用吗）、创作者任务词、AI工具导航品类簇（先核品牌收录+部署）。
- **P2**：每日新品（周度核验更新实验）、收藏同步、起始页对比、纠错词、人气词、deal/首发/候补（明确不做对应系统）。
- **明确不做**：AI工具大全泛词、长尾程序化平替、对话类平替、英文 best 大词、泛导航/书签裸品类、模板品牌词、他人品牌词。
- **方法红线**（台账）：FAQ 富结果已下线不追、禁假 aggregateRating、GEO 做可摘用事实层不堆技巧、程序化页逐行独有价值测试防 scaled content、百度更新时间须真实。
- **缺口**：①全部词簇无真实量级（无 GSC/百度站长/关键词工具数据，证据以 SERP 快照为主）；②品牌词「山羊胡导航/58q8」2026-12-17 快照零占位、site: 查询无结果——收录状态本身未核实（需站长后台）；③中文 AI 答案引擎（豆包/夸克）引用基线为零；④词簇与页面映射的收录/点击读数全缺（部署+站长接入后才有）。

## 3. 流量数据源缺口清单（不编造）

| 数据源 | 状态 | 影响 | 待办（归属） |
|---|---|---|---|
| Google Search Console | **验证标签已上线**（2026-12-22 线上首页实测 google-site-verification 存在）；后台是否已认领/提交 sitemap 未确认 | 无收录/查询/CTR/CWV 真实数据，SEO 实验无读数 | 用户确认 GSC 后台认领状态+提交 sitemap（用户项） |
| 百度站长平台 | **验证标签已上线**（2026-12-22 线上首页实测 baidu-site-verification 存在，另有 Bing/360 标签）；后台认领状态未确认 | 中文搜索主战场无数据 | 用户确认百度/Bing/360 站长后台认领+提交 sitemap（用户项） |
| Bing Webmaster / IndexNow key | 生产 env 已配 key（线上 `/indexnow-key.txt` 200，2026-12-22 实测）；仓库 secret `NAVHUB_INDEXNOW_KEY` 缺失 | IndexNow 周提交一直 0 提交空转 | 用户把生产同值 key 填入仓库 secret 后手动 dispatch（用户项，#1108 在途） |
| Similarweb / Ahrefs / Semrush | **无付费账号**，竞品流量靠公开估算页多源交叉 | 竞品流量只能给区间，关键词量级缺失 | 维持公开估算纪律；是否采购用户决策 |
| 站内分析（GA/Plausible/Umami） | 代码有 GA_ID 注入位，线上未检出 gtag；自有 telemetry 事件体系已建（见指标基线） | 无 PV/UV/渠道口径；产品事件有、流量分母缺 | 部署后确认 GA 配置或以自有事件+服务端日志建分母 |
| AI 答案引用监测 | 无（固定问句探针已设计未启动，待部署） | GEO 效果不可测 | 部署后启动月度探针（战略轮次） |
| 服务端访问日志分析 | 未盘（nginx 日志在用户服务器） | 爬虫抓取量/状态码分布未知 | 部署时一并确认日志留存与可读路径 |

## 4. 基线结论

1. **技术底座在 main 已齐**（robots 分工、sitemap 质量门槛、canonical/OG 工厂、LD 合规、ISR 门禁、IndexNow/周检 workflow），瓶颈不在模板在**未部署+无数据回路**：线上仍旧定位文案、www 双入口、品牌词零占位且收录未核。
2. 三个部署时必核项：www 301 与 NAVHUB_SITE_URL 口径统一；llms.txt 存量去留有意决策；IndexNow/GA 配置核对。
3. SEO 增长假设已收敛到「核验事实层承接 P0 词簇」，证据强度受限于无量级数据；站长平台接入是解锁全部读数的前置用户项。
4. 性能是已知弱项（首页 812KB、TTFB 约 1.9s 单次实测），部署后须以载荷预算+实机复测建基线。

## 5. 剩余队列

1. 部署当前 main 后全项复测（robots 规则变化、llms.txt、canonical、meta 新文案）。
2. GSC/百度站长接入后补：收录量、品牌词状态、P0 簇查询量级。
3. IndexNow/GA 配置核对结果回填本表。
4. 内链锚文本与孤儿页量化（links-weekly 报告消费）。
5. CWV 真实用户基线（CrUX 或自有 vitals 事件，telemetry 已有 vitals 契约）。
