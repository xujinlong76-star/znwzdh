# 山羊胡网 SEO 深度研究 · 修改建议方案（2026-11-30）

> 性质：**仅扫描与只读取证，未改任何代码与数据**。本文所有数字来自本次实跑命令与只读 DB 查询，
> 命令原文与统计见 §1。历史方案（V1–V4 / 关键词研究）只作口径参考，不重复其结论。
> 事实源优先级：代码（`apps/web-overlay/src/**`、`lib/seo/**`）> `docs/seo/CURRENT.md` > 本文。

## 0. 一句话结论

**技术 SEO 地基已达标（robots / sitemap / canonical / JSON-LD / noindex / OG 均已接线），
当前主矛盾已从「能不能被收录」转移到「收录了的内容够不够厚」。**
修改建议的重心因此放在**内容资产补厚（标签描述、站点描述）+ 收录推送链路（IndexNow）+ 门禁常态化（seo-audit）**，
而不是再修技术层。以下按证据强度排序。

---

## 1. 证据基线（本次实跑）

| 命令 / 查询 | 结果 |
|---|---|
| `pnpm --version` / `node --version` | 11.7.0 / v24.22.2 |
| `pnpm seo:audit`（默认 `http://localhost:3000`） | exit -1，无输出——**本地站点未运行**，脚本对死端口无法取证；`.env` 的 `NAVHUB_SITE_URL=http://localhost:3000` 为开发值 |
| `node scripts/html-budget.mjs --dist --require-live-data` | exit 1：`apps/web/.next/server/app` 不存在（仅有 dev 目录），无预渲染产物可量 |
| 启动 `apps/api`（:8787） | 成功，`/api/health` 200，`stats.sites=4824`（与 DB 口径一致） |
| 启动 `apps/web` dev server（两次尝试） | 均未就绪（日志空、fetch 失败），已清理进程——**本会话拿不到线上 HTML 形态证据** |
| 只读 DB（`node:sqlite` DatabaseSync, `data/navhub.db`） | 见下表 |

只读 DB 实测（`data/navhub.db`）：

| 指标 | 实测值 |
|---|---|
| 站点 | 5096（全部 enabled） |
| 站点描述长度 | `<20`字 411 / `20-39` 3480 / `40-79` 1203 / `80+` 2 / NULL 0 |
| 标签 | 2258，其中带 description 361 |
| **达标标签（≥3 站）** | **399，其中 317 个无描述（79.4%）** |
| 无描述且 ≥3 站的标签 Top | AI 赋能(158 站) / 阿里生态(25) / 腾讯生态(17)，其余约 30 个在 3–5 站 |
| 3–4 站且无描述的标签（下一批候选） | 36 |
| 分类 | 232，**232 个全部带 description** |
| 合集 | 16，全部带 description |
| 视频 | 6036 条，12/12 分类覆盖，0 缺标题 / 0 缺描述 |

代码静态核查（`apps/web-overlay/src`，与 `apps/web` 镜像逐字节一致）：

- `app/robots.ts`：allow `/`，仅 Disallow `/admin` `/api/` `/s/`；私密页走页面级 noindex 且**刻意不禁抓**；声明 `/sitemap.xml` + `/videos/sitemap.xml`；无 Yandex host。
- `app/sitemap.ts`：六路数据源（plugins/sites/tags/categories/collections/scenes）并行，站点 1000/页 × 4 批并发；标签按 `MIN_SITES_FOR_TAG_INDEX=3`、分类按 `MIN_SITES_FOR_CATEGORY_INDEX=5`（`lib/seo/thresholds.ts:23,36`，2026-11-21 定档）；静态路径 15 条（含 `/exam/guokao-checklist`）。
- `lib/seo/metadata.ts`：OG 根字段（type/siteName/locale）已保证；og:image 仅在 `NAVHUB_SITE_URL` 配置合法时输出（防 localhost 烤进产物）。
- `lib/seo/json-ld.ts`：WebSite（带 SearchAction 条件）、Organization、BreadcrumbList、ItemList；无 aggregateRating。
- `lib/seo/origin.ts`：origin 只认 `NAVHUB_SITE_URL`（格式非法时生产直接抛错，防 Host 头投毒）。
- 路由扫描：noindex 57 文件 / canonical 84 文件 / generateMetadata 42 文件 / titleTemplate 6 文件。
- 视频：`/videos` ISR revalidate=60；`/videos/v/[id]` 详情页 index:true + VideoObject/BreadcrumbList JSON-LD + SSR 正文；`/videos/sitemap.xml` 分片读 + s-maxage=3600；合成 AI 元数据默认关闭。

## 2. 现状判定

| 层 | 判定 | 依据 |
|---|---|---|
| 技术地基（robots/sitemap/canonical/noindex/OG/JSON-LD） | ✅ 已达标 | 上述代码核查；V2/V3/V4 已落地收官 |
| 内容厚度（标签/站点描述） | ❌ **主短板** | 79.4% 可索引标签页无描述；50.3% 站点描述 <30 字 |
| 收录推送（IndexNow） | ⚠️ 有脚本无链路 | `scripts/indexnow*.mjs` + `app/indexnow-key.txt/route.ts` + 视频 seo-index 路由齐全，但 7 个 workflow 调用数 0 |
| 审计门禁（seo-audit） | ⚠️ 仅手动 | `seo-audit-prod` 只 `workflow_dispatch` 触发（`.github/workflows/ci.yml:972-975`），普通 PR 不跑 |
| 视频 SEO | ✅ 结构完整 | 12 分类全覆盖、详情页有 schema 与 SSR；合成元数据默认关（合规） |

