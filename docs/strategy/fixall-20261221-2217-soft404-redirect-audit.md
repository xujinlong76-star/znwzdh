# fixall 2026-12-21 22:17 周期：线上软404与重定向面深查（#844）

SEO/流量第一优先。认领与回链见 Issue #844（认领 comment 7915083780）。
线上为旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，main
`a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；流量/收录无数据源标无。

## 实测（22:17–22:25 CST，单次抓取，www.58q8.com）

| 路径族 | 状态 | robots | 判定 |
| --- | --- | --- | --- |
| `/<不存在>`、`/TAGS`、中文不存在路径 | 404（43,061–43,089B） | noindex | 真 404，无软404 |
| `/site/<不存在>` `/tags/<不存在>` `/category/<不存在>` `/collections/<不存在>` `/scenes/<不存在>` `/marketplace/<不存在>` | 404（4,123–4,339B） | noindex,follow | 真 404，标题「页面未找到 · 山羊胡导航」 |
| `/similar/<不存在>` | 200（89,447B） | noindex,follow，自指 canonical | 设计内工具页（见下），非漏网 |
| `/tags/` `/search/` `/site/` `//tags` | 308 → 无尾斜杠规范形 | — | 单跳收口，无链无环 |
| `http://www.58q8.com/tags` | 301 → https 同路径 | — | 正常 |
| `https://58q8.com/tags?x=1` | 301 → www 同路径同 query | — | 路径/query 保真 |
| `/api/<不存在>` | 404（114B JSON） | — | 正常 |

## /similar 零命中 200 定性（非软404漏网）

- 页面定位即任意域名/品牌/自然语言查询工具（文案明示支持未收录网址），
  零命中时诚实空态「暂未找到高相关度的相似站点」、0 个 /site 内链，
  不伪造结果；noindex,follow 挡收录，canonical 自指收敛别名。
- main 已有守卫：`apps/web-overlay/test/indexation-policy.test.ts`
  「/similar/[domain] 零命中薄壳 noindex,follow，有命中保持可索引」，
  实现口径 `count === 0 ? { robots: { index: false, follow: true } } : {}`。
  线上行为与 main 口径一致，部署后无需改动；有命中页（如
  /similar/chatgpt.com，200/567,191B）保持可索引承接平替词，不误伤。

## 观察（已有在途覆盖，不新开重复单）

- 顶层 404 壳 43KB、标题仅「山羊胡导航」，与详情族 4.1KB 轻壳+
  「页面未找到 · 山羊胡导航」不一致；404 恢复链接补 P0 入口已有
  #899，软404探针扩族 #908、详情降级壳 #869、分类负缓存 #1035 在途。
- 大小写路径 `/TAGS` 直接 404 不重定向：与尾斜杠 308 口径不同，
  但无内链指向大写形、搜索引擎规范化以 canonical/sitemap 为准，
  收益低，不开单；登记备查。

## 状态与用户项（不变）

- open PR 259、open issue 4（#844/#752/#720/#202）、dependabot 0、
  CodeQL open 11；runner 4/4 online、queued 0。
- #1019 仍 clean 全绿（24 success+1 skipped，head 6d91ec28）居验收
  队首未合；#1097/#831/#1092 blocked。全部 PR 未自动合并等逐单验收。
- 瓶颈仍在验收→部署→收录回路：#1019 验收（合后 regen bypass）→
  #1097→#831→#1092、部署三门/P0-CD-0、IndexNow key/CRON_SECRET、
  #854/#871 A/B、llms.txt 裁决，均为用户项，本周期无新增。
