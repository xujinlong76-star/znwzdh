# SEO 切片：分页段空白拼写变体收口（2026-12-18，fixall 05:17 周期）

Issue #844 认领评论 7821650438。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`。

## 问题

`apps/web-overlay/src/lib/seo/page-segment.ts` 注释契约：仅接受正整数规范
拼写，`/p/01`、`/p/0`、`/p/2%20` 一律返回 null（调用方 404），接受拼写
变体等于自己造重复页。但实现先 `trim()` 再正则校验：

- proxy 存在性闸（`lib/detail-gate.ts`）看到编码形态 `"2%20"` → null → 404；
- 页面层（`category/[slug]/p/[n]`、`sites/p/[n]`）拿到 Next 解码后的
  `"2 "` → trim 通过 → 返回 2 → 200。

注释点名的形态恰好是唯一漏网的，两层口径分叉。目前靠 proxy 闸挡住；
闸覆盖范围一变（如在途 #896 改 detail-gate），页面层会静默放出重复拼写
200 页，浪费抓取预算并产生软重复。该函数此前无任何单测，契约只活在注释里。

## 改动

- `page-segment.ts`：去掉 `.trim()`，`raw` 直接过 `/^[1-9][0-9]*$/`，
  注释补明编码/解码两层同判理由。调用方文件不改，行为变化是收紧。
- 新增 `apps/web-overlay/test/seo-page-segment.test.ts`（4 tests）：
  规范拼写通过；`01/0/+2/2.0/-2/2e1` 拒绝；`'2 '/' 2'/'2%20'/'\t2'`
  拒绝；空/undefined/超安全整数拒绝。
- docs 生成三件套随新文件增量同步。

零重叠：85 个 open PR 共 637 个唯一文件，两目标文件均不在内（全量核对）。

## 验证（本地实跑）

- `node scripts/vendor-web.mjs` exit 0（overlay→web 镜像生成）。
- `vitest run apps/web/test/seo-page-segment.test.ts
  apps/web/test/category-pagination.test.ts apps/web/test/detail-gate.test.ts`
  exit 0：3 files / 35 tests passed。
- vendor 弄脏的 tracked `apps/web/*` 已还原，PR 只含 overlay 源 + 测试 +
  docs 三件套 + 本文档。生成目录不手改。

## 边界

防御性抓取预算切片，不是流量增量项：当前 proxy 闸已挡编码形态，收益是
消除两层口径分叉、让契约可测可守。未合并，等用户验收（PR 合并唯一规则）。
线上仍旧部署 `b3c421dc`（本周期实测 hub 两次 504、health degraded），
部署解锁仍是第一优先用户项；流量无数据源标无。
