# /ask 入口补齐 · SEO 与可观测性规划（W151）

> 性质：**只读规划，未改任何代码**。行号与命令均为本次实跑取证。
> 边界遵守：产出只落 `docs/seo/`；不手改 sitemap；不 commit/push。

## 1. 现状取证（命令原文 + 行号）

### 1.1 /ask 页面本身

`apps/web-overlay/src/app/ask/page.tsx`（711 字符）：

- `metadata`（第 8–13 行）：`title: '问问我的收藏'`、description「在自己的收藏里带引用问答…」、
  **`robots: { index: false, follow: true }`** —— 已是 noindex,follow 个人工具页口径。
- SSR 壳不出现任何用户数据（问答是客户端岛，与 /brief 在追提醒岛同口径）。

### 1.2 全仓入口清点（overlay 事实源，镜像 apps/web 同）

`git grep` 等价扫描 `apps/web-overlay/src` 全量 `.tsx/.ts`：

| 入口 | 位置 | 形态 | 爬虫可见 |
|---|---|---|---|
| 每日简报页卡片 | `app/brief/page.tsx:193` `<Link href="/ask">` | 真实 <Link> | ✅ 可见内链 |
| ⌘K 命令面板 | `components/search/spotlight-modal.tsx:517` `router.push('/ask')`（cmd-ask，第 509–519 行） | 客户端跳转 | ❌ 模态内 JS 跳转 |

即：**页面级入口只有 brief 一处**（工作单口径正确）；spotlight 属命令面板快捷入口，不算页面入口。

### 1.3 sitemap / robots 现状

- `lib/seo/sitemap-entries.ts` STATIC_PATHS（15 条）：**无 /ask** —— 正确，个人工具页不进 sitemap。
- `app/robots.ts` Disallow 只有 `/admin` `/api/` `/s/`：**/ask 刻意不禁抓** —— 与 robots.ts 文件头注释口径一致
  （Disallow 会让爬虫读不到页面级 noindex，已进索引的 URL 删不掉）。
- 参照系：`app/favorites/layout.tsx` 与 `app/me/layout.tsx` 均为 `robots: { index: false, follow: true }`，
  /ask 口径与收藏/个人中心族一致。

### 1.4 可观测性现状（data/navhub.db 只读）

`events` 表 3758 行，kind 分布（top）：search 1274 / recompute_rank 753 / plugin_view 392 /
hotlist_refresh 313 / diy_open_click 229 / zero_result 120 / **favorite 79 / unfavorite 44** /
click 59 / health_check 43 … **无任何 ask 相关事件（0 条）**。

`llm_usage` 表含 `scenario` 列：现有 plugin_heal 78 / daily_brief 30 / ai_chat 17 / copilot 7 …
**`ask_collection` 场景当前 0 条**（/ask 后端 `apps/api/src/routes/ask.ts` 走
`reserveLlmQuota → callLlmStream(scenario "ask_collection") → settleLlmQuota`，用量天然落此表）。

## 2. 规划结论

### 2.1 内链结构（补齐入口的 SEO 口径）

- /ask 是 **noindex,follow** 页：从可索引页链向它**只传权重、不产生收录**，补入口零收录风险。
- 建议补入口的位置（按意图匹配度，供开发批参考，本轮不改码）：
  1. **站点详情页收藏上下文**（`components/site-detail-view.tsx` 收藏按钮旁）——收藏行为发生地，
     与「问问我的收藏」语义最近；
  2. **搜索结果卡一键收藏成功后的轻提示**（收藏可达性小批同批交付）——收藏刚发生即引导提问；
  3. **/me 个人中心**（`app/me/page.tsx`，me/layout 已 noindex，同族入口）。
- 每个新入口用真实 `<Link>`（Next Link，爬虫可跟随），不用 `router.push`（爬虫不可见）。
- 入口文案统一带「我的收藏」限定词，避免与全站 AI Copilot（/copilot 浮窗）混淆。

