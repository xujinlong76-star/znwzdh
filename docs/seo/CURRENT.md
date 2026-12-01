# SEO 现行口径（CURRENT）

> 本文件是给人读的「当前事实」入口，不是方案。历史方案 / 审计报告一律不回写（见 [docs/INDEX.md](../INDEX.md) 的状态约定），
> 需要「当时为什么这么判」请点下面各链接进原文。本文所有数字与结论都来自对应原文或代码，不臆造。
>
> 生成方式：本文件为人工维护（2026-11-06 文档治理新建，不在任何生成器的写入范围内）。
> 若代码改动导致下列「现行」事实过期，请在同一次提交里改掉本文；复核命令见文末。
> 最后同步：2026-11-29（门槛改档 11-21、sitemap 六路重写、robots 口径、缺口台账）。

---

## 一句话：现在以哪份为准

seo/ 下 8 份 .md 按时间线是 **V1（10-20）→ V2（10-21）→ V3（10-21 复扫）→ V4（10-22 规模复核）** 四轮方案，
外加 3 份专题（审计 / 内链 / 标签文案）与 1 份裁决记录。**方案层面最新且口径被数据校准过的是 V4**；
V1/V2/V3 与 3 份专题的分类口径（594 类目 / 门槛 5）是旧平铺树的历史快照，原文已自行加了「口径更新」横幅，
**不要再据此改代码**。

⚠️ **V4 不等于现行代码**：V4 的门槛结论是满量 site-pack 时期（4765 站）的建议；代码在 2026-11-21 已重新定档为
**分类 5 / 标签 3**（`apps/web-overlay/src/lib/seo/thresholds.ts:17,23,36`）。下文凡出现 V4 数字处均已标注「历史」，
以代码为准。

| 你要干什么 | 看这份 | 状态 |
|---|---|---|
| 改索引门槛 / 类目树 / sitemap 口径 | [SEO-OPTIMIZATION-PLAN-V4-2026-10-22.md](./SEO-OPTIMIZATION-PLAN-V4-2026-10-22.md) | 现行主方案（门槛数字已被代码改写，见下） |
| 查 ISR 收录型路由「判过不再重开」的裁决 | [ISR-ROUTES.md](./ISR-ROUTES.md) | 现行裁决记录 |
| 查收录型路由的自动门禁怎么跑 | 仓库根 `scripts/check-isr-routes.mjs`（两种模式：构建产物 / `--live` 线上抽查） | 现行门禁 |
| 查内链 / 信息架构设计（旧树快照） | [link-architecture-navhub.md](./link-architecture-navhub.md) | 历史（口径已废） |
| 查技术 SEO 体检评分（旧树快照） | [TECHNICAL-SEO-AUDIT-2026-10-20.md](./TECHNICAL-SEO-AUDIT-2026-10-20.md) | 历史（口径已废） |
| 查页面模板文案 / 薄内容风险 | [SEO-TEMPLATE-COPY-AUDIT-2026-10-21.md](../SEO-TEMPLATE-COPY-AUDIT-2026-10-21.md) | 历史 |
| 查标签描述文案（302 条草稿，其中 176 条标签名已不在库） | [tag-descriptions-draft.md](./tag-descriptions-draft.md) | 现行文案草稿（大量失配，见「已知缺口台账」） |
| 查关键词研究 | [seo-keyword-research.md](../seo-keyword-research.md) | 历史 |

---

## 现行事实（均可复核）

### 1. 类目树与索引门槛（现行值，2026-11-21 定档）

- 权威树 **18 根 / 215 叶**，定义在 `packages/core/src/category-registry.ts`；
  站点只挂叶子，一级根只做导航；根与父级的站点数按后代聚合
  （`apps/web-overlay/src/lib/seo/category-totals.ts`）。
