# 首访埋点（W145）上线后的可观测性与 SEO 验证（W158）

> 性质：**只读规划**，未改任何代码。行号与命令均为本次实跑取证。
> 边界遵守：产出只落 docs/seo/；不手改 sitemap；不 commit/push。

## 0. 上线前状态核对（本次实测）

`first_visit_navigation` **尚未接线**：`apps/api/src/routes/telemetry.ts:36-54` 的 EVENT_KINDS
白名单止于 `click_delivery`（telemetry.ts:53），body schema（:73-106）无 `sessionId`/`navigated`。
即契约（`docs/contracts/first-visit-navigation-telemetry-2026-11-30.md`）已冻、代码未落。
本文所有验证命令按「上线后」口径给出；**接线完成的第一件事是跑 §1 的写入验证**。

## 1. 可观测性：功能真被用到的验证

### 1.1 数据从哪读（引用行号）

| 面 | 位置 | 说明 |
|---|---|---|
| 写入端点 | `apps/api/src/routes/telemetry.ts:68` POST /api/events | 公开写、限流 120/min（测试 10000）、bodyLimit 16KB |
| 事件字典真相源 | `telemetry.ts:36-54` EVENT_KINDS | 上线后须含 `first_visit_navigation`（契约 §2.1，插在 :53 后） |
| body schema | `telemetry.ts:73-106` | 上线后须含 `sessionId`（正则 ^[A-Za-z0-9_-]{1,64}$）与 `navigated`（boolean） |
| meta 组装 | `telemetry.ts:127-137` | sessionId/navigated 进 meta（:128 条件头 + :136 对象各加一行，契约 §2.3） |
| 身份口径 | `telemetry.ts:108-123` | 匿名照常落库（recordedIdentity=null 但 recordEvent 执行，:141）；不进 recordFeedback（:159-167 的 kind 条件不含新 kind，天然不污染 LinUCB） |
| **读取源** | **events 表**（无新端点、无新表） | 北极星按 sessionId 聚合，meta JSON 文本列 |

### 1.2 写入链路自检（上线当天）

    # 匿名写一条首访基线事件（sessionId 用测试值；真实落库一条，会轻微抬高分母，
    # 建议测试库或上线前空窗期跑）
    curl -s -X POST https://<线上域名>/api/events -H 'Content-Type: application/json' \
      -d '{"kind":"first_visit_navigation","sessionId":"w158-probe-1","navigated":false}'
    # 预期：{"ok":true}，HTTP 200

    # meta 回读（events 表直查，只读）——写成 .cjs 文件跑，避免 PowerShell 引号被吃
    # const { DatabaseSync } = require('node:sqlite')
    # const db = new DatabaseSync('data/navhub.db', { readOnly: true })
    # const row = db.prepare("SELECT meta FROM events WHERE kind=? ORDER BY id DESC LIMIT 1").get('first_visit_navigation')
    # console.log(row?.meta ?? '(未落库)')
    # 预期：meta 含 'sessionId':'w158-probe-1' 与 'navigated':false

    # 非法 sessionId 必须 400（契约 §3 第 4 项）
    curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<线上域名>/api/events \
      -H 'Content-Type: application/json' \
      -d '{"kind":"first_visit_navigation","sessionId":"bad id with spaces","navigated":true}'
    # 预期：400
### 1.3 北极星读数（上线后 T+7 / T+30 例行，只读 SQL）

    # 分母：全部首访会话（按 sessionId 去重）；分子：会话内任一时刻 navigated=true
    # 伪代码（落成 .cjs 跑；json_extract 依赖 SQLite JSON1，Node 内置已带）：
    # const denom = db.prepare("SELECT COUNT(DISTINCT json_extract(meta,'$.sessionId')) c FROM events WHERE kind=? AND meta IS NOT NULL").get('first_visit_navigation').c
    # const num = db.prepare("SELECT COUNT(DISTINCT json_extract(meta,'$.sessionId')) c FROM events WHERE kind=? AND json_extract(meta,'$.navigated')=1").get('first_visit_navigation').c
    # console.log('首访成功导航率 = ' + (num/denom).toFixed(4) + ' (' + num + '/' + denom + ')')
    # 预期：上线前 denom=0（历史不可回看，契约 §5）；T+7 后 denom>=数十、比率落在产品设定目标带

注：分母口径写进验收——同 sessionId 多条 true 只算一次（契约 §5）；复制标签页复制 sessionId
的已知局限同 CRDT presence 口径（crdt-presence.ts:12）。

