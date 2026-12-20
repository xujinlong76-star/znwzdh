# 战略轮次54：/similar/[domain] 删除不可见 FAQPage（2026-12-18）

认领：Issue #844 评论 7831334676。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；
线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（apex 301→www，www 200，health ok，13:28 CST 实测）。
open PR 120。流量无数据源，标无。

## 深研证据（采集 2026-12-18 13:29 CST 起，一手优先）

- Google 结构化数据支持列表（search-gallery）已无 FAQ 富结果；FAQ 富结果
  2023-08 起限权威政府/健康站、其后停止展示的日期链为二手转述，标待一手复核。
- Google 可见性铁律（intro-structured-data）：不得为用户不可见的信息添加
  结构化数据，即使信息准确。
- ItemList 仅与 Course/Movie/Recipe/Restaurant 等组合才有 Carousel 富结果
  资格；普通工具列表无富结果，本轮不宣称排名/流量收益。
- 同行（Toolify/TAAFT/FutureTools/ai-bot.cn，只学方法）：枢纽页竞争力来自
  分类层级、任务意图页与内链密度，非结构化数据；官方流量缺失，标无。

## 价值门：过（合规纠错）

`/similar/[domain]` 的 faqLd 问答文本未在 DOM 渲染（仅客户端相似列表），
属不可见标记且零收益，删除零损失。站点决策卡 FAQ 有可见「决策问答」
渲染，保留。ItemList 与可见列表同源，保留。

候选排序：删不可见 FAQ（本轮）> /hot ItemList（低优先）> /videos ItemList（暂缓）。

## 落地切片

- `apps/web-overlay/src/app/similar/[domain]/page.tsx`：删 faqLd、cnOrFreeNames
  死代码与渲染行（vendor 镜像同步，生成目录不手改）。
- 新守卫 `apps/web-overlay/test/seo-similar-faq-visibility.test.ts`。
- 重叠核对：120 open PR 全量文件扫描，仅 #870 碰同一文件（异 hunk）。

## 八态

研究/方案/开发/测试/PR：完成（PR 号见 #844 回链）。
独立复核/用户验收/部署/收录读数：未完成。
用户项不变：PR 验收合并、重部署、站长验证/IndexNow/GA、密钥对齐、runner。
