# fixall 2026-12-22 02:47 周期——分页/查询参数 canonical 与重复内容面深查（#844）

实测时间：2026-12-22 02:47–02:55 CST。main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；线上旧部署 `b3c421dc`（apex 301→www、www 首页 200）；open PR 278、open issue 4、CodeQL open 11、dependabot open 0、runner 4/4 online。流量无数据源，标无。

## 线上参数 URL 实测（curl，单次）

| URL | 状态 | canonical | robots meta |
| --- | --- | --- | --- |
| `/?utm_source=test` | 200 | `https://www.58q8.com`（参数剥离） | 无 |
| `/?page=2` | 200 | `https://www.58q8.com`（参数剥离） | 无 |
| `/tags?page=2` | 200 | `https://www.58q8.com/tags`（参数剥离） | 无 |
| `/search?q=ai` | 200 | `https://www.58q8.com/search` | `noindex, follow` |

线上 sitemap.xml：200 / 895,331B / 7,642 条 `<loc>`，带 `?` 参数的 loc 为 0。线上 robots.txt：Disallow `/admin`、`/api/`、`/s/`、`/search`、`/videos?*`，Sitemap 两条 www 口径。

## main 代码口径核对（apps/web-overlay，带 searchParams 的页面全覆盖）

- `/search`：`noindex,follow` + 自指 canonical 收敛 q/page/tag 变体；robots.ts 刻意不 Disallow 以便爬虫读到 noindex（线上 robots 仍 Disallow /search，为部署分叉，部署后自动对齐）。
- `/similar`：无 q 枢纽可索引 canonical 自指；带 q 一律 `noindex,follow` + canonical 归一 `/similar`。
- `/compare`：layout 统一 `noindex,follow` + canonical 收敛裸 `/compare`。
- `/hot`：canonical 固定 `/hot`，`?fq=/?tab=` 变体由 canonical 收敛，ItemList 只列默认视图。
- `/marketplace`：默认视图可索引；带 q/kind/非默认 sort/starred/shortlink=invalid 一律 `noindex,follow` + 归一化自指 canonical（默认 sort 不写回、starred 不进 canonical）。
- `/ask`、`/videos/player`：`noindex,follow`（/ask 无 canonical，noindex 已挡收录，不构成漏网）。
- `/submit`：canonical 固定 `/submit`，参数不分裂。
- 路径分页 `/sites/p/[n]`、`/category/[slug]/p/[n]`：页 ≥2 `noindex,follow` + canonical 自指当前页（不回指第 1 页，保详情页权重传递）。
- auth 四页（signin/signup/verify-email/reset-password）带参数但为账户页，不参与索引面。

## 结论

参数/分页重复内容面无未覆盖漏网项：可索引页 canonical 剥离或归一参数，参数变体页一律 noindex,follow，sitemap 无参数 URL。本周期不新开代码切片，只交本报告 + 生成物三件套重生成（避 docs 单门禁红，见 #1200 实测：未带三件套的 docs 单「门禁接线」红）。

用户项不变：#1019 验收（唯一 clean 全绿队首，workflows 类不入自动合并）→ #1109（12-23 前，促销价 stale）→ #854/#871 裁决；CRON_SECRET 对齐；P0-CD-0 取证 + 迁移台账 CSV → 生产基线裁决 → 重部署 → 站长验证/sitemap 提交/IndexNow/GA；llms.txt 保留/下线裁决。瓶颈仍在验收→部署→收录回路，SEO 代码面继续饱和。
