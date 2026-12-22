# 每小时维护 2026-12-22 00:28 CST 周期——线上图片 SEO/CLS 面深查（#844）

SEO/流量第一优先。切片区别于 23:28 资源交付（仅查 loading=lazy）、23:47 出站
rel、00:17 语言信号：本轮查图片面——alt 质量、width/height 尺寸属性、
srcset/sizes、格式与实际体积、fetchpriority。认领评论 7919125010。
采集时间 2026-12-22 00:28–00:40 CST，curl 实测线上旧部署，流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 268、
  open issue 4；dependabot PR 4（#1135 next 16.5.3、#1136 typescript 7.1.2、
  #1137 tooling 组、#1138 everything-else 组 29 更新，均 blocked 非 dirty）；
  CodeQL open 11；runner 4/4 online 空闲。
- #1019 仍 open、mergeable_state=clean，居验收队首未合入；#1097/#831/#1092/
  #1109 均 blocked。main 最近运行：video-harvest failure（CRON_SECRET 不一致
  已知用户项）、health-probe failure（采集新鲜度闸已知）、CodeQL success、
  IndexNow success（0 提交已知，待用户配 secret）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（/api/health build sha）；
  apex 301→www；www 首页 200/813,911B/TTFB 1.48s，/api/health 200，
  /api/hub/sites 200/112,541B。main 与线上分叉未裁决，禁止互覆。

## 图片面结果（首页 / /similar / /site 详情样本 Facebook）

| 项 | 实测 | 判定 |
| --- | --- | --- |
| 首页 img | 32 个，32/32 有 alt 属性、width+height、loading=lazy、decoding=async | 尺寸齐全，无 CLS 隐患 |
| 首页空 alt | 24/32 alt=""，均为文字链接旁 40px 装饰图标（相邻可见站名链接） | 正确口径：装饰图空 alt 避免读屏/索引重复，不改 |
| 首页非空 alt | 8 个互异（品牌 Logo +「站名 图标」格式） | 健康，无关键词堆砌 |
| 详情页 img | 8 个，8/8 alt 非空互异；图标 24×24 + lazy + fetchPriority=low | 健康 |
| 详情截图 | thum.io 外部截图 alt=「Facebook 界面截图」、loading=eager、fetchPriority=high、absolute inset-0 填满定比容器（无 width/height 属性但容器定比） | LCP 图优先加载正确；无尺寸属性不构成 CLS（绝对定位） |
| srcset/sizes | 三页均 0，next/image 0，picture 0 | 固定尺寸图标场景不需要响应式 srcset，不误报 |
| 图标体积 | 首页 20 个 brand-icons PNG 抽 12 个：788B–4,719B，宽 40–128px（显示 40px） | 高清屏合理尺寸，单图均 <5KB；进一步压缩已有 #1155 在途 |
| 格式 | 首页 PNG 26 + SVG 6；无 WebP/AVIF | 图标小体积下收益可忽略，不开单 |

## 结论

无未覆盖高置信漏网项，不新开重复代码单。图片面口径（装饰空 alt、尺寸属性、
LCP 截图 eager+high、图标 lazy+low）与 SEO/无障碍最佳实践一致。成品度攻坚
本轮以图片面深查充当（性能/契约核对），未发现可独立落地的非成品功能修复点，
不凑单。瓶颈仍在验收→部署→收录回路，SEO 代码面饱和。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；#1109
宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与迁移台账 CSV；
部署三门解锁与服务器重部署；CRON_SECRET 对齐；IndexNow secret；AUTH_SECRET
轮换；站长平台验证与 sitemap 提交；llms.txt #860 裁决。

## 下一轮

继续 SEO 第一优先轮换未覆盖面；main 移动或 #1019 合入后优先复测 regen job
与验收队首，滚动解锁新 dirty。

八态：研究/方案完成（图片面实测）；开发无新代码（审计型周期，如实标注）；
测试以 curl/API 实测替代，skipped 不算通过；已创建 PR（本单，纯 md 1 文件，
预期门禁接线+CI 整体红为机制性继承红，CI 未终局不冒充通过）；独立复核即
本轮工作；用户验收待。
