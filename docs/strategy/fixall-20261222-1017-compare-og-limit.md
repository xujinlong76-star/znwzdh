# fixall 2026-12-22 10:17 周期报告

## 实测状态（10:17–10:22 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 314、open issue 4、draft 10、dependabot 0、CodeQL 11、runner 4/4 online。
- 线上 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（与 main 分叉旧部署）；apex 301→www、www 首页/health/hub 200。流量无数据源，标无。
- main check-runs：success 10 / failure 38 / skipped 2 / cancelled 1（存量红，含 harvest/probe 因 CRON_SECRET 不一致等用户项；不算通过）。
- #1019 open、mergeable clean、24 success + 1 skipped，未合并等用户验收（CI/门禁类，不进自动合并）；#1109 blocked。
- 上轮候选 /drama、/weather 缺 canonical：已有 #866 覆盖且已解锁到当前 main（head `81e91ad1`，CI 红与 main 存量红同集），不重复开单。

## 本周期两切片（双线只读扫描各命中 1 个高置信度缺陷，均亲验、无在途 PR 覆盖）
1. **SEO：/compare 缺 og:url**（SEO 第一优先）：`apps/web-overlay/src/app/compare/layout.tsx` 静态 metadata 有 canonical/noindex 但无 pageShareMetadata/openGraph，整块继承根布局 OG——分享卡 og:url 缺失、og:title 落全站口径；同族 noindex 页已由 #909/#914/#916/#917/#918/#920 覆盖，唯 compare 漏网。修复：改 async generateMetadata 经 pageShareMetadata 工厂产出（url/title/description），og-metadata 守卫 MIGRATED 清单加 compare/layout.tsx。
2. **API：小数 limit/offset 直达 SQL 500**：sites health-history（公开端点）、trash、me/activity、site-reports 四处 `Math.min(Math.max(Number(x)||d,1),max)` 不取整，`?limit=30.5` 绑进 SQL LIMIT 在 SQLite 抛 datatype mismatch → 500；site-reports offset 另无上界（1e21 进 OFFSET）。仓内已有 `parseIntParam`（shared.ts，有限性+取整+钳位）统一口径，四处接上（offset 上界 100_000 与 parsePagination 同口径）。回归测试：health-history 小数/Infinity/负数/非数字 limit 均 200、2.5 取整回 2 条。

## 本地验证
- `pnpm install --frozen-lockfile` 后 vitest：site-health-history 5/5；og-metadata + canonical-coverage + site-reports + favorites-trash 51/51（overlay 经 mirror:web 生成镜像后跑）。
- 生成物三件套重生成并核一致性（见 PR diff）。

## 队列与用户项（不变）
- PR 默认不自动合并等逐单验收；部署三门、CRON_SECRET 对齐、P0-CD-0 取证、生产台账 CSV、站长验证/sitemap 提交、llms.txt 裁决均为用户项，只登记不代做。
- 下周期候选：crawl-operations 裸 JSON.parse 脏行整表 500（admin 面，risks_json/metrics_json 四处无 try/catch，与同文件 evidence 解析口径不一致）；offset 无上界其余三处（me visits/notifications、videos DB 路径 zod 无 max）；/similar/[domain] canonical 未归一化（中置信度，待实测变体命中）。
