# 每小时维护 2026-12-21 23:28 CST 周期——线上资源交付面深查（#844）

SEO/流量第一优先。切片区别于今日已做的 sitemap 质量（21:28）、P0 承接页（21:47）、
软 404/重定向（22:17）、/site 详情样本（22:28）、顶层枢纽页（22:47）、
非 /site 详情族（23:17）索引面：本轮查资源交付面——压缩协商、静态缓存头、
资产数/体积、feed/manifest/robots 口径。认领评论 7917300917。
采集时间 2026-12-21 23:28–23:35 CST，单次 curl 实测，流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 263（draft 10）、
  open issue 4、dependabot 0、CodeQL 11、runner 4/4 online。
- #1019 仍 open、mergeable clean，居验收队首，未合入。
- main 最近运行：video-harvest failure（15:22Z，CRON_SECRET 不一致已知用户项）、
  health-probe failure（已知采集新鲜度闸）、CodeQL success、IndexNow success
  （0 提交已知，待用户配 secret）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（/api/health build sha）；
  apex 301→www；health/hub 200。

## 资源交付面结果

| 项 | 实测 | 判定 |
| --- | --- | --- |
| 首页 HTML | identity 813,911B，gzip 158,816B（-80.5%），TTFB 约 1.45–1.58s | 载荷已有在途单 |
| 压缩协商 | `gzip, deflate, br`→gzip；仅 `br`→identity 无编码 | 已知：服务器 nginx 无 Brotli 模块（main `scripts/precompress-static.mjs` 注释明载），main 已备 gzip level 9 预压缩 + `gzip_static` 方案，待部署与 nginx 用户步；真实浏览器均带 gzip，不裸奔 |
| 静态资产 | HTML 引 38 个唯一 `/_next/static`（36 JS + 2 CSS），gzip 合计 592,432B，38/38 为 200；最大单文件 73,487B JS、CSS 56,756B | 无 404 资产 |
| 静态缓存头 | `Cache-Control: public, max-age=31536000, immutable` + ETag | 正确 |
| 首页缓存头 | `private, no-cache, no-store`，`X-Cache: MISS` | 动态页口径，TTFB 成本在服务端渲染，部署后复测 |
| /feed.xml | 200，50 条 item，lastBuildDate 为当日 15:31 GMT，channel link www 口径 | 健康 |
| /manifest.webmanifest | 200，192/512/maskable 图标齐，4 个 shortcuts，lang zh-CN | 健康 |
| /robots.txt | 200，双 sitemap www 口径；仍 `Disallow: /search` | 旧部署口径，main 已改 noindex,follow，待部署生效（已知） |
| /llms.txt | 200，1,608B | 已知，#860 待用户一句话裁决 |
| 图片 | 首页 32 个 img 全 `loading="lazy"`，无 fetchpriority=high | 无 LCP 图抢占问题观察项 |
| preconnect | 首页无 preconnect/dns-prefetch；线上首页实际未加载 gtag（0 处） | 不加：无第三方首屏请求时 preconnect 反而浪费连接，已核实不误报为漏项 |

## 结论

无未覆盖高置信漏网项，不新开重复代码单。本轮唯一可量化增益（Brotli 或
gzip_static 预压缩）已在 main 备好，卡点仍是部署解锁 + nginx 配置（用户项），
与 #844 既有解锁清单一致。成品度攻坚本轮以资源交付面深查充当（性能边界/契约核对），
未发现可独立落地的非成品功能修复点，不凑单。

## 用户项（不变）

#1019 逐单验收（队首）；P0-CD-0 生产只读取证回传与迁移台账 CSV；部署三门解锁
与服务器重部署（含 nginx `gzip_static on;`）；CRON_SECRET 对齐；IndexNow secret；
站长平台验证与 sitemap 提交；llms.txt #860 裁决。

## 下一轮

继续 SEO 第一优先：部署未解锁前轮换未覆盖面深查；main 移动或 #1019 合入后
优先复测 regen job 与验收队首。