- **现行索引门槛：分类 5 / 标签 3**，定义在 `apps/web-overlay/src/lib/seo/thresholds.ts`
  （`MIN_SITES_FOR_CATEGORY_INDEX = 5` 第 23 行、`MIN_SITES_FOR_TAG_INDEX = 3` 第 36 行）。
  文件注释第 17 行写明「现行值：分类 5 / 标签 3（2026-11-21 标签数据治理后重新定档）」。
  改这里会同时改标签页 robots 与 sitemap 收录口径（同文件第 34 行）。
- **历史（非现行，勿照抄）**：V4 在满量数据集（4765 站点）上曾建议把标签门槛 5 → 10，理由是 5 会放出
  961 个零描述薄页，抬到 10 后收敛为 420 个（`SEO-OPTIMIZATION-PLAN-V4-2026-10-22.md:68-69`）。
  `thresholds.ts:18` 已明确：「上方 10–15 的分析是满量 site-pack 时期的历史依据，保留供回溯，不再代表当前门槛」。
  标签治理（剥离子类复读标签、归并 22 组同义词/大小写分裂）后收敛到 3（`thresholds.ts:28-35`）。
- V4 修订记录明确撤回了两处初稿判断：①「门槛 12 会砍掉 59% 入口」是错的，按权威树叶子重算覆盖 89.6% 站点；
  ②「阈值分档从未接线」部分错，overlay（事实源）已接线，未接线的是 `apps/web` 镜像副本（陈旧）。

### 2. V4 规模实测（2026-10-22 满量 site-pack 快照，历史）

方法：`NAVHUB_SQLITE_PATH=./data/scale-test.db node scripts/seo-scale-bench.mts` 落 29 个 site-pack，
再用 PORT=8788 起中枢、PORT=3001 起前端，对真实 HTML 与 sitemap.xml 计数。

> ⚠️ 下表是 **2026-10-22 满量 site-pack 时期的实测快照，不是当前库**。当前 `data/navhub.db` 已变化：
> 站点记录 5096 条（`status='active'` 5073）、tags 2258 条（复核命令见文末）；
> sitemap 静态路径已由 V4 时期的 9 条增至 15 条（`apps/web-overlay/src/lib/seo/sitemap-entries.ts:59-75`）。
> 数字用于回溯当时判据，**不得当作现行规模**。

| 指标 | 2026-10-22 满量实测（历史） |
|---|---:|
| 存活站点 | 4765 |
| 分类总数 | 234（权威树 233 + 未分类） |
| 达标分类（≥12，旧门槛） | 136 |
| 标签总数 | 4619（初稿按 dev 库估 1080，低估 4 倍） |
| 达标标签（≥5 站，旧门槛） | 961（初稿按 dev 库估 82，低估 12 倍） |
| 达标标签中有 description | 0 |
| 站点描述长度中位数 | 23 字 |
| sitemap URL 总数 | 5400（单片，≤50000，无需分片）——**2026-10-22 满量实测，当前库已不同，勿直接引用** |
| sitemap 体积 / 首生成 / 缓存命中 | 0.98 MB / 9.85 s / 0.43 s |

页面级：分类页 200 且含 60 条站内 /site/ 内链、canonical 自指、JSON-LD 2 块；
站点页 200 且「收录档案区块」渲染成功、6 条同分类内链、JSON-LD 2 块；
边缘标签 `/tags/思维导图`（9 站）返回 `noindex, follow`（当时门槛下生效）。

### 3. sitemap 与 robots 现行形态（代码口径，2026-11 重写）

- `apps/web-overlay/src/app/sitemap.ts`：六路数据并行取（插件 / 站点 / 标签 / 分类 / 合集 / 场景，
  第 160-170 行 `Promise.all`）；站点分页 1000/页、4 路并发（第 57、109、128 行），
  上限 20 页（第 58 行）；`revalidate = 300`（第 51 行）。
  标签按 `MIN_SITES_FOR_TAG_INDEX`（3）过滤、分类按 `MIN_SITES_FOR_CATEGORY_INDEX`（5）过滤
  （第 181、184-189 行）。四路内容数据（站点/标签/分类/合集）**全部**取数失败才抛错，
  保留上次好版本；任一拿到数据（含空数组）照常输出（第 172-176 行）。