### 2.2 是否进 sitemap —— **不进，且禁止加**

- /ask 保持 `index:false, follow:true` + 不进 STATIC_PATHS + robots 不 Disallow，三者配套缺一不可。
- **若误加进 sitemap**：seo-audit 的「sitemap 页面不得声明 noindex」检查会红（`scripts/seo-audit.mjs`
  检查项已覆盖），属可回归门禁的错，收口前自查即可。
- 若误把 /ask 写进 robots Disallow：爬虫读不到 noindex，已收录 URL 无法删除 —— 比不进 sitemap 严重。

### 2.3 收录风险评估

| 风险 | 等级 | 处置 |
|---|---|---|
| /ask 自身被收录（个人数据泄漏面） | 无（已 noindex） | 保持现状，补入口不改动 robots/sitemap |
| 新收藏入口把 /favorites 变可发现 | 无（favorites layout 已 noindex） | 无需处置 |
| 入口文案与 Copilot 抢词 | 低 | 文案带「我的收藏」限定 |
| IndexNow 误推 /ask | 低（当前 0 调用） | 提交清单**显式排除** /ask、/favorites、/me 等 noindex 页 |

### 2.4 上线后「功能真被用到」的验证（三层证据）

1. **服务端用量（主判据）**：`SELECT COUNT(*) FROM llm_usage WHERE scenario='ask_collection'`
   —— 每次真实提问必落一行（reserve→settle 成对）；预期从 0 上升。
2. **客户端事件（辅助）**：`events` 表当前无 ask kind；建议在 /api/ask 成功终稿处补写
   `kind='ask'`（复用既有 favorite/click 的写入路径，不新造管道）——属开发批改动点，本轮只登记需求。
3. **入口点击代理指标**：`events` 的 favorite/unfavorite kind 计数 + spotlight cmd-ask
   若后续补埋点；至少用 1 与 2 闭环。

## 3. 验收命令（可执行 + 预期）

```bash
# A. 线上形态主门禁（sitemap 抽样；注意 /ask 不在 sitemap，不被此命令覆盖）
node scripts/seo-audit.mjs --base=https://<线上域名> --limit=40 --json
# 预期 exit 0；/ask 的 noindex 由 B 单独验证

# B. /ask noindex 直接验证（必须单独跑，seo-audit 抽样不到它）
curl -s https://<线上域名>/ask | grep -o 'name="robots" content="[^"]*"'
# 预期 content="noindex, follow"（Next 对 index:false,follow:true 的输出形态）

# C. 页面体积哨兵（--url 模式，线上直量）
node scripts/html-budget.mjs --url=https://<线上域名>/ask --max-kb=512
# 预期 verdict 通过（/ask 是壳页，客户端岛，体积应远小于首页预算）

# D. 功能真被用到（上线后 T+7 复查）
node --input-type=module - <<\'EOF\'
import { DatabaseSync } from \'node:sqlite\'
const db = new DatabaseSync(\'data/navhub.db\', { readOnly: true })
console.log(db.prepare("SELECT COUNT(*) c FROM llm_usage WHERE scenario=\'ask_collection\'").get().c)
console.log(db.prepare("SELECT COUNT(*) c FROM events WHERE kind=\'ask\'").get().c)
EOF
# 预期：ask_collection > 0（真实提问）；kind=\'ask\' 若开发批补埋点后 > 0

# E. 入口清点回归（防入口回退）
# 对 apps/web-overlay/src 全量 grep \'/ask\'，预期 ≥2 处（brief Link + spotlight + 新增入口）
```

## 4. 交接说明

- 本规划只读产出；「补入口」代码改动属收藏可达性小批（前端），埋点补写属同批或后批，
  按契约先行原则先冻验收（本文 §3 即验收单）。
- IndexNow 提交清单须显式排除 /ask（noindex 页）；对外提交前照旧贴清单确认。
