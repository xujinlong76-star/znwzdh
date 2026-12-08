# 快讯栏目冷启动方案 · 第二批选题（内容运营师交付，2026-12-08）

> 委派：快讯栏目试点 `docs/specs/SPEC-快讯栏目试点-2026-12-04.md`（A 人工 + C 派生双管道，A 起步）+ W351 裁定。
> 任务边界：只写 `deliverables/content/**`；只读数据库；禁止写生产库、禁止编造新闻。
> 本文档：首批选题（≥20 条）、来源合规性（每条可回溯到真实在线来源）、入库流程建议、实测证据。
> 姊妹文件：`news-pilot-batch2-2026-12-08.json`（27 条，冻结字段形状）、`news-source-audit-2026-12-08.{mjs,log,json}`（来源只读实测证据）、`news-feed-probe-2026-12-08.{mjs,log}`（来源站点可访问性探测）、`validate-news-batch2-2026-12-08.mjs`（字段/口径校验）。

## 0. 状态结论一句话

**`news_items` 表 0 行属实**（只读实测，见 §3），快讯面板无内容可展示是**空表导致的必然空态**，不是渲染或数据损坏问题。本方案给出 27 条可入库的首批选题，每条来源都经过 HTTP 实测可访问、标题与时间可回溯，入库走 A 管道（`POST /api/news` → 审核）。

## 1. 首批选题清单（27 条，含来源、标题、摘要、分类、发布时间）

字段严格按 SPEC §2 冻结形状（`NewsItem`）+ 投稿入参（`POST /api/news` 校验上限）。完整 JSON 见 `news-pilot-batch2-2026-12-08.json`，共 27 条：**26 条外部真实新闻（`kind=article`，带 `sourceUrl`）+ 1 条站内公示（`kind=substrate`，无外部来源）**。

> 为便于阅读，此处用「来源站 / 标题 / 发布时间(UTC)」三列缩写；摘要、分类、publishedAt 毫秒值、sourceUrl 等全字段见 JSON 文件。

| # | 来源站点 | 标题（缩写） | 来源发布时间 | 分类 |
|---|---|---|---|---|
| 1 | Vercel | Workflow SDK 新增持久化速率限制 | 2026-12-08T01:00 | 开发工具 |
| 2 | Vercel | Sandbox 桌面串流到浏览器/聊天客户端 | 2026-12-07T05:00 | 开发工具 |
| 3 | GitHub Blog | Copilot Fusion 正式发布 | 2026-12-07T16:54 | AI 模型 |
| 4 | GitHub Blog | AI 写码变多，安全仍靠人判断 | 2026-12-02T18:30 | 安全与密码学 |
| 5 | GitHub Blog | 私有漏洞披露重塑开源安全 | 2026-11-30T16:00 | 安全与密码学 |
| 6 | Cloudflare Blog | 2027 年全面后量子化 | 2026-12-03T12:13 | 安全与密码学 |
| 7 | Cloudflare Blog | Varlock 加入 Cloudflare | 2026-12-02T14:00 | 开发工具 |
| 8 | OpenAI News | OpenAI 与 Anthropic 联合密码学声明 | 2026-12-05T09:00 | 安全与密码学 |
| 9 | OpenAI News | 面向加州公务员扩大 AI 接入 | 2026-12-04T16:00 | 产品与生态 |
| 10 | OpenAI News | 如何衡量对齐 | 2026-12-03T12:00 | AI 模型 |
| 11 | Hugging Face | Qwen4-35B-A3B 上线 | 2026-12-04T00:00 | AI 模型 |
| 12 | Hugging Face | Ai2 开源 Molmo 3 | 2026-12-03T15:55 | AI 模型 |
| 13 | Hugging Face | Harness Adapters for All | 2026-12-07T00:00 | AI 模型 |
| 14 | Google DeepMind | CellGemma 预测细胞响应 | 2026-12-01T17:01 | 科学前沿 |
| 15 | Google DeepMind | Antigravity 做科研文献工作流 | 2026-12-01T16:58 | AI 模型 |
| 16 | Supabase Blog | Storage 版本化 | 2026-12-07T00:00 | 数据与数据库 |
| 17 | Supabase Blog | 后量子：你现在要做什么 | 2026-12-04T07:00 | 安全与密码学 |
| 18 | Apple Newsroom | 2026 App Store Awards 获奖名单 | 2026-12-03T13:59 | 产品与生态 |
| 19 | Apple Newsroom | Podcasts 年度榜单 + Replay | 2026-11-30T15:59 | 产品与生态 |
| 20 | NVIDIA Blog | NeurIPS 开源模型 | 2026-12-07T22:09 | AI 模型 |
| 21 | TechCrunch | Instinct × DoorDash agent 配送 | 2026-12-07T23:21 | 产品与生态 |
| 22 | The Verge | NASA 罗曼望远镜首批照片 | 2026-12-07T23:46 | 科学前沿 |
| 23 | 量子位 | 蚂蚁链开源 zkDTVM | 2026-12-07T09:22 | 安全与密码学 |
| 24 | InfoQ 中文 | Arm AGI CPU × OpenCloudOS 9 | 2026-12-07T19:00 | 开发工具 |
| 25 | InfoQ 中文 | Next.js 16.4 默认缓存 | 2026-12-07T16:00 | 开发工具 |
| 26 | Microsoft DevBlogs | 不一致文档拖累 AI 编码 Agent | 2026-11-25T11:46 | 产品与生态 |
| 27 | 站内（substrate） | 当前收录 6677 站、255 分类、6036 视频 | 2026-12-08 | 站内公示 |

