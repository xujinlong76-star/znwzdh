# fixall 2026-12-22 03:47 周期：性能传输面 + 结构化数据深查（SEO/流量第一优先，#844）

采集时间：2026-12-22 03:47–04:05 CST。线上为旧部署 b3c421dc（与 main 分叉，基线未裁决）；main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变。流量/收录无数据源，标无。

## 实测状态
- open PR 281、open issue 4（#844/#752/#720/#202）、CodeQL 11（error 3 / warning 8）、dependabot 0、runner 4/4 online idle。
- #1019 仍 open/clean 未合入（head 6d91ec28），regen 未触发。
- main 最近 workflow：health-probe / video-harvest / 响应式夜间验收 failure（已知 CRON_SECRET 不一致与采集新鲜度闸），CodeQL / IndexNow success（IndexNow 周提交 0 提交口径不变）。

## 切片结论：传输面健康，缺口全部部署/nginx 门控，main 侧无漏网可修项

### 压缩
- 首页 identity 813,911B；gzip 158,821B（-80.5%），Content-Encoding: gzip 正常。首次 gzip 请求曾回 0 字节体，重试正常，记为瞬时异常不作结论。
- Brotli 不支持：`Accept-Encoding: br` 回 identity 全量。nginx 侧无 brotli 模块属服务器配置，用户项（重部署时一并开 brotli 可再省约 15–20% 文本体积，估算非实测）。
- main `apps/web/next.config.js` 未设 `compress: false`，Next 默认压缩开启，与线上 gzip 口径一致。

### 缓存头
- HTML：`Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`——nonce CSP 按请求下发的动态化代价（next.config 注释已登记知晓）。首页 TTFB 三次实测 1.70 / 1.88 / 1.91s，总耗时约 2.5s（gzip 口径，本机出口单点，非用户侧指标）。
- main 首页已 Cache Components + cacheLife(stale 30 / revalidate 60 / expire 600)（`apps/web/src/app/page.tsx:320`），部署后 TTFB 预期改善，须部署后复测，不预先宣称。
- 静态资源健康：`/_next/static/*.css` gzip + `public, max-age=31536000, immutable`；`/brand-icons/*.png` max-age=2592000 immutable（main 口径为 max-age=2592000 + stale-while-revalidate=86400，线上多 immutable 为旧部署/nginx 差异，无害）；favicon.ico 长缓存；manifest.webmanifest / sw.js / feed.xml 缓存口径合理；robots.txt max-age=3600；sitemap.xml gzip + must-revalidate。

### 安全头附带核查
- 线上响应无 HSTS（仅 Alt-Svc: h3）。main 已修：生产构建默认下发 `Strict-Transport-Security: max-age=31536000; includeSubDomains`（next.config.js HSTS 节，2026-12-18 深测 N1），部署后生效；nginx 侧亦可补，用户项。
- 无 X-Powered-By（poweredByHeader: false 生效）；CSP enforce + nonce 在线。

### 结构化数据
- 首页 JSON-LD 在线：WebSite + SearchAction（EntryPoint）+ Organization。main 挂载点 `apps/web-overlay/src/components/json-ld.tsx` 经 `jsonLdScript()` 转义防 `</script>` 越狱，origin 为 null 时不渲染（宁缺勿错），口径健康。
- viewport 正常（maximum-scale=5，未禁缩放）；title 含「平替选型」词簇口径。

## 处置
- 本轮无代码修复：三项缺口（brotli / HSTS / HTML 动态化 TTFB）分别为 nginx 配置、已合入 main 待部署、已合入 main 待部署，重复开代码切片无增量。
- 生成物三件套未重生成（本轮仅新增 docs 报告；本地工作树触发执行风险检查，未在其中运行生成脚本，如实标注）。
- 用户项不变：#1019 合入方式拍板→regen+bypass、#1109 于 12-23 前验收、#854/#871 裁决、CRON_SECRET 对齐、P0-CD-0 + 迁移台账 CSV→基线裁决→重部署（部署时顺带开 nginx brotli + HSTS 复核）。
- 下周期建议：内链锚文本与孤儿页面（优先级 3 未覆盖面），或 P0 词簇主页面收录面复核。
