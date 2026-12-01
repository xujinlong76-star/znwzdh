# W181 · 站点描述补厚方案 + /ask SEO 落地清单（只读规划，2026-12-01）

> 性质：**只读 + 规划**，未改任何代码与数据（本报告只落 docs/seo/）。
> 证据均为本次实跑（SQL 原文 + 行号），可复现。

## 一、站点描述补厚方案（2564 条 <30 字）

### 1.1 现状证据（本次实跑，data/navhub.db 只读）

    SELECT COUNT(*) FROM sites WHERE LENGTH(TRIM(COALESCE(description,'')))<30   -- 2564
    -- 长度分布：<10 字 3 条 / 10-19 字 408 条 / 20-29 字 2153 条 / 30-49 字 2086 / 50+ 446
    -- tag 关联分布（<30 字内）：0-1 标签 1659 / 2-3 标签 903 / 4-7 标签 2
    SELECT COUNT(DISTINCT s.id) FROM sites s JOIN collection_items ci ON ci.site_id=s.id WHERE LENGTH(TRIM(COALESCE(s.description,'')))<30   -- 46
    SELECT COUNT(*) FROM sites WHERE featured=1 AND LENGTH(TRIM(COALESCE(description,'')))<30   -- 439

**判据修正（证据推翻 W171 的排序口径）**：W171 建议「按 tag 关联数取 Top 200」——实测 <30 字站点里
4-7 标签的只有 2 条，该口径近乎空集。改用下面的分层判据。

### 1.2 分批方案（每批独立验收，不碰代码）

| 批 | 范围 | 条数 | 判据 | 目标长度 |
|---|---|---|---|---|
| 1 | featured=1（编辑精选，最显眼） | 439 | 精选位曝光最高 | ≥90 字 |
| 2 | 合集收录成员 | ≤46（与批 1 取并集） | 人工策展内容 | ≥90 字 |
| 3 | 2-3 标签的中长尾 | 903 | 多入口可达 | ≥60 字 |
| 4 | 0-1 标签长尾 | 1659 | 低流量面，可模板化轻补（一段式 ≥40 字）或按需 | 按需 |

三段式模板（批 1/2）：**是什么（一句定位）→ 适合谁（人群/场景）→ 替代/注意（平替或成本提示）**。
只写事实型内容，不写营销词、不做运营承诺（与标签文案口径一致）。

### 1.3 写入机制与验收命令（沿用 W116 数据纪律）

写入路径（数据资产写入，不改代码）：node:sqlite 直连 UPDATE sites SET description=?——
**先备份** `Copy-Item data/navhub.db data/navhub.db.bak-sitedesc-<时间戳>`，草稿落
`docs/seo/site-descriptions-batch<N>.md`，dry-run 比对后 apply，每批四向核验。

    # 批后验收（只读）
    SELECT COUNT(*) FROM sites WHERE LENGTH(TRIM(COALESCE(description,'')))<30   -- 逐批下降：2564→2125→…
    SELECT COUNT(*) FROM sites WHERE featured=1 AND LENGTH(TRIM(COALESCE(description,'')))<30   -- 批 1 后 = 0
    SELECT description FROM sites WHERE id='<批内样本 id>'   -- 人工读 20 条：事实型、无营销词
    pnpm check:tags   -- exit 0（站点数据门禁不回归）
## 二、/ask 入口补齐 SEO 落地清单

### 2.1 入口落点（真实 `<Link>`，爬虫可跟随）

| # | 落点 | 理由 | 爬虫影响 |
|---|---|---|---|
| 1 | 站点详情页收藏上下文（`components/site-detail-view.tsx` 收藏按钮旁） | 收藏行为发生地，语义最近 | /ask 获得内链（noindex 只传权重） |
| 2 | 搜索结果卡一键收藏成功后的轻提示 | 收藏刚发生即引导提问 | 同上 |
| 3 | /me 个人中心（`app/me/page.tsx`，me/layout 已 noindex） | 同族入口 | 同上 |

现状证据：页面级入口仅 `brief/page.tsx:193` 一处；`spotlight-modal.tsx:517`（cmd-ask）
是 `router.push` 客户端跳转，爬虫不可见（全仓 grep 实测）。

### 2.2 红线（不动三件套）

- **不进 sitemap**：STATIC_PATHS（`lib/seo/sitemap-entries.ts:59-75`）无 /ask，保持；
  误加会被 seo-audit「sitemap 页不得 noindex」检查抓住（`scripts/seo-audit.mjs:17`）。
- **不写 robots Disallow**：`app/robots.ts:25-34` 只禁 /admin /api/ /s/；/ask 刻意不禁抓
（Disallow 让爬虫读不到页面级 noindex，已收录 URL 删不掉）。
- **页面口径保持**：`app/ask/page.tsx:8-13` `robots: { index: false, follow: true }` 不动。
- **IndexNow 显式排除**：提交清单过滤掉 /ask、/favorites、/me 等 noindex 页；对外提交前贴清单确认。

### 2.3 seo:audit 与 html-budget 预期输出

    node scripts/seo-audit.mjs --base=https://<线上域名> --limit=40 --json
    # 预期 exit 0；/ask 不在 sitemap 不被抽样，其 noindex 由下面 curl 单独验证
    # 首页（首屏）与 /category 闭环必须无 finding

    curl -s https://<线上域名>/ask | grep -o 'name="robots" content="[^"]*"'
    # 预期 content="noindex, follow"

    node scripts/html-budget.mjs --url=https://<线上域名>/ask --max-kb=512
    # 预期 verdict=pass（壳页 + 客户端岛，体积远小于首页预算）

### 2.4 ask_collection 从 0 上升的查法（主判据）

    SELECT COUNT(*) FROM llm_usage WHERE scenario='ask_collection'   -- 上线前 = 0（本次实测）
    -- routes/ask.ts 走 reserveLlmQuota→callLlmStream(scenario ask_collection)→settleLlmQuota 成对落表
    -- T+7 复查 > 0 即功能真被用到；按天分组看趋势：
    SELECT date(created_at/1000,'unixepoch') d, COUNT(*) c FROM llm_usage WHERE scenario='ask_collection' GROUP BY d

辅助：`SELECT COUNT(*) FROM events WHERE kind='ask'`（若开发批补埋点）；
`favorite`/`unfavorite` kind 日量作入口点击代理。
