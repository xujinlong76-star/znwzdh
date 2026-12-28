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
    date: '2026-12-29',
    entries: [
      { title: '站点图标接线首批 16 站：本地已有图标回指，字母兜底再降（Pixabay/华为/公安部/Genspark/Kaggle 等）', status: '进行中', evidence: '分支 fix/icons-wire-a20-1229 · 基底 main fb588b6e · 候选 20 站逐图验剔除 4 站（占位/错品牌/白标）· icon-coverage 基线 maxMissing 149→141、maxRemote 478→468 · 未合并未部署' },
      { title: '站点图标接线第二批 20 站：本地已有图标回指（Pi/CodePen/Arena/沉浸式翻译/Opera Neon 等）', status: '进行中', evidence: '分支 fix/icons-wire-b20-1229 叠首批 a0d0dfaf · 20 站逐图目视+hash 验品牌全过无剔除 · icon-coverage 基线 maxMissing 141→121、maxMissingDefault 145→125、pendingQueue 286→246 · 未合并未部署，字母兜底 130→110 为部署后预期、待公网回读' },
      { title: '站点图标接线第三批 20 站：本地已有图标回指（Capafy/CrePal/响指HaiSnap/新华妙笔/Upscale.media 等）', status: '进行中', evidence: '分支 fix/icons-wire-c20-1229 叠第二批 d6916991 · 候选含同图嫌疑 4 站（Booth.ai/Magic Design/Pimento/Prodia 共用 3724B 通用图目视验为占位、剔除降 B）与 Nile（真人照片非品牌标、剔除），补位 20 站逐图目视+hash 验品牌全过 · icon-coverage 基线 maxMissing 121→101、maxMissingDefault 125→105、pendingQueue 246→206 · 未合并未部署，字母兜底 110→90 为部署后预期、待公网回读' },
      { title: '站点图标接线第四批 20 站：本地已有图标回指（Magnific AI/IOPaint/niji・journey/6pen Art/AI Short 等）', status: '进行中', evidence: '分支 fix/icons-wire-d20-1229 叠第三批 7670dd84 · A 类真剩余实测 30 站（订正第三批「余 35」未扣剔除 5）· Playform 文件为异品牌字标剔除降 B，补位后 20 站逐图目视+hash 验品牌全过（Magnific 与 freepik/wepik 同公司家族同图）· icon-coverage 基线 maxMissing 101→81、maxMissingDefault 105→85、pendingQueue 206→166 · 未合并未部署，字母兜底 90→70 为部署后预期、待公网回读' },
      { title: '站点图标接线第五批 9 站：本地已有图标回指，A 类清零（ClickPrompt/造剧/XCell/排版小星 等）', status: '进行中', evidence: '分支 fix/icons-wire-e9-1229 叠第四批 76d3b184 · A 类余 9 站逐图目视+hash 验品牌全过无剔除（ClickPrompt/AI Prompt Library 为宽幅横幅图含品牌字样、后续可换方形真图）· icon-coverage 基线 maxMissing 81→72、maxMissingDefault 85→76、pendingQueue 166→148 · 未合并未部署，字母兜底 70→61 为部署后预期、待公网回读；余 61 站为 B 类无本地文件待抓取' },
      { title: '图标抓取脚本加显式清单入口：队列外远端裸 favicon 大站可成批补抓（内部）', status: '进行中', scope: '内部', evidence: '分支 fix/icons-fetch-targets-1229 叠第五批 69a6b6ba · fetch-pending-icons 加 --targets 清单（同 URL 合并、seed 同 URL 自动同改）且回写只许覆盖缺失/远端裸 favicon，普通远程/本地 icon 预检 exit 2 不抓不写 · fixture 守卫先红 8 FAIL 后绿 harness 15/15，B 类批 1 共 16 站真实清单 dry-run 预检过、零请求；复核返修补预检 href 与清单 url 一致闸（防 id 写错回写别站图）、--targets 裸传报错不退化队列、seed 非远端裸跳过留痕，守卫对 bf7cfcac 先红（href 不一致旧码 exit 0）后绿、定向 vitest 13/13 · 未合并未部署，实抓待电脑侧分批跑' },
    ],
  },
  {
    date: '2026-12-28',
    entries: [
      { title: 'OpenSearch 地址栏搜索：浏览器可把 58q8 加为搜索引擎', status: '已上线', evidence: 'PR #1786 · 408248fc · 已上线 2026-12-28 部署 run 52285951059 · main 56b8d3bd · /opensearch.xml 公网回读 200' },
      { title: '站点图标补齐 5 站：字母兜底 151→146', status: '已上线', evidence: 'PR #1771 · f8b28ce2 · 已上线 2026-12-28 部署 run 52285951059 · main 56b8d3bd' },
      { title: '更新日记状态改实：A5 简报岛等条目按真实上线状态标注', status: '已上线', evidence: 'PR #1791 · 43e7d57e · 已上线 2026-12-28 部署 run 52285951059 · main 56b8d3bd' },
      { title: '今日简报岛 A5：首页简报入口（默认收起，展开看热榜/追剧/收藏健康）', status: '已上线', evidence: 'PR #1711 · 已上线 2026-12-28 部署 run 52241640295 · main 013d99f7' },
      { title: '慢站止血：向量化模型不可用时自动熔断，不再反复重试拖慢全站', status: '已上线', evidence: 'PR #1784 · a7b91ddaa3 · 已上线 2026-12-28 部署 run 52241640295 · main 013d99f7', scope: '内部' },
      { title: '部署门禁语法修复：补守卫缺失闭合括号，解 TS1005 拦部署', status: '已上线', evidence: 'PR #1785 · f81926f187 · 已上线 2026-12-28 部署 run 52241640295 · main 013d99f7', scope: '内部' },
    ],
  },
  {
    date: '2026-12-27',
    entries: [
      { title: '命令面板直达与 PWA 主页引导、llms.txt', status: '已上线', evidence: 'PR #1699 · d59660d5 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '站点列表页瘦身：数据裁剪与缓存，公网回读 333,901B', status: '已上线', evidence: 'PR #1751 · ca6cc08b · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: 'sitemap last-good 宽限，生成失败不丢收录入口', status: '已上线', evidence: 'PR #1700 · 4aa953e2 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec', scope: '内部' },
      { title: 'CI 基线与死链清理', status: '已上线', evidence: 'PR #1717 · 7db9d2f0 · PR #1718 · e3536679 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec', scope: '内部' },
      { title: '合并批配套修复 #1720', status: '已上线', evidence: 'PR #1720 · 2e118023 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec', scope: '内部' },
      { title: '整批部署上线：58 个提交增量部署，首页任务胶囊、详情 slug、sitemap 分片、子站入口、备案号公网回读可见', status: '已上线', evidence: 'Deploy run 51972384524 · fc9b51f4ee · health sha fc9b51f4' },
      { title: '站点图标本地化：17 站外链图标回指本地品牌图标库', status: '已上线', evidence: 'PR #1740 · 86e7cb03 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '搜索纠错收紧：过度纠错与弱命中双重门控，减少搜 A 出 B', status: '已上线', evidence: 'PR #1741 · ddf4402a · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '双 h1 收敛：收藏、相似站点与登录页恰一个主标题', status: '已上线', evidence: 'PR #1736 · 18e0f594 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec · 首页公网回读单 h1' },
      { title: '首页详情链接直达 slug，不再绕旧地址跳转', status: '已上线', evidence: 'PR #1737 · 78c2af97 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '/signin 与 /sign-in 别名 308 跳登录页', status: '已上线', evidence: 'PR #1735 · 3d7fe730 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec · 公网回读 /signin 308' },
      { title: 'auth 别名路由复核通过，待合并部署', status: '进行中', evidence: 'auth-alias@6e606f9a · VERIFIED 未合并未部署' },
      { title: '/videos 首屏瘦身，分页提示按总数口径', status: '已上线', evidence: 'PR #1738 · 9847e51e · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '生产内存预算收紧，缓解小内存服务器压力（compose 落位待服务器侧手工）', status: '已上线', evidence: 'PR #1691 · fb2d749c · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec', scope: '内部' },
      { title: '候选清单对比导出', status: '已上线', evidence: 'PR #1754 · 6c2bb8a8 · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec' },
      { title: '生产凌晨内存压力尖峰致严重变慢后自愈，根治待内存预算合并', status: '进行中', evidence: '04:43-05:31 多轮超时后 health ok sha fc9b51f4 · 未重启未改生产', scope: '内部' },
    ],
  },
  {
    date: '2026-12-26',
    entries: [
      { title: '图标待补抓取管线：无真实图标站点自动排队补抓', status: '已上线', evidence: 'PR #1708 · e5db4f4438', scope: '内部' },
      { title: '镜像对齐三处漂移：CSP 域名、页面 hreflang/品牌、存储请求超时', status: '已上线', evidence: 'PR #1707 · cbe6839d02', scope: '内部' },
      { title: 'feed 可观测：失败分类、降级结构化日志与 videos last-good 兜底', status: '已上线', evidence: 'PR #1706 · 7461c410aa', scope: '内部' },
      { title: '目录卡片详情链走 slug，SearchableSite 投影补 slug', status: '已上线', evidence: 'PR #1705 · de0c36b78d' },
      { title: '零结果多引擎残余三项：隐私近场提示、无障碍标签、Spotlight 触控高度', status: '已上线', evidence: 'PR #1704 · b6e9708b14' },
      { title: 'changelog robots 守卫锚点改钉 DISALLOW 常量', status: '已上线', evidence: 'PR #1703 · 473772a30e', scope: '内部' },
      { title: '书签导入 href 实体解码，多参数链接不再损坏', status: '已上线', evidence: 'PR #1702 · aafb380a5f' },
      { title: '书签 HTML 导入解实体，自家导出再导入不再损坏多参数 URL', status: '已上线', evidence: 'PR #1694 · 1427f72585' },
      { title: '首页任务胶囊局部重构：说任务直达入口，旧分类降二级保留', status: '已上线', evidence: 'PR #1666 · ad6315c944' },
      { title: '任务智能 2.0 A1：一句话任务入口与场景绑定', status: '已上线', evidence: 'PR #1663 · 42f68e6cd9' },
      { title: '迁移 manifest 解锁，解除部署生成物阻塞', status: '已上线', evidence: 'PR #1664 · 5e004a5158', scope: '内部' },
      { title: 'sitemap 来源收敛与 /en 语言标注修复', status: '已上线', evidence: 'PR #1665 · 389ae9ae0a' },
      { title: '守卫脚本顺序白名单锚定，封五类误放行', status: '已上线', evidence: 'PR #1693 · 6e1203f8aa30', scope: '内部' },
      { title: '生产降级恢复：补齐缺失迁移文件，首页完整页与备案号公网回读可见（整批新功能 12-27 已随 fc9b51f4 部署）', status: '已上线', evidence: '公网回读 1,133,251B · health sha 7ba899c0' },
      { title: '今日简报岛 A5 合流最新 main 解冲突（保守默认收起不变），已上线', status: '已上线', evidence: 'PR #1711 · 已合并 main 486dbf6e · 已上线 2026-12-28 部署 run 52241640295 · main 013d99f7' },
      { title: '生产慢止血：AI 爬虫与伪装浏览器集群限速，负载回落中', status: '进行中', evidence: 'iptables 临时规则 · 未持久化', scope: '内部' },
      { title: '生产内存预算修复（api/web 堆与 SQLite 缓存档位）', status: '已上线', evidence: 'PR #1691 · fb2d749c · 已上线 2026-12-27 21:57 部署 run 52115931118 · main 1ef2bcec', scope: '内部' },
      { title: '登录页 SSR 静态壳修复，消除 auth 四页空壳', status: '已上线', evidence: 'PR #1696 · ec9da76ed7' },
      { title: '同类推荐池收窄、slug 防抢占、简报缺期自愈、首页 RSC 瘦身四项复核通过待合并', status: '进行中', evidence: 'PR #1684/#1686/#1685/#1681 · 未合并未部署' },
      { title: '登录跳转、个人起始页、/sites 瘦身、研究入库闸门待合并', status: '进行中', evidence: 'PR #1678/#1670/#1680/#1667 · 未合并未部署' },
      { title: 'CSP 改 hash + 首页 15 秒微缓存真栈补证返修中', status: '进行中', evidence: 'feat/csp-hash-microcache-1226 · 未合并未部署' },
      { title: '决策对比台、命令面板 PWA、今日简报岛、集成拆分补证返修中', status: '进行中', evidence: 'A4/A6/A5/int11 · 未合并未部署' },
      { title: '千问/Gemini 站点数据多批审核通过，待去重抽检后入库', status: '进行中', evidence: 'expand 851-925 · 未入库未上线', scope: '内部' },
      { title: 'Product Hunt 12-26 16:01 上线，Maker 首评已发布', status: '已上线', evidence: 'producthunt.com/products/58q8 · comment 6198821', scope: '内部' },
      { title: 'TinyLaunch 免费发布已提交待人工复核', status: '进行中', evidence: 'tinylaunch.com/launch/44714-58q8', scope: '内部' },
    ],
  },
  {
    date: '2026-12-25',
    entries: [
      { title: '更新日记丰富排版上线：统计卡、里程碑、时间线、标签与筛选搜索，全量历史展示', status: '已上线', evidence: '公网回读 6878 条 · health sha 7ba899c0' },
      { title: 'SEO sitemap 核心分片缓存与百度自动推送闸门', status: '已上线', evidence: 'PR #1656 · 84b12faf7b · PR #1662 · 31bb3a231d' },
      { title: '详情页 slug 化、sitemap 分片、lastmod/description、robots、/en JSON-LD、分面防御整批', status: '已上线', evidence: 'PR #1476/#1547/#1550/#1551/#1558/#1559/#1516-#1520 · Deploy fc9b51f4ee' },
      { title: 'logo 高清成套包产出（图案不变，多平台尺寸），待确认后替换线上', status: '进行中', evidence: 'logo-hd-1225 · 线上未替换', scope: '内部' },
      { title: '全球宣传多渠道发布：DEV、Medium、Hashnode、WordPress、Blogger 干货文上线', status: '已上线', evidence: 'promo-1225/REGISTRY.md · sha256 bcd8c8615', scope: '内部' },
      { title: 'CSP 改 hash 开首页微缓存方案点选，实施补证中', status: '进行中', evidence: '2026-12-25 22:41 点选', scope: '内部' },
    ],
  },
  {
    date: '2026-12-24',
    entries: [
      { title: '点击访问不再顶 updated_at，避免 sitemap 虚假新鲜', status: '进行中', evidence: '分支 fix/bumpvisit-updated-at-1224 · af65fae222 · 已推未合并' },
      { title: '搜索页详情链测试断言 slug 化修复（内部）', status: '已上线', evidence: 'PR #1516 · fc3872ae60' , scope: '内部' },
      { title: '搜索分面参数白名单：未知轴/捏造值不进过滤', status: '已上线', evidence: 'PR #1517 · fc511e3863' },
      { title: '搜索未知参数空态+匿名缓存短路，抗分面爬取洪峰', status: '已上线', evidence: 'PR #1518 · 6570892fa3' },
      { title: '搜索 API facets 白名单过滤', status: '已上线', evidence: 'PR #1520 · b01a70f928' },
      { title: '国内榜单补录提权，新增 13 站（1636→1649）', status: '已上线', evidence: 'PR #1522 · f6fa42ae86' },
      { title: '详情链与站点卡测试断言终局复核 168 项通过并合入（内部）', status: '已上线', evidence: 'PR #1529 · a1ad1bcb9f · PR #1531 · 369f69f927' , scope: '内部' },
      { title: '首页瘦身与匿名缓存开发完成（序列化 -95.4%），已推分支审核中未合并', status: '进行中', evidence: 'feat/home-cache-slim-1224@41bccaf7e9' },
      { title: '双风格补证清单与终审准备，已推分支未建 PR', status: '进行中', evidence: 'feat/dual-style-port-1224@67e8ffd7a8' , scope: '内部' },
      { title: 'Web 内存泄漏修复开发完成，已推分支未合并', status: '进行中', evidence: 'fix/web-memory-leak-1224@88f7eb44b4' },
      { title: '详情子站九类分类与悬停说明开发完成（谷歌 88/百度 13），已推分支未合并', status: '进行中', evidence: 'feat/detail-sublinks-category-hover-1224@cd8345d3b5' },
      { title: '插件徽标公开 URL 修复合入，修生产裂图与死链', status: '已上线', evidence: 'PR #1462 · 5cd415dbfb' },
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
      { title: '页脚工信部备案号默认值与备案链接', status: '已上线', evidence: 'PR #1477 · 6219f5aa71' },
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
      { title: '主 sitemap 补真实 lastmod（1636 条缺口分类处置）', status: '已上线', evidence: 'Deploy #340 · 7ded3c97 · PR #1374 · f72150f8' },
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
