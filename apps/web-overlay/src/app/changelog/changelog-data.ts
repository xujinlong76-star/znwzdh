/**
 * 更新日记数据源（/changelog）。
 *
 * 定则（2026-12-23）：每次做完的工作都要在此记录，与开发进度总表、
 * 仓库上传同为完成标准。写入方式：在 CHANGELOG_DAYS 头部按日期追加
 * 条目，状态如实标注——「已合并未部署」不写成「已上线」，部署并
 * 公网回读可见后再改状态。品牌词一律 58q8。
 *
 * 背景：线上旧版 /changelog 由生产分叉树按提交记录自动生成
 * （v1.5.0，截至 2026-12-17），main 此前无此路由；本数据源为
 * main 承接版，历史里程碑保留摘要，全量提交明细以仓库记录为准。
 */

export type ChangelogStatus = '已上线' | '已合并未部署' | '进行中'

export interface ChangelogEntry {
  /** 做了什么（一句话，用户可读） */
  title: string
  status: ChangelogStatus
  /** 证据：PR 号 / merge SHA 等可复核引用 */
  evidence?: string
  /** 深研/内部工作标记：与用户功能区分，页面渲染「内部」徽标 */
  scope?: '内部'
}

export interface ChangelogDay {
  date: string
  entries: ChangelogEntry[]
}