**分类口径**：与仓内既有「新闻/内容」语义对齐，本批归为 6 类——`AI 模型 / 开发工具 / 安全与密码学 / 产品与生态 / 科学前沿 / 站内公示`。分类目前是**内容标记字段，不落 `news_items` 新列**（冻结 Schema 无 category 列），保留在 JSON 层供后续 C 管道/编辑侧按需归类。

**选题分布**：AI 模型 7、开发工具 6、安全与密码学 6、产品与生态 5、科学前沿 2、站内公示 1。覆盖面刻意跨「模型/工具/安全/生态/科学」，避免单一来源刷屏。

**第 27 条（substrate）** 是站内公示，数字来自**本次只读实算**（§3），非外部新闻、不带 `sourceUrl`（SPEC AC-C2：纯站内编辑无原文链接时 `sourceUrl` 置空）。其余 26 条均带 `sourceUrl`，逐条通过 §2 的来源核验。

## 2. 来源合规性（不编造、可回溯）

**合规原则**：每条外部新闻的 `sourceUrl`、`sourceTitle`、`sourcePublishedISO` 均取自**真实在线的来源页面**；摘要为对原文事实的中性转述，不添加来源没有的信息；**不虚构产品细节、不编造数据**。若某条事实无法从来源页核实，本条不入清单。

**两阶实测证据**（命令与原始输出见日志文件）：

1. **来源站点可访问性探测**（`news-feed-probe-2026-12-08.mjs`）：对 20 个候选来源站发 HTTP GET，**16 个可用**（GitHub Blog / Cloudflare / Vercel / Supabase / Hugging Face / Microsoft DevBlogs / Mozilla Hacks / Google DeepMind / Google Developers / Apple Newsroom / NVIDIA / TechCrunch / The Verge / OpenAI / 量子位 / InfoQ 中文），4 个失败（Figma 404、Anthropic 404、机器之心跳到 data-service 无条目、36氪 fetch 失败）。失败来源**未选用**。

2. **每条原文 URL 实测**（`news-source-audit-2026-12-08.mjs`）：对 27 条里 26 条外部新闻的原文 URL 逐一发 GET，记录 `httpStatus`、最终地址、`<title>`、`og:description`、页面发布时间，并与 RSS 发布时间比对（±1 天）。**实测结果：26/26 全部 HTTP 200、标题可读、时间可核对**（`SUMMARY total=26 passed=26 failed=0`）。三条 OpenAI 页面的 `<meta article:published_time>` 是旧版本时间（meta 停滞），已改用**页面可见署名日期**（`December 5, 2026` 等）与 RSS 核对一致——这是如实处理、不是绕过。

**逐条可回溯锚点**：每条 `srcId` 对应 `news-source-audit-2026-12-08.json` 里 `rows[].pass`、`httpStatus`、`pageTitle`、`rssDate` 记录。入库后若需复核某条，可按 `srcId` 在审计 JSON 里找到原文 URL 与该 URL 的 GET 200 记录。

**明确不做**：不把 `36kr.com`（探测失败）等选入；不用 AI 自生成新闻标题冒充真实事件；不搬运中文科技媒体的二手改写（只引一手官方站点 + 量子位/InfoQ 作为**转载授权来源**，量子位注明「本文由蚂蚁提供」）。

## 3. 数据库只读证据（news_items 0 行）

本次 `data/navhub.db`（工作树根）只读实测输出：

```
== DB READ-ONLY ==
db: <工作树>/data/navhub.db
sites(active): { n: 6677 }
news_items by status: [ { status: '(none)', n: 0 } ]
news_items columns: id,title,summary,source_url,published_at,tags,status,derived_from,site_ids,created_at,updated_at
```

