# fixall 2026-12-22 04:47 周期：图片 SEO 与 CLS 面深查

SEO/流量第一优先（Issue #844 认领 comment 7926178584）。近轮已深查 meta/canonical、OG/JSON-LD、robots/sitemap、参数 canonical、站长验证/IndexNow、性能传输、线上独有路由；本轮补图片面：alt 覆盖、width/height 尺寸属性、loading/fetchpriority 分布、og:image 尺寸，线上五页实测 × main 代码对照。

## 实测状态（2026-12-22 04:47–04:56 CST）

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 285（search 口径）、open issue 4、CodeQL open 11、dependabot open 0、runner 4/4 online。
- #1019 仍 open/clean 未合入（队首，CI/gate 类不进自动合并）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www；www 首页 200 / 813,911B / TTFB 1.85s；/api/health ok；/api/hub/sites 200 / 112,541B。
- 流量/收录无数据源，标无，不编造。

## 线上五页图片实测（旧部署 b3c421dc，curl 全量 HTML 解析）

| 页面 | img 数 | alt 为空 | 无 width/height | lazy | og:image 尺寸 |
|---|---|---|---|---|---|
| / | 32 | 24 | 0 | 32 | 1200×630 |
| /site/a50eb973-…（详情） | 8 | 0 | 1（截图） | 6（图标+截图 eager） | 1200×630（动态 opengraph-image） |
| /marketplace | 175 | 0 | 0 | 175 | 1200×630 |
| /hot | 0 | – | – | – | 1200×630 |
| /brief | 0 | – | – | – | 1200×630 |

逐项核上下文后的判定（不把合规写法误报为缺陷）：

1. 首页 24 个 alt="" 不是漏写：均为卡片 40×40 品牌图标，父级 `aria-hidden="true"`、同卡有站点名文字链接与 sr-only「访问 X」；装饰图空 alt 是无障碍正确写法。其余图标 alt 为「X 图标」。
2. 详情截图 img 无 width/height 不是 CLS 风险：父 figure 为 `aspect-[16/10] max-h-[240px]` 定比容器，img `absolute inset-0` 填满，加载前后占位不变。截图 alt「Facebook 界面截图」、eager + fetchPriority=high + preload 三件齐（LCP 候选处理完整）。
3. 全部 img 有 decoding="async"；非首屏图标 lazy + fetchPriority=low；srcset 全站 0——图标为固定小尺寸（24/40px）品牌图，无响应式多尺寸需求，不构成缺陷。
4. og:image 五页均带 1200×630 尺寸 meta，详情页为动态 opengraph-image。

## main 代码对照（a231a70d）

- `apps/web-overlay/src/components/site-favicon.tsx`：唯一图标 img 出口，alt=`${displayTitle} 图标`、width/height 24、eager 时 loading=eager+fetchPriority=high、否则 lazy+low——与线上行为一致，口径已收口单组件。
- `apps/web-overlay/src/components/site-screenshot.tsx`：figure `aspect-[16/10] max-h-[320px]`、img alt=`${title} 界面截图`、loading="lazy"。与线上差异两处（均为部署后才可见）：截图由 eager+preload 变 lazy、无 fetchPriority。截图槽在详情页位置靠上，若为 LCP 候选，lazy 可能拖慢 LCP；但 main 截图资产改为站内静态图且多数站点暂无截图走占位，实际影响取决于截图回填率与槽位在首屏的占比——无部署后实测数据前不预先改代码，登记为部署后复测项（LCP 元素归属 + 截图槽是否首屏）。
- code search：`<img` 77 处含文档/测试；`fetchPriority` 生产代码仅 site-favicon 与 home-drama-cinema 两组件，图片优先级口径集中、无散落漏网。

## 结论

- 图片 SEO/CLS 面无可直接修的漏网项：alt、尺寸、lazy/eager、fetchpriority、og:image 尺寸五项线上与 main 均已收口。本轮不凑代码改动。
- 唯一登记项（部署门控）：重部署后复测详情页 LCP 元素；若截图槽为 LCP 且有真图，main 的 lazy 需改 eager+fetchPriority=high（对齐线上旧部署做法）。在此之前不预改。
- 瓶颈不变：验收（#1019 队首）→ 部署解锁（P0-CD-0/迁移 CSV/三门）→ 收录数据回路。图片面已饱和，后续周期勿重复深查本面。

## 纪律标注

- 纯 docs 单；生成物三件套未重生成（未改生成物源，如实标注）。
- 未合并等用户逐单验收；CI 未终局不冒充通过；不自动合并、不直推 main。
