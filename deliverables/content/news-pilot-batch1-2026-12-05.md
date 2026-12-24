# 快讯首批 10 条 · 内容交付（内容运营师）

> 委派：W356 早会 · 按 `docs/product/news-pilot-content-plan-2026-12-05.md` 定稿写作。
> 取证时点：2026-12-05 09:47–10:05，只读 `data/navhub.db`；未改代码 / 测试 / Schema / 契约。
> 复核更新：2026-12-05 10:0x（总管早会后三单）——见 §7 更正记录。
> 产出：`news-pilot-batch1-2026-12-05.json`（10 条，冻结字段形状，`status=pending`、`derivedFrom=null`）。

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `news-pilot-batch1-2026-12-05.json` | 10 条，字段严格按 SPEC §2：id/title/summary/sourceUrl/publishedAt/tags/status/derivedFrom/siteIds |
| 本文件 | 取数证据、槽位替换说明、排序口径、待审清单 |

校验（更新后实跑）：`items=10`、`校验问题=0`、标题 22–34 字、摘要 96–153 字。
禁用词正则 `/实时|秒级|最新动态|每小时/` 命中 0。

## 2. 每条的数据锚点（全部本次实算）

| # | 锚点 | 实测值 |
|---|---|---|
| N1 | `sites.created_at` 近 7 日 | 12-02: 1616、12-03: 348，合计 1964 |
| N2 | `sites.status` 分布 | active 6652 / broken 24 / pending 1；broken 样例：美食杰（伪健康 404 特征）、中国气象局（406）、GRE（Header overflow） |
| N3 | `categories` | 255 行、一级 15、子类 240、alt_labels 非空 28；`cat-uncategorized` 站点数 0 |
| N4 | 站点描述原文 | Google Search Console（id `e29bfea1…`） |
| N5 | `collections` | 启用 16；编辑精选 11、开源替代 10、学术科研工具箱 6、设计速查工具箱 6、短剧追剧指南 6 |
| N6 | `SCENE_PACKS` | 24（ai-finder.ts:81；sidebar.tsx:618 注释互证） |
| N7 | `scene_submissions` | 0 行 |
| N8 | `sites.health_ok` | 1: 5221 / 0: 1228 / NULL: 228 |
| N9 | 代码位置 | `apps/api/src/routes/scenes.ts:128-135` 登录闸；`favorites-trash.ts:23` 30 天 |
| N10 | 库内实算 | 在架 6677、分类 255、video_items 6036 / video_categories 12、专题 16、briefs 22 期（11-12..12-05） |

## 3. 时间戳与排序口径（**已更正**）

**发布顺序（产品经理裁定）**：N1→N2→N3→N4→N5→N6→N8→N9→N10→**N7 最后**。
N7 是「本期采纳 0 条」的口径说明，排最后避免首屏出现 0 条公告；N8 保留原位——它的参考数据是健康分布 5221/1228/228，不是「0」，不算凑数。

**时间戳**：2026-12-05 10:00 +08:00 起，每条递增 6 分钟（10:00–10:54，末位是 N7）。

**契约提示（保留，但内容更正）**：
- 原交付说明写「API 只按 publishedAt DESC 排序、同毫秒顺序不稳、需前端加 id 次级键（属契约变更）」——**这条是错的，我复核后更正**。
- 事实：`packages/store/src/repository/news.ts:110` / `:114` 均为 `ORDER BY published_at DESC, id ASC`，**次级键已存在**，同毫秒顺序确定。
- 因此 6 分钟递增**不是**为避免排序不稳，也**不涉及契约变更**；它只让编辑侧可预期首屏顺序。若改为同刻发布：顺序仍确定，但由随机 id 决定，编辑无法定首屏次序——接受，不为首批加排序字段（与产品经理裁定一致）。

## 4. 两处槽位如实替换（不粉饰）

| 定稿槽位 | 实际 | 处理 |
|---|---|---|
| N7 投稿收录公示 | `scene_submissions` **0 行**，无「已通过」可公示 | 改写「通道说明 + 本期采纳 0 条」，明写 0，不拿旧稿凑数；总管已认 |
| N8 问题站点修复公示 | 本轮**无「已修复」记录**（仅 broken 24 待处置） | 改写「巡检覆盖与待复核量」，不断言已修复 |

## 5. 待审清单（审核只能调 admin API，无 UI）

10 条均为 `pending`，需持 admin 凭据逐条调：

```
POST /api/admin/news/:id/review
{ "decision": "approved" }   // approved | rejected
```

id：`news-2026-12-05-n1` … `news-2026-12-05-n10`。
本地 `data/navhub.db` 116 张表无 `news_items`——总管已裁定：迁移注册正确、等下次 openDb 执行，重启 dev server 即生效，上线前用真实进程验一次（不是缺陷）。

## 6. 与定稿的关系

1. **配额**：定稿「人工 10 + 派生 0~3」，我交 10 条人工、派生 0 条，未凑数。
2. **AC-C2 来源字段**：架构师已裁定不加 `source_name`，来源显示名由 `sourceUrl` 派生 host、走 `safeHref`、解析失败按无来源。本批只有 N4 带 `sourceUrl`，正好覆盖 AC-N7 两态。
3. **C 管道**：产品经理 §6 判据（`new-site:<日期>` 批次键、日批处理、单批 ≤5、不回溯）已落方案；本批不含派生条目。

## 7. 更正记录

| 时点 | 原表述 | 更正 |
|---|---|---|
| 2026-12-05 10:0x | 「同毫秒排序不稳，需加 id 次级键（契约变更）」 | **错误**。`repository/news.ts:110,114` 已是 `ORDER BY published_at DESC, id ASC`，次级键在。6 分钟递增仅为编辑可预期顺序，非必需、非契约变更 |
| 2026-12-05 10:0x | N7 位于第 7 位 | 按产品经理裁定移到最末位（时间戳同步重排），N8 保留原位 |