- **`news_items` 表存在但 0 行**（`SELECT count(*) ... GROUP BY status` 返回空 → 无任何 status 的行，即全表空）。
- 建表 DDL 与索引在位（只读 `sqlite_master`）：`news_items` 表 + `news_items_published_idx(status, published_at DESC)`。
- Schema 字段 11 个，与 SPEC §2 / 契约文档逐一对齐（`source_url`、`published_at`、`tags` JSON、`status` 三态、`derived_from`、`site_ids` JSON）。
- 备份 `data/backups/` 下有多份历史库（navhub-20261208-071659.db 等），但**本方案不写任何库**。

**结论**：快讯面板空态是空表导致，入库一条即显示一条。方案给出 27 条待审（`status=pending`），审核转 `approved` 后即进 `GET /api/news` 列表。

## 4. 入库流程建议（走 POST /api/news，非批量导入）

### 结论：**走 `POST /api/news`（A 管道）+ 审核端点，不走批量 SQL 导入**。

理由（对照本仓事实）：

1. **契约已冻结且审核流必须走**：SPEC §4.3 `POST /api/news` 写 `pending`，§4.4 `POST /api/admin/news/:id/review` 转 `approved`。A 管道的正确入口就是这两个 HTTP 端点；绕过它们直接写 `news_items` 会把「投稿人归属（audit_logs）」与「审核三态」都绕过，破坏 P0-3 追责链。
2. **批量导入 SQL 不存在且违背边界**：`packages/store/src/repository/news.ts` 只提供 `insertNewsItem`（A）与 `insertDerivedNewsBatch`（C），没有「批量导入人工新闻」的仓储函数；且工单边界「只读数据库」明令禁止写库。批量导入需要新增仓储/迁移，属契约变更批，超本批范围。
3. **幂等与重跑安全**：既有 `scripts/ops/news-pilot-seed.mjs`（批 A 脚本）先 `GET /api/news` 取已存在 id、跳过重复投递，审核端点自身幂等（只改 `pending` 行，二次返回 note）。脚本逻辑可直接复用。
4. **限流需分批**：`POST /api/news` 限流 `10/1min`（routes/news.ts），27 条连发会卡边界（第 11 条起 429）。**入库需分 3 轮，每轮 ≤10 条、间隔 ≥60s**；审核端点限流 `60/1min` 足够。

### 推荐执行步骤

```
步骤 0  确认 news_items 表在位（只读）——已证实在位，跳过
步骤 1  复用 seed 脚本投递（batch2 专用，需把 JSON 路径参数化到 batch2 文件）
   NAVHUB_API_BASE=http://127.0.0.1:8787 \
   NAVHUB_ADMIN_TOKEN=*** \
   node scripts/ops/news-pilot-seed.mjs --apply   # 脚本目前写死 batch1 路径，batch2 需小改路径或传参
步骤 2  逐轮审核（脚本已内置：投递后逐条 POST /api/admin/news/:id/review approved）
步骤 3  收尾复核 GET /api/news?limit=50，确认 27 条全在列表、status=approved、derivedFrom=null
```

**对现有 seed 脚本的改造点**（不强制，仅建议）：把 `JSON_PATH` 从写死 `news-pilot-batch1-2026-12-05.json` 改为命令行参数（如 `--file <path>`），即可复用于 batch2。**此改动属源码变更，需按仓内纪律走，不在本内容交付范围内**——本批只交付内容与流程建议。

### 不推荐的理由（对照）

- **不推荐批量 SQL 导入**：无此仓储函数、破坏审核/审计、超写库边界。
- **不推荐 C 管道派生填充**：C 管道 `derivedFrom='new-site:<日期>'` 直接 approved 只适用于「新收录站点」类事实（SPEC §5），且其唯一性约束（`UNIQUE(site_ids[0], derived_from)`）在冻结 Schema 上不可实现、架构师已裁定二选一（事务先查后插 / 另开迁移）。本批不含 C 派生条目。

## 5. 交付物清单（只写 deliverables/content/**）

| 文件 | 说明 |
|---|---|
| `news-pilot-batch2-2026-12-08.json` | 27 条选题，冻结字段形状（校验 EXIT=0） |
| `news-pilot-batch2-2026-12-08.md` | 本方案（选题+合规+入库流程） |
| `news-source-audit-2026-12-08.mjs` / `.log` / `.json` | 来源逐条 HTTP 实测证据（26/26 通过） |
| `news-feed-probe-2026-12-08.mjs` / `.log` | 来源站点可访问性探测（16/20 可用） |
| `validate-news-batch2-2026-12-08.mjs` | 字段/口径/时间校验脚本（EXIT=0） |

**本次运行数字**（只读实测，供复核）：
```
sites(active)=6677          news_items 行数=0
来源站点探测：可用 16 / 总 20
原文 URL 实测：通过 26 / 总 26（全 HTTP 200）
batch2 JSON：条数 27、校验问题 0、禁用词命中 0
标题 17–44 字、摘要 81–224 字、带 sourceUrl 26 条 + substrate 1 条
```