- `apps/web-overlay/src/app/robots.ts`：`allow: '/'`，只 Disallow `/admin`、`/api/`、`/s/`（第 25-34 行）；
  私密页（收藏 / 偏好 / 发布管理等）走页面级 noindex 且刻意不 Disallow；
  不再输出 Yandex 私有 Host 指令；声明两条 sitemap：`/sitemap.xml` 与 `/videos/sitemap.xml`（第 39-42 行）。

### 4. 早前轮次已落地的事（引自 V2 / V3 结论，勿重复实现）

- V2：索引地基、RSC 化、软 404 归零、sitemap、JSON-LD 第一轮已完成；
  V3 复扫确认「能被收录」基本成立（sitemap 134 条、详情页有 SSR 正文与独立 title）。
- V3 指出的三处高杠杆缺口：首页 SSR 的 `/category` 出链为 0、站点详情是「内容终点」、
  页面级 openGraph 整体替换导致 og:image/og:type 等丢失、内容描述与审计闭环不足。

---

## 已知缺口台账（2026-11-29 实测，未完成的 SEO 工作）

| 缺口 | 实测数字 | 影响 | 归属角色 |
|---|---|---|---|
| 标签描述缺失 | 关联 ≥3 站的标签 **399** 个中 **317** 个 `description` 为空（**79.4%**） | 可索引标签页大面积薄内容（同一句兜底描述） | 内容运营师（已在做） |
| 标签描述草稿失配 | `docs/seo/tag-descriptions-draft.md` **302** 条中 **176** 条标签名在库里已不存在 | 草稿可信度下降，需按现行标签表重写 | 内容运营师 |
| 站点描述过薄 | 站点记录 **5096** 条（`status='active'` 5073），description 中位 **29** 字，`<30` 字 **2564** 条（**50.3%**） | `/site/[id]` 相关内容性不足，易被判重复/低质 | 内容运营师 |
| IndexNow 无自动链路 | `scripts/indexnow.mjs`、`scripts/indexnow-submit.mjs` 存在，但 7 个 workflow 中调用数 **0** | 新内容不主动推送搜索引擎，收录滞后 | 运维工程师（已在做） |
| seo-audit 只在 `workflow_dispatch` 跑 | `seo-audit-prod` job 触发条件为 `workflow_dispatch`（`.github/workflows/ci.yml:975`），普通 PR 从不执行；该脚本含「sitemap 页不得 noindex」检查（`scripts/seo-audit.mjs:17`） | sitemap 页变 noindex 时 CI 不红，收录回归无门禁 | 测试工程师（已在做守卫）+ 运维 |

> 口径说明：上表标签计数用 `site_tags` 直连（不筛 `sites.enabled`），与 `apps/web-overlay/src/app/sitemap.ts:181`
> 和 `/api/tags` 的中枢口径（只算存活站点）略有差异。2026-11-29 实测两口径结果相同（均为 399 / 317），
> 但数据变化后可能分叉；改判据前先对齐口径。

### 数据来源（每条数字可追溯到命令 / 行号）

以下 DB 查询均对 `data/navhub.db` 以 `node:sqlite` 的 `DatabaseSync` **只读**打开（Node 24 内置，无需依赖）：
`node --input-type=module -` 后粘贴对应 JS（`const db = new DatabaseSync('data/navhub.db', { readOnly: true })`）。

1. **399 / 317 / 79.4%**：按 `site_tags` 关联计数（与 `/api/tags` 的存活计数口径不同）：
   ```js
   db.prepare("SELECT COUNT(*) c FROM (SELECT t.id FROM tags t JOIN site_tags st ON st.tag_id=t.id GROUP BY t.id HAVING COUNT(DISTINCT st.site_id)>=3)").get().c                 // 399
   db.prepare("SELECT COUNT(*) c FROM (SELECT t.id tid FROM tags t JOIN site_tags st ON st.tag_id=t.id GROUP BY t.id HAVING COUNT(DISTINCT st.site_id)>=3) x JOIN tags t2 ON t2.id=x.tid WHERE t2.description IS NULL OR TRIM(t2.description)=?").get('').c   // 317（空串走参数绑定，勿把 '' 直接写进 SQL 字面量——PowerShell 会吃掉单引号）
   ```
   `317 / 399 = 79.4%`。