## 3. 修改建议方案（按证据强度与 ROI 排序）

### P0-1 标签描述补写（内容运营师，主战场）

- **现状**：399 个可索引标签页中 317 个描述空缺；Top 缺失为 `AI 赋能`(158 站)、`阿里生态`(25)、`腾讯生态`(17)。
- **建议**：
  1. 优先补 Top 20 大标签（≥10 站，约 200 个标签覆盖 90%+ 流量面），每条 60–120 汉字，含主词 + 真实站点数；
  2. 3–5 站长尾标签（36 个）先评估是否够「多条真实条目」标准，不够的维持 noindex；
  3. 数据落库走 `tags.description`（W116 已建立的流程：草稿 → dry-run → apply → 四向核验），**禁止**在页面模板里塞兜底句。
- **验收**：`SELECT COUNT(*) FROM tags t WHERE (关联≥3站) AND description 为空` 从 317 → ≤40；`pnpm check:tags` exit 0。
- **边界**：只写数据资产（`tags` 表 / 草稿文档），不动 `apps/`。

### P0-2 IndexNow 收录推送链路（运维工程师，内容运营师出清单）

- **现状**：脚本与 key 路由齐备，workflow 零调用——新内容收录完全被动等爬虫。
- **建议**：在内容发布后（标签描述 apply、站点描述批量补写、合集新建）触发 `scripts/indexnow-submit.mjs` 推送对应 URL 清单；key 文件 `app/indexnow-key.txt/route.ts` 已接线。
- **注意**：对外提交属对外动作，**每次提交前先贴清单给用户确认**（skill 铁律）。
- **验收**：提交返回 200；`{base}/{key}.txt` 可公开访问且内容等于 key。

### P1-1 站点描述补厚（内容运营师，批量）

- **现状**：5096 站中 2564 条（50.3%）描述 <30 字，中位 29 字——`/site/[id]` 页面正文薄，易被判重复/低质。
- **建议**：按「是什么 / 适合谁 / 替代」三段式模板，先补 Top 200 高流量站点（按 tag 关联数与合集收录排序），每条 90 字以上；批量补写走数据文件 + apply 流程。
- **验收**：`SELECT COUNT(*) FROM sites WHERE LENGTH(TRIM(COALESCE(description,'')))<30` 逐批下降；抽样 20 条人工读一遍。

### P1-2 seo-audit 门禁常态化（测试/运维）

- **现状**：`seo-audit-prod` 仅 `workflow_dispatch`；sitemap 页若变 noindex，CI 不红。
- **建议**：发布门禁（全员发布群）把 `node scripts/seo-audit.mjs --base=<线上> --limit=40 --json` 纳入上线前联合门禁 checklist；`check-isr-routes.mjs --live` 每 PR 已跑，两者不互相替代。
- **边界**：改 workflow 属运维/内容门禁配置，非内容运营师改码范围——**上报总管转运维**。

### P2-1 关键词词簇落地复核（内容运营师，季度）

- **现状**：`docs/seo-keyword-research.md` 是 1020 站时期快照（现 5096 站），其「分类页造 slug」阻塞项已被现行代码解决（`/category/[slug]` 已存在）。
- **建议**：按现行 DB 重跑词簇 → 页面映射复核（Top 30 标签页 / 合集 / 站点详情三段式），更新落地页优先级矩阵；不重写历史文档，另立新篇。

### P2-2 视频目录 SEO 抽检（内容运营师，月度）

- **现状**：6036 条视频结构完整；`video:catalog:check` 与 `seo:html-budget`（需构建产物）纳入月度抽检。
- **建议**：发布后跑 `pnpm seo:audit --base=<线上> --limit=40` 覆盖 `/videos/**` 抽样；合成元数据保持默认关。

## 4. 复核命令（本文数字可复现）

```bash
# 只读 DB 统计（Node 24 内置 node:sqlite）
node --input-type=module - <<\'EOF\'
import { DatabaseSync } from \'node:sqlite\'
const db = new DatabaseSync(\'data/navhub.db\', { readOnly: true })
console.log(db.prepare("SELECT COUNT(*) c FROM (SELECT t.id FROM tags t JOIN site_tags st ON st.tag_id=t.id GROUP BY t.id HAVING COUNT(DISTINCT st.site_id)>=3)").get().c)                       // 399
console.log(db.prepare("SELECT COUNT(*) c FROM sites WHERE LENGTH(TRIM(COALESCE(description,\'\)))<30").get().c)   // 2564
EOF

# 线上形态审计（站点运行时）
node scripts/seo-audit.mjs --base=https://<线上域名> --limit=40 --json   # exit 0 = 通过

# 文档索引棘轮（本文登记后）
node scripts/gen-docs-index.mjs --check

# 标签数据门禁
pnpm check:tags
```

## 5. 风险与边界声明

- 本文**未修改任何代码与数据**；P0-1/P1-1 的数据写入需按 W116 流程（备份 → dry-run → apply → 四向核验）执行。
- `apps/web` 与 `apps/web-overlay` 的 SEO 文件当前逐字节一致；若 overlay 单边改动，须同步镜像。
- 线上 `NAVHUB_SITE_URL` 当前为开发值 `http://localhost:3000`；**生产 origin 未配置时 og:image 整段省略**（防 localhost 烤进产物）——生产上线前必须配置合法 https origin，否则 OG 分享卡缺图。
