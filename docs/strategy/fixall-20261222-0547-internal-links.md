# fixall 2026-12-22 05:47 周期：内链健康面深查 + /brief 站内搜 nofollow 修复

SEO/流量第一优先（Issue #844 认领 comment 7927718258）。近轮已深查图片面（#1211）、
安全响应头（#1213）、title/description/H1（#1215）；本轮补内链面：内链目标状态、
http 混合内容、空锚文本、lang/viewport，线上五页实测 × main 代码对照。

## 实测状态（2026-12-22 05:47–06:05 CST）

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 290、open issue 4、
  dependabot open 0、runner 4/4 online idle。
- #1019 仍 open/clean 居验收队首（CI/gate 类不进自动合并）；#1109 open/blocked
  （促销价 2026-12-23 起 stale，宜 12-23 前验收）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，
  www 首页 200，/api/health ok。流量/收录无数据源，标无，不编造。

## 线上五页内链实测（旧部署 b3c421dc，HTML 全量解析）

| 页面 | HTML 字节 | a 标签 | 内链 | http 外链 | 空文本锚 |
|---|---|---|---|---|---|
| / | 737,600 | 313 | 281 | 0 | 5 |
| /marketplace | 1,416,876 | 112 | 111 | 0 | 0 |
| /hot | 503,676 | 81 | 49 | 0 | 0 |
| /brief | 902,592 | 519 | 248 | 0 | 4（复测 0，见下） |
| /search | 83,939 | 58 | 57 | 0 | 0 |

- lang 五页均 `zh-CN`；viewport 均 `width=device-width, initial-scale=1,
  maximum-scale=5, viewport-fit=cover`（maximum-scale=5 不锁缩放，无障碍合规）。
  main 对照：`apps/web-overlay/src/app/layout.tsx` html lang="zh-CN"、viewport
  导出一致。
- 空文本锚逐个核上下文后均合规：首页 5 个（/me、/me/settings、/hot、
  /graph?category=×2）全部带 aria-label；/brief 首测 4 个为解析截断，
  复测 519 个 a 标签空文本 0。不是漏网项。
- 内链目标抽样：五页唯一内链目标 565 个，抽样 467 个 GET（8 并发）：
  200 共 295、429 共 135、读超时 37、404 共 0。429 全部为
  `/search?q=<新闻标题>`（含 8 个 f_*=__missing 筛选链接），即批量抓取
  触发 /search 限流；超时集中 /tags/*、/similar/*、/site/*，为并发压测下
  旧部署响应慢，非死链证据（无一返回 404/410）。内链无死链漏网。

## 真漏网与修复：/brief 站内搜链接烧抓取预算

- 线上 /brief 一页 519 个 a 标签中 205 个为 `/search?q=<新闻标题>` 唯一 URL
  （每行「站内搜」按钮一个）。/search 口径 noindex,follow：follow 会让
  爬虫逐个抓取 200+ 个无收录价值的搜索结果页，烧抓取预算，且实测触发
  /search 429 限流——爬虫视角即大量 429，对抓取配额与站点质量信号均不利。
- main 代码同形态：`apps/web-overlay/src/app/brief/page.tsx` HotRow 站内搜
  `<Link>` 无 rel。修复：加 `rel="nofollow"`（源码注释写明实测依据），
  href/aria-label/可见「站内搜」文字/44×44 可点目标一字不改，用户点击
  行为不变；标题外链仍 `noopener noreferrer` 直达原平台。
- 新增守卫 `apps/web-overlay/test/brief-search-link-nofollow-guard.test.ts`
  （3 断言：nofollow+href、用户面不变、标题外链不误伤），模式照
  brief-hotrow-target-guard。本地验证：断言等价 node 脚本 4/4 true；
  esbuild 解析 page.tsx PARSE_OK。vitest 正式运行待 CI vendor 后
  （本地 worktree 无 node_modules、include 只收 apps/web/test 镜像，
  如实标注，不冒充本地全绿）。

## 登记项（不本轮改）

- HTML 体积：/marketplace 1.42MB、/brief 0.90MB、首页 0.74MB（未压缩
  字节，传输有压缩）。性能面近轮已查传输层；体积构成（RSC payload 占比）
  待部署后以 main 构建复测，旧部署数字不直接驱动改代码。
- /search 限流阈值与爬虫友好度（429 是否带 Retry-After）未测：本轮抓取
  已触发限流，不再加压；部署后复测。

## 纪律标注

- 未合并等用户逐单验收；CI 未终局不冒充通过；不自动合并、不直推 main。
- 生成物三件套：本单新增 docs 报告 + overlay 代码/测试，生成物同步以
  CI check:generated 结果为准（如实标注，未本地重生成）。
- 瓶颈不变：验收（#1019 队首）→ 部署解锁（P0-CD-0/迁移 CSV/三门）→
  收录数据回路。用户项：#1019→#1109 验收、CRON_SECRET 对齐、IndexNow/GA、
  llms.txt #860 裁决。
