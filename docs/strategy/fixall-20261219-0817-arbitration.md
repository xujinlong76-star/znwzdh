# fixall 2026-12-19 08:17 CST 周期：定型复核 + #869/#879 仲裁

认领：Issue #844 评论 7857197816。只读仲裁，不关单、不合并、不新开功能 PR。

## 实测状态（08:17–08:22 CST）

- main 实测时 `df7c95e463b28ceab868ad6abd2415464c98a420`，周期内前进至 `d7fb5335e6c3e0840142db4a1e4b337fab583b6a`（#885 Yandex/头条站点验证 meta 合入）；本报告分支已按新 main 重生成文件索引；open PR 199、issue 4（#844/#752/#720/#202）、dependabot 0、CodeQL 9（high 5、medium 4）。
- runner 4 台全部 offline（Windows 亦已 offline，07:47 时为 online）；queued/pending 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www；www 200/813913B/4.31s；/api/health 200 ok；/api/hub/sites 200；robots 双 sitemap www、Disallow /search。流量无数据源，标无。
- main CI run 50329023261 pending；health-probe 最新 50413644141 queued（上一轮 failure）；video-harvest 50397039663 failure 连红。

## 定型复核

| PR | head | mergeable_state | checks |
|---|---|---|---|
| #881 | 5849e578087f | clean | 26 success / 1 skipped，全绿定型 |
| #991 | 1ad0fd0d7f8b | clean | 26 success / 1 skipped，全绿定型 |
| #993 | ad96c3796aa5 | blocked | 24 success / 2 failure（Playwright 分片 3/4 + CI 整体）/ 1 skipped |
| #1004 | 82d23d3f9319 | blocked | 10 success / 15 queued / 1 skipped，未定型 |
| #869 | cd0276be1d53 | blocked | 4 success / 19 queued / 1 in_progress / 1 neutral / 1 skipped，未定型 |
| #875 | c4f5414da116 | blocked | 5 success / 17 queued / 2 in_progress / 1 neutral / 1 skipped，未定型 |
| #1025 | 99d826be79a8 | blocked | 3 success / 1 failure（门禁接线：gen-file-index --check 红，新增 docs 未重生成文件索引）/ 3 queued / 12 skipped |

#881、#991 已 clean 全绿，可优先逐单验收。#1025 修复配方：在其分支重生成 docs/CODEBASE_FILE_INDEX.md（node scripts/gen-file-index.mjs）后推回。

## 仲裁：#869 为唯一载体，#879 移植守卫后可关

- #869（cd0276be，11 文件 +205/-21，base=当前 main，mergeable）为六类详情页降级壳 noindex,follow 超集；#879（a781aa67，7 文件 +34/-9，dirty，base 落后）三生产文件（marketplace/author/[key]、pub/[slug]、pub/compare/[slug]）全在 #869 超集内。
- patch 功能等价（非逐字相同）：均只在 probe.status==='failed' 降级分支加 robots:{index:false,follow:true}，差异仅注释与行位置。禁止双合。
- #879 独有残值：apps/web-overlay/test/indexation-policy.test.ts +17 行守卫（降级分支 noindex 且每文件 index:false 恰一处）；#869 自带 degraded-shell-noindex.test.ts 无「恰一处」计数断言，守卫有增量价值。
- 移植配方：+17 行守卫原样嫁接进 #869 分支（三文件版直接用）；不可扩到六页（scenes generated 分支已有第二处 noindex，计数断言会误红）；嫁接后重生成生成物三件套，跑 indexation-policy + degraded-shell-noindex 两套测试。
- 可关条件：#869（含嫁接守卫）合入 main 后 #879 以 superseded 关闭；合入前不关，防载体被否时残值丢失。

## 八态与用户项

研究/方案/独立复核完成；开发/测试未执行（只读仲裁；本地执行 PR 分支内容仍受系统检查限制，不绕过）；本报告 PR 已创建待用户验收。
用户项：#881/#991 优先验收；open PR 199 逐单验收；4 台 runner 恢复；生产基线/重部署/NAVHUB_SITE_URL/站长验证/IndexNow/GA/密钥对齐。
下一轮：读 #844 防重复；复核 #1004/#869/#875 定型与 runner；未定型继续下一组未仲裁对，不新开功能 PR。
