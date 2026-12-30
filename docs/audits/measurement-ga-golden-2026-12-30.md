# 量测落地审计与基线报告（GA 核查 + 80 条搜索金标 + 轻量量测端点）

- **日期**：2026-12-30
- **分支**：`feat/measurement-1230`（基于 `github/main@75effcf63`）
- **状态**：未合并、未部署，待独立审核
- **原则**：不写密钥值、不编造数据、零文档生成物三件套随 PR 提交

---

## 一、GA 生效核查（代码路径 + 线上实测）

### 1.1 代码与配置路径（已逐行核对）

| 环节 | 文件与行号 | 实际行为 |
| --- | --- | --- |
| 环境变量读取与白名单 | `apps/web-overlay/src/app/layout.tsx:311-313` | 读取 `process.env.GA_ID`（**不是** `NEXT_PUBLIC_GA_ID`），仅当匹配 `/^G-[A-Z0-9]+$/` 时赋值 `gaId`，非法值静默不注入。 |
| 脚本注入 | `apps/web-overlay/src/app/layout.tsx:252-274` | 仅在 `gaId` 非空时注入 `https://www.googletagmanager.com/gtag/js?id=${gaId}` 与 `id="google-analytics"` 内联脚本（带每请求 `nonce`）。 |
| Preconnect | `apps/web-overlay/src/app/layout.tsx:360` | 仅在 `gaId` 非空时输出 `<link rel="preconnect" href="https://www.googletagmanager.com" />`。 |
| CSP 放行 | `apps/web-overlay/src/lib/csp-policy.ts:84-85,94` | `script-src` 与 `connect-src` 已放行 `https://www.googletagmanager.com`、`https://www.google-analytics.com`、`https://region1.google-analytics.com`。 |
| 模板与容器透传 | `.env.example:303`、`docker/docker-compose.yml:357` | `.env.example` 为空模板 `GA_ID=`；`docker-compose.yml` 已透传 `GA_ID: ${GA_ID:-}` 至 `web` 容器（同段第 `363-367` 行已透传五家站长验证变量，均不写入密钥值）。 |

### 1.2 线上核查结果（`https://www.58q8.com/`）

- 响应：`HTTP 200`（`981664 bytes`）
- `has_googletagmanager: false` / `has_gtag_js: false` / `has_window_gtag: false` / `has_ga4_id_pattern: false`
- `csp_has_gtm: true` / `csp_header_present: true` / `csp_ro_header_present: false`
- **结论**：代码链路完整、CSP 已放行、容器变量已透传；线上未加载 `gtag` 属于**生产环境未配置有效 `GA_ID`（配置缺口）**，并非代码缺陷。

---

## 二、80 条搜索金标集真实基线

- **金标集**：`scripts/fixtures/search-golden-80.json`（8 大类 × 10 条 = 80 条，`q01`–`q80`）
  - 说明：既有 `packages/core/test/fixtures/search-eval-golden.json` 仅含 10 条合成 RRF 快照用例（保留不动）；本金标集面向真实站点目录补充 80 条品牌词与口语任务词（如 `做ppt`、`查快递`、`免费抠图`、`去水印`、`ai` 反例监控词）。
  - 预期站点 ID 均取自真实生产快照 `navhub.db`（`6,760` 总站点 / `6,457` 活跃站点 / `257` 分类），按标题与域名相关性先验标注，不拟合搜索引擎输出。
- **评测器**：`scripts/run-search-golden-eval.mts`（只读拷贝快照至临时目录，禁用向量 embedding，运行确定性 `keyword` 模式，`k=10`；复用 `@navhub/core` 的 `mrrAtK`）。

### 2.1 总体指标（`keyword` 模式，样本 = 80）

| 指标 | 实测值 |
| --- | --- |
| `Hit@1` | **63/80 (78.8%)** |
| `Hit@3` | **76/80 (95.0%)** |
| `Hit@10` | **79/80 (98.8%)** |
| `MRR@10`（按 `expectedTop3` 计算） | **0.8897** |
| 精确零结果率（`exactZeroRate`） | **0/80 (0.0%)** |
| 无关键词命中率（`keywordZeroRate`） | **0/80 (0.0%)** |

> 注：`MRR@10` 计算对象为 `expectedTop3`，因此 `q35`（`vue`）、`q52`（`feishu`）、`q73`（`知网`）因次选子站排第 1 而出现 `hit1=false` 但 `mrr=1.0`。

### 2.2 八大分组明细

| 分组 | 样本 | `Hit@1` | `Hit@3` | 零结果 |
| --- | --- | --- | --- | --- |
| `ai-tools` | 10 | 10/10 | 10/10 | 0 |
| `ai-tasks` | 10 | 5/10 | 9/10 | 0 |
| `design-assets` | 10 | 10/10 | 10/10 | 0 |
| `dev-tools` | 10 | 8/10 | 10/10 | 0 |
| `dev-tasks` | 10 | 9/10 | 10/10 | 0 |
| `office-docs` | 10 | 6/10 | 8/10 | 0 |
| `life-gov-media` | 10 | 6/10 | 9/10 | 0 |
| `academic-work-brand` | 10 | 9/10 | 10/10 | 0 |

### 2.3 Top-3 未命中复核（4 条，保持盲标不事后篡改）