2. **302 / 176**：草稿表格 `| 标签 | 站点数 | 描述 |` 行共 302 条；与 `SELECT name FROM tags` 集合比对，
   不在库中的 176 条（抽样缺失：TTS / 英国 / 数据 / 美国 / 政策 / 全球 / 科普 / 保险 / 直播 …）。
3. **5096 / 5073 / 29 / 2564 / 50.3%**：
   ```js
   db.prepare("SELECT COUNT(*) c FROM sites").get().c                                   // 5096
   db.prepare("SELECT COUNT(*) c FROM sites WHERE status='active'").get().c              // 5073
   ```
   `SELECT LENGTH(TRIM(description)) L FROM sites ORDER BY L` 取中位数 = **29**；
   `SELECT COUNT(*) FROM sites WHERE LENGTH(TRIM(COALESCE(description,'')))<30` = **2564**；
   `2564 / 5096 = 50.3%`。
4. **IndexNow 0 调用**：`Get-ChildItem scripts -Filter '*indexnow*'` → `indexnow.mjs`、`indexnow-submit.mjs`；
   对 `.github/workflows/*.yml` 全文检索 `indexnow` → 0 命中（7 个 workflow：ci / diy-layout-e2e / links-pr /
   links-weekly / responsive-nightly / video-harvest / video-health-sweep）。
5. **仅 `workflow_dispatch`**：`.github/workflows/ci.yml:972-975` job `seo-audit-prod` 的
   `if: github.event_name == 'workflow_dispatch' && vars.NAVHUB_SITE_URL != ''`；
   `scripts/seo-audit.mjs:17` 检查项「sitemap 页面不得声明 noindex」。
   （`check-isr-live` 每 PR 跑的是 ISR 形态抽查，不是全量 HTML SEO 审计，两者不互相替代。）

---

## 维护与复核

- **事实源优先级**：代码（`apps/web-overlay/src/app/**` 与 `lib/seo/**`）> V4 > 本文 > 更早方案。
  `apps/web` 是 vendor + overlay 镜像，**patch 只写 overlay**。
- **不要改历史方案**：V1/V2/V3 与 3 份专题顶部已有「口径更新」横幅，保留原样。
- 新增 seo/ 下的 .md 会被 `node scripts/gen-docs-index.mjs --check` 纳入登记棘轮（未登记即 exit 1）。
- 复核命令：
  ```bash
  node scripts/check-isr-routes.mjs --live --base=https://<线上域名>   # 线上 ISR 形态抽查
  node scripts/gen-docs-index.mjs --check                                 # 文档索引未漏登记
  node scripts/seo-audit.mjs --base=https://<线上域名> --limit=40 --json   # 线上 SEO 审计（12 类检查，CI 主判据）
  # 完整用法（scripts/seo-audit.mjs:5-10）：
  # node scripts/seo-audit.mjs                                  # 默认 http://localhost:3000，抽样 20 条
  # node scripts/seo-audit.mjs --base=https://nav.example --all # 全量（生产发布后）
  # node scripts/seo-audit.mjs --json                           # 机器可读输出（CI 用）
  # node scripts/seo-audit.mjs --retries=2                      # 超时/网络错误重试（默认 2）
  # 退出码：0 = 全部通过；1 = 有问题（--no-fail 可只报告不失败）
  ```
  `seo-audit.mjs` 覆盖 robots / sitemap / title / description / canonical / lang / h1 / 重复文案 /
  noindex / OG / JSON-LD / 站内链接闭环 / feed / 软 404 等检查（`scripts/seo-audit.mjs:12-24`），
  是线上形态的主要判据；目前只在 `workflow_dispatch` 触发（见缺口台账第 5 条）。
