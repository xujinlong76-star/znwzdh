# SEO 切片：分类详情第 1 页降级壳 noindex（2026-12-18 fixall 05:47 周期）

Issue #844 第一优先（收录质量）。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`。

## 缺口

`/category/[slug]` 第 1 页中枢失败（degraded）时降级渲染空壳：分类名回退
「分类」、站点数为 0，但 `generateMetadata` 无 robots 字段，页面保持可索引
且 canonical 自指。正文层已判定降级不可索引
（`category-board.tsx` 的 `indexable = requested === 1 && !degraded`，
ItemList 不输出），metadata 层未跟上，两层口径分叉。文件头注释原口径
「中枢失败时不 404、不 noindex」与在途降级壳链不一致：分类深分页 #863、
列表页 #873、详情族 #869、/sites #875、/videos #876 均已反转为
「取不到数据 → noindex,follow」，分类详情第 1 页是这条链最后一洞。

## 修复

`generateMetadata` 返回值加
`...(data.degraded ? { robots: { index: false, follow: true } } : {})`，
同步改文件头索引口径注释。正常态零变化；恢复后自动回到可索引；
不 404（等上游恢复的降级渲染不变）。

## 验证（本地实测）

- `pnpm vendor:web` exit 0，overlay→web 镜像逐字节一致；
  vendor 刷新的 6 个 `apps/web` 跟踪文件为 main 预存漂移，已还原未卷入。
- vitest（镜像树）：category-hub / seo-index-loop / indexation-policy
  3 文件 22 测试全过，exit 0；新增守卫 1 条。
- 变异：去掉 robots 行后 category-hub 1 failed / 14 passed，exit 1，
  守卫能抓回归；还原后复绿。
- docs 三件套重生成 + consistency check exit 0（见 PR 正文）。

## 零重叠核对

认领时 88 个 open PR、3245 个唯一文件全量核对：本切片代码/测试/新文档
文件与全部 open PR 零交集；生成物三件套按惯例重生成增量同步。

## 状态

研究/方案/开发/测试/PR 已创建；用户验收、部署、收录读数待解锁。
不自动合并。流量无数据源标无。