| 用例 | 查询词 | 先验期望 Top-3 | 实际 Top-3 | 复核结论 |
| --- | --- | --- | --- | --- |
| `q19` | `ai` | ChatGPT / DeepSeek / Claude / Kimi / 豆包 等核心 AI 工具 | `Airsonic` / `Airtable` / `Meta AI助手` | **真实排序缺陷**：短词子串命中音乐服务/表格工具压过主流 AI 工具。 |
| `q55` | `思维导图` | `Xmind` / `ProcessOn` / `石墨文档` | `知犀思维导图` / `幕布` / `MindMeister` | 合理同类结果（`Hit@10=true`，`mrr=0.2`），属先验集合过窄。 |
| `q58` | `pdf` | `iLovePDF` / `Adobe Acrobat 在线工具` / `Adobe Acrobat` | `PDF-XChange` / `PDFgear` / `PDF24 Tools` | 合理同类结果（`Hit@10=true`，`mrr=0.2`），属先验集合过窄。 |
| `q64` | `政务` | `中国政府网` / `北京市人民政府` / `上海市人民政府` | `国家政务服务平台` / `广东政务服务网` / `江苏政务服务网` | 合理且更贴近办事意图（`Hit@10=true`，`mrr=0.1111`）。 |

### 2.4 额外暴露的品牌主站排序现象（`Hit@1` 未命中，共 17 条中的典型项）

- `q35` `"vue"`：`vue-skills` 排在 `Vue.js` 之前；
- `q52` `"feishu"`：`飞书会议 (Feishu Meetings)` 排在 `飞书` 之前；
- `q65` `"bilibili"`：`Bilibili World (BW)` 排在 `哔哩哔哩` 之前；
- `q73` `"知网"`：`中国知网AI` 排在 `中国知网` 之前。

---

## 三、轻量搜索量测端点最小实现

- **核心模块**：`apps/api/src/search-measurement.ts`
- **写入接线**：`apps/api/src/routes/search.ts:281-298`（仅首页 `offset=0` 且非 `HEAD`/`record=false` 探针请求；复用 `keywordChannels`/`hasKeywordHit` 区分 `exactZero` 与 `keywordZero`；`try/catch` 尽力而为不阻断主搜索路径）。
- **读取端点**：`GET /api/admin/search/measurement`（`apps/api/src/routes/telemetry.ts:26-34`）
  - 权限与缓存：`config: { scope: "read", cache: { maxAge: 10 } }`（与既有 `/api/admin/dashboard/search-ai` 口径一致；匿名访问返回 `401`）。
  - 查询参数：`days`（`1..7`，默认 `1`）、`limit`（`1..100`，默认 `20`）。
  - 隐私边界：
    - 访客标识在入口经 `SHA-256(baseSecret + ":" + utcDay)` 日盐 + `HMAC-SHA256` 截断为 16 位 hex 摘要；
    - `storesRawIp: false`，原始 IP 不入桶、不写盘、不入日志、不进响应体；响应体亦不返回 UV 哈希本身；
    - `telemetryEnabled=false` 完全跳过记账；
    - 空态 `zeroResultRate` / `keywordZeroResultRate` 为 `null`（不编造 `0`）；
    - 容量保护：单日 UV 上限 `50,000`、单日词条上限 `500`，滚动保留 `7` 个 UTC 日，过滤过短/过长/URL/代码符号/探针词（如 `不存在`/`测试词`）。
- **契约登记**：
  - `packages/core/src/rest-responses/search.ts` 新增 `SearchMeasurementResponse`；
  - `packages/core/src/rest-responses/bindings.ts` 绑定 `GET /api/admin/search/measurement`；
  - `apps/api/test/fixtures/unbound-read-routes.txt` 仅登记 Fastify 自动生成的 `HEAD /api/admin/search/measurement`（与 `HEAD /api/admin/visual/health|jobs` 同范式）；
  - 通过 `node scripts/generate-rest-contract-types.mjs` 生成 `apps/web-overlay/src/lib/rest-contracts.generated.ts`。
- **与既有持久化看板的关系**：本端点为进程内存滚动读数（零 DB 迁移、零 SQLite 写放大，进程重启归零）；长期趋势仍由 `events` 表与 `GET /api/admin/dashboard/search-ai` 承担。

---

## 四、缺口清单（需后续配置或独立工单闭环）

1. **生产 `GA_ID` 未配置**：需运维在生产环境变量配置有效 `GA_ID`（注意变量名是 `GA_ID`，不是 `NEXT_PUBLIC_GA_ID`），重拉容器并回读 `www.58q8.com` HTML 与 CSP 确认加载生效。
2. **hash CSP 迁移前置风险**：若后续 `#1710` 等方案切到纯 hash CSP 模式（无每请求 `nonce`），须将 `layout.tsx` 中 GA 内联脚本抽离为常量并纳入 `DEFERRED_LAYOUT_SCRIPTS` 动态哈希计算，否则 GA 内联配置会被 CSP 拦截。
3. **量测存储为单进程内存**：重启后计数归零、多副本下各自独立；如需跨重启/跨副本聚合，需另立工单评估按日聚合落库表（避开逐行写放大）。
4. **混合检索（embedding 开启）金标复跑缺失**：本次 80 条基线在离线确定性 `keyword` 模式下完成；待具备线上同源 embedding 环境后再跑一轮 hybrid 模式对比。
5. **搜索主站权威度与短词排序缺陷**：`"ai"`（`q19`）与 `"vue"`/`"feishu"`/`"bilibili"`/`"知网"` 衍生站压过主站的问题已记录为基线发现，本单不改排序逻辑，建议单独开排序优化工单。
6. **站长平台（GSC / 百度 / Bing / 360 / 搜狗）验证回执**：compose 已透传变量，但仍缺各平台已验证截图/收录状态回执（独立于 GA）。
