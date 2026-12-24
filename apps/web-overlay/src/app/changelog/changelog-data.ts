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
}

export interface ChangelogDay {
  date: string
  entries: ChangelogEntry[]
}

export const CHANGELOG_DAYS: ChangelogDay[] = [
  {
    date: '2026-12-24',
    entries: [
      { title: 'hreflang 去重只保留 metadata 单一源，/en og:locale 改 en_US', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · 分支 fix/hreflang-dedupe-1224' },
      { title: 'both 全量部署上线：web+api 同步新版，公网回读 health 指纹滚动、sitemap lastmod 缺口 1619→15、品牌残留清零、短剧计数一致', status: '已上线', evidence: 'Deploy #340 · 7ded3c97' },
      { title: '部署回读收尾：/en html lang 预绘脚本登记 CSP 哈希、changelog 状态改实、站点接口分页鉴权顺序守卫', status: '进行中', evidence: '分支 fix/deploy-accept-1224' },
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
      { title: '主 sitemap 补真实 lastmod（1636 条缺口分类处置）', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1374 · f72150f8' },
      { title: 'Spotlight 零结果转八引擎统一表', status: '已上线', evidence: 'PR #1372 · a010d5bf' },
      { title: 'marketplace 无效 kind 明示空态', status: '已上线', evidence: 'PR #1371 · a6ac75c2' },
      { title: '投稿预填判定改认 ok，AI 预填落入表单', status: '已上线', evidence: 'PR #1369 · 6eefaa88' },
      { title: 'INT-03 站点区域标注（本国优先国际化）', status: '已上线', evidence: 'PR #1368 · e17cc5ca' },
      { title: 'similar 不存在域名真 404', status: '已上线', evidence: 'PR #1367 · 803e005' },
      { title: '图标声明二阶段解析补字母兜底', status: '已上线', evidence: 'PR #1362 · b778a01e' },
      { title: 'videos sitemap 分片与真实 lastmod', status: '已上线', evidence: 'PR #1363 · 2920218' },
      { title: '首页 SSR 瘦身与 API 公开读缓存，治全站慢', status: '已上线', evidence: 'PR #1345/#1346' },
      { title: '部署通道打通：指纹修复、低权部署用户与密钥配齐', status: '已上线', evidence: 'PR #1357 · Deploy #287' },
      { title: '主 sitemap lastmod 补真实来源：站点 createdAt 回退、标签聚合、枢纽页成员聚合（1636 条缺口分类处置）', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · 分支 fix/main-sitemap-lastmod-1223' },
      { title: '更新日记承接：/changelog 路由与数据源落入 main，此后每次完成的工作都在此记录', status: '已上线', evidence: 'PR #1342 · 7b9aa3ce' },
      { title: '后台站点自动抓取补依赖：抓取中改 URL，结束后自动补抓', status: '已上线', evidence: 'PR #1338 · 0b7bb315' },
      { title: '战略轮170 Clutch 深研：核验三档与权重公开可学，付费定序不学', status: '已上线', evidence: 'PR #1336 · a54044f7' },
      { title: '收藏页取消收藏即时收起卡片（依赖补 favoriteIds）', status: '已上线', evidence: 'PR #1335 · d338633d' },
      { title: '文件行数棘轮收口：9 个文件抽离降行回基线', status: '已上线', evidence: 'PR #1322 · 5d5443de' },
      { title: '首页 TTFB 有界等待：缓存读超时走熔断降级，精选区显式 2 秒上限', status: '已上线', evidence: 'PR #1316 · 98660c7d' },
      { title: '战略轮169 Softonic 深研：安全报告展示可学，付费插位不学', status: '已上线', evidence: 'PR #1334 · 8c60af4a' },
      { title: '战略轮167 Uneed 深研报告', status: '已上线', evidence: 'PR #1328 · ccab1b32' },
      { title: '战略轮166 G2 深研：平替与对比工业化标杆，意向售卖不学', status: '已上线', evidence: 'PR #1325 · 2b303939' },
      { title: '战略轮165 StartupStash 深研：平替价格时点与免费硬限额可学', status: '已上线', evidence: 'PR #1324 · 59625d3e' },
      { title: '战略轮164 Peerlist 深研：身份门槛与完整度门可学，投票榜不学', status: '已上线', evidence: 'PR #1321 · 1085f323' },
      { title: '战略轮163 StackShare 深研与部署就绪复测', status: '已上线', evidence: 'PR #1318 · a62023be' },
      { title: '战略轮162 Software Advice 深研：方法论版本化可学，竞价排序不学', status: '已上线', evidence: 'PR #1313 · 43fc4754' },
      { title: '战略轮161 合并后 SEO 与部署就绪审计', status: '已上线', evidence: 'PR #1311 · 964c2c7d' },
      { title: '清仓收敛核验与剩余单处置证据落盘', status: '已上线', evidence: 'PR #1310 · 21495e71' },
      { title: '迁移 manifest 守卫哈希重生成，收口生成物一致性基线红', status: '已上线', evidence: 'PR #1319 · f038fde9' },
      { title: '战略轮168 SaaSHub 深研：竞品边与索引闸门可学，付费插位不学', status: '已上线', evidence: 'PR #1332 · b0cec43a' },
      { title: '热榜空态清空按钮同时清领域，修领域致空时死按钮', status: '已上线', evidence: 'PR #1331 · 4380910e' },
      { title: '页脚内链对账：平替枢纽入页脚，删重复链', status: '已上线', evidence: 'PR #1329 · ceca28f4' },
      { title: 'CI 门禁登记修复：gates.json 补 when/blocks，测试路径改 overlay', status: '已上线', evidence: 'PR #1327 · efd5f1fa' },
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