### 1.4 辅助交叉验证

- `SELECT COUNT(*) FROM events WHERE kind='first_visit_navigation'` 按天分组（created_at）→ 事件量趋势；
- 与既有 `click` kind（telemetry.ts:37）日量对照：首访导航率与点击量的背离 = 首访用户「逛而不点」占比；
- 本指标不调模型，不看 llm_usage。

## 2. SEO 侧：首访落地页（首页 /）质量确认

首访用户的第一屏就是首页——它必须可索引、元数据完整、体积在预算内、导航路径对爬虫与匿名用户都通。

### 2.1 线上形态主门禁（seo:audit，抽样含首页）

    node scripts/seo-audit.mjs --base=https://<线上域名> --limit=40 --json
    # 预期 exit 0；首页是 sitemap 第一条（sitemap-entries.ts staticEntries 首项），必被抽中

覆盖检查（scripts/seo-audit.mjs:12-24 文件头清单）：robots.txt 声明 sitemap、sitemap 可解析、
**title/description/canonical/lang/唯一 h1 齐全**（首页 generateMetadata 在 app/page.tsx:282-303，
seo.title/seo.description 按真实数据合成）、跨页 title/description 重复、sitemap 页不得 noindex、
OG 完整（app/layout.tsx:86 metadataBase 依 origin 条件化——**生产必须配 NAVHUB_SITE_URL 合法 https origin，
否则 og:image 整段省略**）、JSON-LD 可解析、**站内链接闭环：首页 → /category/**（首访导航路径的直接爬虫证据）、
/feed.xml、软 404。

### 2.2 首页体积哨兵（首访 LCP 的直接代理）

    node scripts/html-budget.mjs --url=https://<线上域名>/ --max-kb=1500
    # 预期 verdict=pass（解压后 HTML ≤1500KB；脚本默认上限 4096KB，1500 为收紧线）

背景：首页历史上 7.5MB（V1 审计）；W145 同批的 home-payload 降载
（docs/arch/home-payload-reduction-2026-11-28.md）若已生效，体积应显著低于历史值。
**首访落地页质量的硬指标就是这条**。

### 2.3 首页元数据抽查（与 seo:audit 互补的定向验证）

    curl -s https://<线上域名>/ | grep -oE '<title>[^<]*</title>|name="description" content="[^"]*"|rel="canonical" href="[^"]*"|property="og:image" content="[^"]*"'
    # 预期：title 含品牌后缀（根 layout title.template，layout.tsx:87-91 + normalizeBrandName :62）；
    # description 非空；canonical 自指 https；og:image 指向本机合法地址

### 2.4 首访特有的 SEO 风险点（上线后盯三类回归）

| 风险 | 判据 | 处置 |
|---|---|---|
| 首访引导 UI（onboarding-card 等）把首页变 noindex 或加 Disallow | seo:audit 的 sitemap/noindex 检查 | 引导层不得触碰 robots 口径 |
| 落地页 A/B 或实验变体产出重复 title/description | seo:audit 跨页重复检查 | 变体文案必须带差异化主词 |
| 首访深链（?q= 等参数变体）不收敛 canonical | curl 抽查参数变体 canonical 自指 | 参数变体统一收敛到无参首页 |
## 3. 验收清单（汇总）,,| # | 命令 | 预期 |,|---|---|---|,| 1 | `curl POST /api/events`（kind=first_visit_navigation） | 200 {"ok":true} |,| 2 | events meta 回读 | 含 sessionId/navigated |,| 3 | 非法 sessionId POST | 400 |,| 4 | 首访成功导航率 SQL（§1.3） | denom>0，比率在目标带 |,| 5 | `seo:audit --limit=40 --json` | exit 0，首页无 finding |,| 6 | `html-budget --url=<线上>/ --max-kb=1500` | verdict=pass |,| 7 | 首页元数据 curl 抽查 | title/desc/canonical/OG 齐全 |,,## 4. 交接说明,,- 本文只读产出；W145 接线属开发批（telemetry.ts 三处 + 前端投递），验收以本文 §3 为冻结验收单。,- 埋点读路径无 API 暴露（events 表直查），例行读数建议固化成只读脚本，随 T+7/T+30 报告跑。,- IndexNow：首访埋点不产新 URL，无需推送；若同批上线首页文案改版，按既有流程提交首页 URL 并先贴清单确认。
