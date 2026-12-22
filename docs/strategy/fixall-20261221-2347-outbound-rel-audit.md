# fixall 2026-12-21 23:47 周期：线上出站外链 rel 属性面深查

SEO/流量第一优先（Issue #844 认领评论 7917822089）。区别于今日已做的 sitemap、P0 承接页索引、软 404/重定向、顶层枢纽页、非 /site 详情族、资源交付面；本轮查出站外链 `rel` 口径（SEO 权重传递 + opener 安全），与 main 代码口径及在途 PR 覆盖对照。

## 实测状态（2026-12-21 23:47–23:56 CST）

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 266、issue 4、draft 10、dependabot 0、CodeQL 11、runner 4/4 online。
- #1019 open/clean，head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`，24 success + 1 skipped，仍居验收队首未合并。
- 线上旧部署 `b3c421dc`（与 main 分叉，禁止互覆）；apex 301→www，www 首页 200，`/api/health`、`/api/hub/sites?limit=1` 均 200。
- main HEAD 检查含多条 failure（harvest/probe/CI 整体等，含定时与继承红），skipped/queued 不算通过；本轮未逐条重归因（今日 19:47/20:47 周期已全覆盖核查）。
- 流量/收录无数据源，标无，不编造。

## 线上样本（8 页，真实 `<a href>`，不计 RSC payload）

| 页面 | 总链接 | 站外 | 站外 rel 分布 | `_blank` 缺 noopener | `http://` 外链 |
|---|---:|---:|---|---:|---:|
| `/` | 313 | 31 | nofollow 组 24；无 nofollow 组 7 | 0 | 0 |
| `/topic/cn-direct-ai`（P0 国内直连） | 267 | 60 | 无 nofollow 组 60（全 dofollow） | 0 | 0 |
| `/tags`、`/category`、`/scenes` | 813/56/42 | 0 | —（纯内链） | 0 | 0 |
| `/site/nav-38116079bb94` | 39 | 8 | nofollow 组 8 | 0 | 0 |
| `/similar/cursor.com` | 87 | 17 | nofollow 组 17 | 0 | 0 |
| `/collections/agentic-ai` | 64 | 13 | nofollow 组 12；仅 `noreferrer` 1 | 1 | 0 |

合计站外 129 条：`noopener noreferrer` 67（51.9%）、`nofollow noopener noreferrer` 61（47.3%）、仅 `noreferrer` 1；`sponsored` 0、`ugc` 0、无 rel 0、明文 http 0。站外域名以 `github.com` 52 条（40.3%）居首。

异常样例：

1. 同 URL 不同 rel：首页 `https://adbuddy.qq.com/` 与 `https://www.cloudflare.com/products/pages/` 各出现两种 rel；`https://www.workbuddy.cn/`、`https://marvis.qq.com/` 首页 nofollow、P0 页 dofollow。
2. 唯一缺 noopener：`/collections/agentic-ai` 纠错链接（GitHub issues/new）`rel="noreferrer"` + `target="_blank"`；现代浏览器 noreferrer 隐含 noopener，风险低，属口径不齐。
3. 附带观察：P0「国内直连」页 60 条外链中 `github.com` 占 29 条，另含非国内直连域名，主题贴合度待 SEO 线在承接页验收时复核（承接页正单为 #854/#871 的 `/cn-direct`，见下）。

## main 代码口径（ref = main SHA，contents API 直读）

- 唯一口径函数 `externalLinkRelAttr`（`apps/web-overlay/src/lib/site-settings.ts`）：设置值显式 `dofollow` 才传权重，其余一切（含缺省/脏值）收敛 `nofollow noopener noreferrer`；noopener/noreferrer 任何档位不省。
- 统一组件 `SiteOutboundLink`（`apps/web-overlay/src/components/site-outbound-link.tsx`）默认 `rel="noopener noreferrer"`、`target="_blank"`，href 经 `safeHref` 清洗。
- 守卫测试 `apps/web-overlay/test/site-outbound-rel-guard.test.ts`（W494）断言组件默认值、全部调用点字面量 rel 保留 opener 保护、`externalLinkRelAttr` 各档位含双保护词、详情页跳转三件套。
- code search 计数（触发搜索限流前取得，403 后按硬停未重试）：`noopener` 105 文件、`noreferrer` 111、`nofollow` 33（源码 21）、`sponsored` 5 且源码 0（仅 docs 提及）。`_blank` 全量差集未验证，不下断言。
- 12 个源码文件只有 `noreferrer` 无 `noopener`（含 `collections/[slug]/collection-detail-view.tsx`，与线上唯一缺口同源）；2 个文件只有 `noopener` 无 `noreferrer`。裸 `<a target="_blank">` 不在 W494 守卫扫描面内。

## 定性与价值门

- 安全面干净：无明文外链、无无 rel 外链、noopener 128/129。不是安全事件。
- nofollow 分裂的主因是部署分叉而非 main 缺陷：线上 P0 页 `/topic/cn-direct-ai` 路由在 main 树中不存在（recursive tree 12,507 条无 topic 路由），属旧部署独有面；main 侧承接页为在途 #854/#871 的 `/cn-direct`，其 rel 应在验收时按 `externalLinkRelAttr` 唯一口径核对。首页两种 rel 并存同理，待部署对齐后复测，不在旧部署面上开修复单。
- `sponsored` 代码零覆盖与既定「赞助暂不收费、不卖排名」一致，现阶段是潜在缺口非违规；一旦上付费/联盟位，必须先补 `rel="sponsored"` 渲染路径再上线该位置。此为前置条件登记，不新开代码单。
- 在途 PR 无一单在做外链 rel（noopener/noreferrer/nofollow 标题正文搜索均为 0；`sponsored` 仅 #1156 文档提及），无重复建设，也无现成单可并入。
- 结论：研究过门、开发不过门。本轮不开代码单；下述小切片停放台账，待验收队列消化或与相邻 web 改动同批时做，避免为单 token 口径再添一单进 266 队列。

## 停放切片（下一轮可直接认领）

1. 裸锚点守卫：扩展 W494 扫描面至 overlay src 全部 `target="_blank"` 裸 `<a>`，断言 rel 含 noopener 或 noreferrer；先跑出违规清单再修。
2. 12+2 文件 rel 口径统一为双保护词（与 `externalLinkRelAttr` 档位一致），其中 collections 纠错链接为线上实证样本。
3. 部署对齐后复测：首页/P0 承接页同 URL rel 一致性、`/cn-direct`（#854/#871 合入后）60 条级外链 nofollow 口径。

## 用户项（不变）

#1019 验收（队首 clean 全绿）；#1109 宜 12-23 前验收；#854/#871 裁决；P0-CD-0 生产只读取证与迁移台账 CSV 回传；部署解锁三门与生产基线裁决；CRON_SECRET 对齐、AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；llms.txt 保留/下线一句话裁决。本轮无新增用户项。

## 本轮产出

纯 md 报告 1 文件（本文件），未合并等用户逐单验收。预期门禁接线 + CI 整体 2 红为机制性继承红（20:47 机制结论），skipped 不算通过，CI 未终局不冒充通过。