export const CHANGELOG_DAYS: ChangelogDay[] = [
  {
    date: '2026-12-24',
    entries: [
      { title: '点击访问不再顶 updated_at，避免 sitemap 虚假新鲜', status: '进行中', evidence: '分支 fix/bumpvisit-updated-at-1224 · af65fae222 · 已推未合并' },
      { title: '搜索页详情链测试断言 slug 化修复（内部）', status: '已合并未部署', evidence: 'PR #1516 · fc3872ae60' , scope: '内部' },
      { title: '搜索分面参数白名单：未知轴/捏造值不进过滤', status: '已合并未部署', evidence: 'PR #1517 · fc511e3863' },
      { title: '搜索未知参数空态+匿名缓存短路，抗分面爬取洪峰', status: '已合并未部署', evidence: 'PR #1518 · 6570892fa3' },
      { title: '搜索 API facets 白名单过滤', status: '已合并未部署', evidence: 'PR #1520 · b01a70f928' },
      { title: '国内榜单补录提权，新增 13 站（1636→1649）', status: '已合并未部署', evidence: 'PR #1522 · f6fa42ae86' },
      { title: '详情链与站点卡测试断言终局复核 168 项通过并合入（内部）', status: '已合并未部署', evidence: 'PR #1529 · a1ad1bcb9f · PR #1531 · 369f69f927' , scope: '内部' },
      { title: '首页瘦身与匿名缓存开发完成（序列化 -95.4%），已推分支审核中未合并', status: '进行中', evidence: 'feat/home-cache-slim-1224@41bccaf7e9' },
      { title: '双风格补证清单与终审准备，已推分支未建 PR', status: '进行中', evidence: 'feat/dual-style-port-1224@67e8ffd7a8' , scope: '内部' },
      { title: 'Web 内存泄漏修复开发完成，已推分支未合并', status: '进行中', evidence: 'fix/web-memory-leak-1224@88f7eb44b4' },
      { title: '详情子站九类分类与悬停说明开发完成（谷歌 88/百度 13），已推分支未合并', status: '进行中', evidence: 'feat/detail-sublinks-category-hover-1224@cd8345d3b5' },
      { title: '插件徽标公开 URL 修复合入，修生产裂图与死链', status: '已合并未部署', evidence: 'PR #1462 · 5cd415dbfb' },
      { title: 'PR #1519/#1521 去向核查（均 open 待推进）', status: '进行中', evidence: '#1519@d1388f1247 · #1521@d63919d075' , scope: '内部' },
      { title: '部署验收截断韧性接线开发中（内部）', status: '进行中', evidence: '判据 fix/deploy-accept-verdict-1224@a7f1fbc7' , scope: '内部' },
      { title: '卡片/菜单/悬停终审补修开发中', status: '进行中', evidence: 'worktree wt-card-menu-polish-1224 · 基底 67e8ffd7' },
      { title: '详情子站与内存泄漏合流建 PR 自动化进行中（内部）', status: '进行中', evidence: 'main 45f08ef312' , scope: '内部' },
      { title: '国内榜单 13 站验活包与去重完成，候选未入库', status: '进行中', evidence: 'qianwen-watch-1224-1853' , scope: '内部' },
      { title: '头部 50 站悬停文案批次 1 完成并修正字数，未入库', status: '进行中', evidence: 'qianwen-watch-1224-1743' , scope: '内部' },
      { title: '详情页 SEO 方案稿与真实路由核验，方案未落地', status: '进行中', evidence: 'cloud10-1224/11-detail-seo-route-a0' , scope: '内部' },
      { title: '详情子站双源交叉去重清单（研究，未入库）', status: '进行中', evidence: 'cloud10-1224/05-sublinks-cross-dedup' , scope: '内部' },
      { title: '91 候选网址证据缺口清单（0/91 可入库）', status: '进行中', evidence: 'cloud10-1224/09-candidates91-evidence' , scope: '内部' },
      { title: '详情决策区视觉规格研究完成，规格阶段未实施', status: '进行中', evidence: 'cloud10-1224/18-detail-decision-spec' , scope: '内部' },
      { title: 'SEO sitemap 分片与 lastmod 规格复核，未实施', status: '进行中', evidence: 'cloud10-1224/07-seo-sitemap' , scope: '内部' },
      { title: '图标字母兜底复测执行包就绪，待 12-25 复测', status: '进行中', evidence: 'cloud10-1224/06-icon-retest-prep' , scope: '内部' },
      { title: '移动 390 巡检执行包就绪，已准备未执行', status: '进行中', evidence: 'cloud10-1224/15-mobile390-prep' , scope: '内部' },
      { title: '/sites 空壳与慢排查包备齐，修复未执行', status: '进行中', evidence: 'cloud10-1224/16-sites-shell-prep' , scope: '内部' },
      { title: '千问失效根因定性并恢复两单试运行（内部调度）', status: '进行中', evidence: 'qianwen-failure-rootcause-1224' , scope: '内部' },
      { title: 'Muse Mail 邮箱开通（内部通道）', status: '进行中', evidence: 'pete-muse-4255@muse.ai · 细节待核' , scope: '内部' },
      { title: '重力三单并发最高模型运行中（内部调度）', status: '进行中', evidence: 'antigravity-1224/STATUS.md' , scope: '内部' },
      { title: '云端 10 线程排满补位机制（内部）', status: '进行中', evidence: 'cloud10-1224' , scope: '内部' },
      { title: 'API 冷启动异步化：启动分段计时，审计/种子等重活移至监听后串行执行', status: '进行中', evidence: 'PR #1417 · 95eacddb · api Deploy #340 · 7ded3c97（已部署待公网回读，暂标进行中）' },
      { title: '更新日志按提交行分页瘦身，每页不超过 250 条', status: '进行中', evidence: 'PR #1419 · 88a1cbfe · Deploy #340/#343（已部署待公网回读，暂标进行中）' },
      { title: 'SEO 首屏投影瘦身批：站点/简报/插件市场/热榜/标签/平替/合集/短剧/枢纽页首屏只传所需字段', status: '进行中', evidence: 'PR #1431/#1436/#1439/#1440/#1444/#1445/#1447/#1448/#1424 · Deploy #343 · aa2e2587（已部署待公网回读，暂标进行中）' },
      { title: '部署回滚指纹与 readiness 门禁修复，CI 基线红清零批', status: '进行中', evidence: 'PR #1434/#1437/#1438/#1441/#1443/#1449 · Deploy #343 · aa2e2587（已部署待公网回读，暂标进行中）' },
      { title: '部署 api 单文件打包补包，首页卡片图标 alt 补站点名', status: '进行中', evidence: 'PR #1455 · b20d002f · PR #1461 · 0360e6b4 · Deploy #343 · aa2e2587（已部署待公网回读，暂标进行中）' },
      { title: '详情页 slug 化规范网址与旧址单跳跳转', status: '已合并未部署', evidence: 'PR #1476 · dca3b36d' },
      { title: '谷歌详情页子站快捷入口样板，子站推广批次1（百度/淘宝/天猫）', status: '已合并未部署', evidence: 'PR #1479 · afb6af3d · PR #1483 · 8077f81c' },
      { title: '治慢批：分面汇总索引、服务端请求早退、数据请求单飞与连接池', status: '已合并未部署', evidence: 'PR #1485 · 728e0b6d · PR #1486 · 4061cdb1 · PR #1501 · ae0bc55d · PR #1502 · 4e2cfc0e' },
      { title: '分面爬取防御小步批补录（批内余项同日已单列）', status: '已合并未部署', evidence: 'PR #1503 · 19256840' },
      { title: '悬停与 SEO 文案新字段方案A：71 站回填，页面说明与速览优先新字段', status: '已合并未部署', evidence: 'PR #1535 · bb886a54' },
      { title: '详情页常见问题扩至 5–7 问，答案只拼真实字段不编造', status: '已合并未部署', evidence: 'PR #1536 · 6cc21c2f' },
      { title: '任务回滚覆盖测试补齐（内部）', status: '已合并未部署', evidence: 'PR #1500 · d8c56d80' },
      { title: '更新日志富排版守卫与第五锚点，已推分支未合并未部署（生成物已剥离，提交时间线待止血后统一重生成）', status: '进行中', evidence: 'fix/changelog-guard-nojson-1226@44cdd808（已推未合并，枚举无此档标进行中）' },
      { title: '页脚工信部备案号默认值与备案链接', status: '已合并未部署', evidence: 'PR #1477 · 6219f5aa71' },
      { title: 'hreflang 去重只保留 metadata 单一源，/en og:locale 改 en_US', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · 分支 fix/hreflang-dedupe-1224' },
      { title: 'both 全量部署上线：web+api 同步新版，公网回读 health 指纹滚动、sitemap lastmod 缺口 1619→15、品牌残留清零、短剧计数一致', status: '已上线', evidence: 'Deploy #340 · 7ded3c97' },
      { title: '部署回读收尾：/en html lang 预绘脚本登记 CSP 哈希、changelog 状态改实、站点接口分页鉴权顺序守卫', status: '已上线', evidence: 'PR #1460 · 8ec56ad2fa' },
    ],
  },
  {
    date: '2026-12-23',
    entries: [
      { title: '全站逐页测试修复：hreflang 双向显式声明、/en 语言标注、插件作者品牌收敛、详情标题取数重试、收藏页 SSR 标题', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · 分支 fix/fulltest-1223' },
      { title: '修复文档自动重生成每推必红：同步迁移源码闭包 manifest，解 Regen 每推必红', status: '已上线', evidence: 'Deploy #312 · PR #1397 · 3bb0741' },
      { title: '图标二阶段首页抓取截断解析，解图标补齐生产零修复', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1388 · 84439e3' },
      { title: '主 sitemap 冷生成间歇 500 修复：取数长超时 30s+站点页重试+附属族形状守卫', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1387 · 3f828aa' },
      { title: '英文入口 /en 落地：英文介绍页、双向 hreflang、sitemap/llms/页脚登记', status: '已上线', evidence: 'Deploy #312 · PR #1383 · c975c0f' },
      { title: '详情页场景错标全链治愈', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1386 · 4cdf0e0' },
      { title: '搜索页三态八引擎：零结果转多引擎统一入口', status: '已上线', evidence: 'Deploy #312 · PR #1385 · 85af581' },
      { title: 'TypeScript 对齐：ai/core/mcp 对齐 TS6 API，native 7.1.2 走别名', status: '已上线', evidence: 'Deploy #312 · PR #1384 · c3821b1' },
      { title: '个人中心五页 SSR 空壳修复：loading 文案可见+设置骨架带标题', status: '已上线', evidence: 'Deploy #312 · PR #1382 · e4096ff' },
      { title: '更新日记全量历史恢复：从第一天起每次修改按日期/类型全量展示，里程碑与统计概览回归', status: '已上线', evidence: 'PR #1380 · 11f1d0e · Deploy #296' },
      { title: '首页性能瘦身：初始分类预览裁剪每组 16，flight 约省 59%', status: '已上线', evidence: 'PR #1379 · f403b62 · Deploy #296' },
      { title: '首页标题运行时收敛 58q8 品牌', status: '已上线', evidence: 'PR #1378 · df8937b · Deploy #296' },
      { title: '站点接口分页参数明确校验：page/pageSize 无效明确 400，不再静默忽略', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1370 · b1ef7bb' },
      { title: 'v1.6.0 正式部署上线：生产切换新版并公网回读通过', status: '已上线', evidence: 'Deploy #287 · a010d5bf' },
      { title: '主 sitemap 补真实 lastmod：站点 createdAt 回退、标签聚合、枢纽页成员聚合（1636 条缺口分类处置）', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1374 · f72150f8 · 分支 fix/main-sitemap-lastmod-1223（同工作双记合并，保留两证据）' },
      { title: 'Spotlight 零结果转八引擎统一表', status: '已上线', evidence: 'PR #1372 · a010d5bf' },
      { title: 'marketplace 无效 kind 明示空态', status: '已上线', evidence: 'PR #1371 · a6ac75c2' },
      { title: '投稿预填判定改认 ok，AI 预填落入表单', status: '已上线', evidence: 'PR #1369 · 6eefaa88' },
      { title: 'INT-03 站点区域标注（本国优先国际化）', status: '已上线', evidence: 'PR #1368 · e17cc5ca' },
      { title: 'similar 不存在域名真 404', status: '已上线', evidence: 'PR #1367 · 803e005' },
      { title: '图标声明二阶段解析补字母兜底', status: '已上线', evidence: 'PR #1362 · b778a01e' },
      { title: 'videos sitemap 分片与真实 lastmod', status: '已上线', evidence: 'PR #1363 · 2920218' },
      { title: '首页 SSR 瘦身与 API 公开读缓存，治全站慢', status: '已上线', evidence: 'PR #1345 · 355d6cecc4 · PR #1346 · 2a84e45d5d' },
      { title: '部署通道打通：指纹修复、低权部署用户与密钥配齐', status: '已上线', evidence: 'PR #1357 · 28031af2cc · Deploy #287' },
      { title: '更新日记承接：/changelog 路由与数据源落入 main，此后每次完成的工作都在此记录', status: '已上线', evidence: 'PR #1342 · 7b9aa3ce' },
      { title: '后台站点自动抓取补依赖：抓取中改 URL，结束后自动补抓', status: '已上线', evidence: 'PR #1338 · 0b7bb315' },
      { title: '战略轮170 Clutch 深研：核验三档与权重公开可学，付费定序不学', status: '已上线', evidence: 'PR #1336 · a54044f7' , scope: '内部' },
      { title: '收藏页取消收藏即时收起卡片（依赖补 favoriteIds）', status: '已上线', evidence: 'PR #1335 · d338633d' },
      { title: '文件行数棘轮收口：9 个文件抽离降行回基线', status: '已上线', evidence: 'PR #1322 · 5d5443de' , scope: '内部' },
      { title: '首页 TTFB 有界等待：缓存读超时走熔断降级，精选区显式 2 秒上限', status: '已上线', evidence: 'PR #1316 · 98660c7d' },
      { title: '战略轮169 Softonic 深研：安全报告展示可学，付费插位不学', status: '已上线', evidence: 'PR #1334 · 8c60af4a' , scope: '内部' },
      { title: '战略轮167 Uneed 深研报告', status: '已上线', evidence: 'PR #1328 · ccab1b32' , scope: '内部' },
      { title: '战略轮166 G2 深研：平替与对比工业化标杆，意向售卖不学', status: '已上线', evidence: 'PR #1325 · 2b303939' , scope: '内部' },
      { title: '战略轮165 StartupStash 深研：平替价格时点与免费硬限额可学', status: '已上线', evidence: 'PR #1324 · 59625d3e' , scope: '内部' },
      { title: '战略轮164 Peerlist 深研：身份门槛与完整度门可学，投票榜不学', status: '已上线', evidence: 'PR #1321 · 1085f323' , scope: '内部' },
      { title: '战略轮163 StackShare 深研与部署就绪复测', status: '已上线', evidence: 'PR #1318 · a62023be' , scope: '内部' },
      { title: '战略轮162 Software Advice 深研：方法论版本化可学，竞价排序不学', status: '已上线', evidence: 'PR #1313 · 43fc4754' , scope: '内部' },
      { title: '战略轮161 合并后 SEO 与部署就绪审计', status: '已上线', evidence: 'PR #1311 · 964c2c7d' , scope: '内部' },
      { title: '清仓收敛核验与剩余单处置证据落盘', status: '已上线', evidence: 'PR #1310 · 21495e71' , scope: '内部' },
      { title: '迁移 manifest 守卫哈希重生成，收口生成物一致性基线红', status: '已上线', evidence: 'PR #1319 · f038fde9' , scope: '内部' },
      { title: '战略轮168 SaaSHub 深研：竞品边与索引闸门可学，付费插位不学', status: '已上线', evidence: 'PR #1332 · b0cec43a' , scope: '内部' },
      { title: '热榜空态清空按钮同时清领域，修领域致空时死按钮', status: '已上线', evidence: 'PR #1331 · 4380910e' },
      { title: '页脚内链对账：平替枢纽入页脚，删重复链', status: '已上线', evidence: 'PR #1329 · ceca28f4' },
      { title: 'CI 门禁登记修复：gates.json 补 when/blocks，测试路径改 overlay', status: '已上线', evidence: 'PR #1327 · efd5f1fa' , scope: '内部' },
    ],
  },
]

/** 线上旧版里程碑摘要（v1.5.0，截至 2026-12-17，已上线） */
export const CHANGELOG_MILESTONES: { version: string; date: string; summary: string }[] = [
  { version: 'v1.5.0', date: '2026-12-17', summary: '高并发韧性与极速优化：拦截分布式长句爬虫、消除共享限流误杀、接口缓存提速。' },
  { version: 'v1.4.0', date: '2026-12-16', summary: 'SEO/GEO 程序化引擎：场景工作区置顶、平替对比矩阵、/llms.txt 与全站可索引聚合路由。' },
  { version: 'v1.3.0', date: '2026-12-15', summary: '更新日志与 AI 工坊：/changelog 版本追踪与 AI 插件工坊清单回填闭环。' },
  { version: 'v1.2.0', date: '2026-12-13 ~ 12-14', summary: '首屏重塑与清洗引擎：站点脏数据清洗、自复述剥离与平替异步速览。' },
  { version: 'v1.1.0', date: '2026-12-09 ~ 12-12', summary: '协同与合规收官：快捷链接跨设备同步、法律合规页与 PPR 架构。' },
  { version: 'v1.0.0', date: '2026-12-04 ~ 12-08', summary: '正式版里程碑：场景工作流旗舰引擎、快讯试点与 CSP 安全架构。' },
]
