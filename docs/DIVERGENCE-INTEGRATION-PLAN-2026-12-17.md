# 分叉整合准备细化：29 处裁决 + 迁移核对清单 + 执行计划（2026-12-17）

- 采集/编制：2026-12-17 19:15 CST 起；基线 main `99f86ad48e16daab112792909302aabdb664d995`（编制时经 GitHub API 复核仍为 main tip）、线上 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`、共同祖先 `ae7a1c69d510b00af63c715e69138ce9130fc525`；main 独有 169 / 线上独有 182；祖先→main 145 文件、祖先→线上 8,115（brand-icons 7,415）、双方修改 29、直 diff 8,231（145+8,115−29=8,231）。
- 基线变动注记（编制中实测）：main 已由 `99f86ad4…` 推进至 `31f402a46eeb32ba13a0c1ccc549b4a764854a8f`（+3 提交：PR #764 SSRF 测试 DNS 确定性注入+生成索引刷新；触及 4 文件，其中 docs 生成三件套在 29 处内、本就重生成，另一测试文件不在 29 处内）。29 处裁决与试合并冲突集不受影响；main 独有提交数相应 169→172。整合执行（B3）前仍须以届时 tip 重跑试合并。本 PR 以新 main 为基底。
- 有效期：任一 tip 推进即失效，须重跑 §0 试合并与 29 处量表后更新本文件，不得按旧基线执行整合。
- 治理：用户 2026-12-17 19:14 解除只读锁、恢复开发与 PR 处理；**生产部署与生产 DB 写仍为用户项**。本文件只做准备细化：不改业务代码、不部署、不覆盖任一侧；同步仓库的 PR 按 2026-12-17 18:22 规则**不自动合并、等用户验收**。
- 依据：`GoatHub-Research/ARCHITECTURE/divergence-audit/` 七交付物（145 明细/manifest/迁移兼容/提交依赖/基线/部署差异/整合方案/回滚）+ 缺口清单 `seven-deliverables-gap-20261217-1847.md`。迁移条目 O-1~O-7/M-1/M-2 的定义以 `migration-compatibility.md` 为准，本文件不复述其内容、只给可执行核对步骤。

## 0. 新增实测证据与方向矛盾仲裁建议

1. **试合并实测（本轮新增）**：在隔离克隆对两 tip 做 `git merge-tree --write-tree --name-only main 线上`（只写隔离克隆对象、不动工作区与任一分支）：**真冲突恰 10 文件、其余 19 处双方修改可文本自动三方合并**，与逐文件 hunk 重叠分析（重叠 10/29）完全一致。10 处真冲突：`unbound-write-routes.txt`、`unverified-write-bindings.txt`、`site/[id]/page.tsx`、`site-decision-kit.tsx`、`site-detail-view.tsx`、`site-description.ts`、docs 生成三件套、`rest-responses/bindings.ts`。其中生成物/夹具 5 处（docs 三件套+2 夹具）正确解法是**重生成而非手合**，真正需要人工逐 hunk 裁决的只有 5 处（site 页、decision-kit、detail-view、site-description、bindings）。
2. **自动合 ≠ 语义安全**：4 处高风险双方修改（schema-migrations/route-policy/server.ts/ci.yml）全部文本自动合，但语义风险不因此降低——自动合只证明 hunk 不重叠，不证明两侧语义兼容（典型：server.ts 的 scopes 授予与 route-policy 白名单必须同批核）。§1 每处均给了语义验证法，自动合处同样必须过验证门。
3. **方向矛盾仲裁建议**（commit-divergence §5「以 main 为目标线」vs integration-options「推荐 C→A 以线上为基线、B 不推荐」）：两说在**最终树**上等价——完整双保留时，无论以哪侧为基线吸收另一侧，收敛树相同；差别只在历史形态与审查顺序。故建议统一口径为：**执行形态用整合分支单次合并提交（§4），审查顺序按 A 的谨慎序（先证明可承载生产数据、再谈上线）**；「哪条线是生产基线、何时切换」仍是用户裁决（U-3），本文件不裁决。两件原文的矛盾登记以本条为仲裁注记，待用户裁决后回写原文。

## 1. 29 处双方修改逐处裁决（+1 成对项）

裁决总原则：**29 处全部双保留语义，无一处整文件取一侧**（任一侧整覆盖都会丢另一侧已验证改动）；生成物 5 处（hub-route-policy/rest-contracts/docs 三件套）禁手合、源头定版后重生成；夹具 3 处按整合后全集重新导出销账；数据 JSON 2 处逐条目销账且污染条目删除不可逆转。量表为祖先→各侧 `git diff --unified=0` 行数。顺序按批次 B3c(store)→B3b(core/api)→B3d(web)→B3e(数据/CI)→B3a(生成/夹具，最后)——生成物必须等源头全部定版。

| # | 文件 | 风险 | main 量 | 线上量 | 合并方式 | 裁决（保留哪侧/合并方式） | 验证方法 | 批次 |
|---:|---|---|---|---|---|---|---|---|
| 136 | `packages/store/src/migrations/schema-migrations.ts` | 高 | +27/-17 | +71/-0 | 自动合 | 原子双保留：线上O-1~O-5注册(+71，version/checksum/插入位置原样) ∥ main M-1 checksum收紧；自动合但须与manifest重生成同提交，禁止改version/checksum/up语义 | schema-migrations test(SQLite+PG)；43版清单逐字核；隔离库台账副本验证(见§3) | B3c |
| 8 | `apps/api/src/routes/compare-snapshots.ts` | 中 | +5/-0 | +4/-0 | 自动合 | 双保留：main核验五格维度 ∥ 线上+4行；自动合后核维度字段与tool-facts类型对齐 | compare相关test+typecheck；响应快照抽查五格非空口径 | B3b |
| 12 | `apps/api/src/scene-resolve.ts` | 中 | +15/-2 | +64/-10 | 自动合 | 双保留：main场景徽章 ∥ 线上+64/-10场景解析改动；自动合但语义同域，须逐函数对账场景包口径 | scenes/scene-meta test；场景解析结果抽样对比两侧预期 | B3b |
| 13 | `apps/api/src/server.ts` | 高 | +3/-3 | +14/-4 | 自动合 | 双保留：main注册newsletterRoutes(71插件) ∥ 线上ETag语义版保留+ADR-0013开放模式scopes唯一授予；自动合，禁止任一侧整文件覆盖 | route-policy/readonly-token-write-gate test；匿名/开放/鉴权三模式scopes断言；ETag 304用例 | B3b |
| 24 | `apps/api/test/route-policy.test.ts` | 低 | +4/-0 | +10/-34 | 自动合 | 双保留：main newsletter断言 ∥ 线上+10/-34；自动合后断言须覆盖newsletter 4条+submissions 1条 | 该test实跑全绿（不许删断言消红） | B3b |
| 125 | `packages/core/src/index.ts` | 中 | +1/-0 | +5/-1 | 自动合 | 双保留barrel：main tool-facts导出 ∥ 线上+5/-1导出；自动合后逐导出核无重复/缺失 | typecheck全仓；导出符号grep对账 | B3b |
| 127 | `packages/core/src/query-intent.ts` | 中 | +32/-0 | +11/-2 | 自动合 | 双保留：main parseFacetedQuery+32 ∥ 线上+11/-2；自动合，conditions口径以main为准、线上改动逐行销账 | query-intent/ai-find test；conditions响应抽查 | B3b |
| 128 | `packages/core/src/rest-responses/bindings.ts` | 中 | +4/-0 | +52/-1 | 真冲突 | 真冲突·人工：main newsletter 3绑定(subscribe=202) ∥ 线上+52/-1绑定；冲突1处双保留，绑定表是契约生成源头须先于生成物定版 | bindings覆盖test；重生成契约后条数对账 | B3b |
| 129 | `packages/core/src/route-policy.ts` | 高 | +4/-0 | +1/-0 | 自动合 | 双保留：main newsletter 4条匿名写例外 ∥ 线上POST /api/submissions 1条；自动合，白名单最终=祖先+5条逐条核why与限流，默认拒绝不变 | route-policy.test+readonly-token-write-gate；白名单条数与fixture差集为空 | B3b |
| 31 | `apps/web-overlay/src/app/page.tsx` | 中 | +2/-2 | +107/-20 | 自动合 | 双保留：main JSON-LD名称收敛 ∥ 线上首页+107/-20；自动合，首页呈现以线上为体、main实体卫生为增量 | 首页SSR test+JSON-LD抽查；首屏人工截图对比 | B3d |
| 32 | `apps/web-overlay/src/app/scenes/[id]/page.tsx` | 中 | +15/-0 | +6/-2 | 自动合 | 双保留：main步骤卡徽章 ∥ 线上+6/-2；自动合 | scenes页面test/SSR抽查徽章渲染 | B3d |
| 33 | `apps/web-overlay/src/app/site/[id]/page.tsx` | 中 | +12/-5 | +54/-21 | 真冲突 | 真冲突·人工逐hunk：main核验后缀/Character.AI ∥ 线上+54/-21详情改动；冲突3处逐处双保留语义，禁止整侧取舍 | 详情页SSR test；死链横幅+核验后缀同屏抽查 | B3d |
| 34 | `apps/web-overlay/src/components/footer.tsx` | 中 | +4/-1 | +2/-2 | 自动合 | 双保留：main newsletter订阅入口 ∥ 线上+2/-2；自动合 | footer渲染+订阅组件挂载抽查 | B3d |
| 36 | `apps/web-overlay/src/components/site-decision-kit.tsx` | 中 | +142/-6 | +205/-52 | 真冲突 | 真冲突·人工逐hunk：main+142决策卡增量 ∥ 线上+205/-52；冲突2处按功能块拆解（核验/平替归因/纠错入口逐项销账） | site-decision test；决策卡五件套抽查 | B3d |
| 37 | `apps/web-overlay/src/components/site-detail-view.tsx` | 中 | +20/-20 | +470/-504 | 真冲突 | 真冲突·最高人工量：main净零行棘轮改动 ∥ 线上+470/-504大重构；以线上结构为体逐项移植main语义（死链判定/归因/纠错），行数棘轮基线整合后重定并留痕 | 详情页全量test+行数棘轮脚本；死链/平替/纠错三入口抽查 | B3d |
| 45 | `apps/web-overlay/src/lib/seo/json-ld.ts` | 中 | +17/-2 | +74/-0 | 自动合 | 双保留：main实体消歧 ∥ 线上+74；自动合，canonical口径与www裁决(U-6)绑定，未裁决前不改指向 | JSON-LD结构抽查；canonical与裁决一致 | B3d |
| 46 | `apps/web-overlay/src/lib/seo/site-description.ts` | 中 | +78/-3 | +43/-11 | 真冲突 | 真冲突·人工：main核验事实后缀+78 ∥ 线上+43/-11描述生成；冲突1处双保留，后缀不覆盖线上描述主体 | site-description相关test；详情meta抽样 | B3d |
| 63 | `apps/web-overlay/test/home-drama-cinema-ssr.test.ts` | 低 | +32/-1 | +39/-0 | 自动合 | 双保留：main+32 ∥ 线上+39断言；自动合，冲突时以整合后首页实际渲染为准修断言不删覆盖 | 该test实跑全绿 | B3d |
| 2 | `.github/workflows/ci.yml` | 高 | +7/-2 | +9/-0 | 自动合 | 双保留：main registry条件式+fetch超时/重试 ∥ 线上 REQUIRE_PG_TESTS双锁+check-tag-data步；文本自动合，逐hunk复核无权限/触发改动 | YAML解析+actionlint类校验；整合PR的CI实跑（runner offline时标未验证，不算过） | B3e |
| 52 | `apps/web-overlay/src/navsphere/content/navigation-default.json` | 中 | +0/-11 | +4/-2 | 自动合 | 双保留数据裁决：main删Magician污染条目必须保留删除 ∥ 线上+4/-2；自动合后逐条目核无污染条目复活 | check-tag-data --strict(线上新增门禁)；条目数与navigation.json对账 | B3e |
| 53 | `apps/web-overlay/src/navsphere/content/navigation.json` | 中 | +13/-11 | +4/-2 | 自动合 | 双保留数据裁决：main加Character.AI、删Magician ∥ 线上+4/-2；自动合后逐条目销账，防误删站 | check-tag-data --strict；污染条目grep为零；条目总数对账 | B3e |
| 16 | `apps/api/test/fixtures/unbound-read-routes.txt` | 中 | +5/-0 | +41/-60 | 自动合 | 不手合：以整合后路由表为源重新导出/核对清单，main+5与线上+41/-60均只作对照 | 对应覆盖test全绿且清单条数与路由表差集为空 | B3a |
| 17 | `apps/api/test/fixtures/unbound-write-routes.txt` | 中 | +1/-0 | +4/-39 | 真冲突 | 真冲突·不手合：整合后按写路由全集重新导出；重点核newsletter 1条+线上submissions是否入册 | 写路由覆盖test；与route-policy白名单交叉差集为空 | B3a |
| 18 | `apps/api/test/fixtures/unverified-write-bindings.txt` | 中 | +3/-0 | +45/-0 | 真冲突 | 真冲突·不手合：按整合后bindings重新导出；main+3与线上+45逐条销账 | bindings覆盖test全绿 | B3a |
| 41 | `apps/web-overlay/src/lib/hub-route-policy.generated.ts` | 中 | +6/-0 | +15/-8 | 自动合 | 生成物·禁手合：源头(route-policy+路由表)整合后重生成；预期含newsletter 6条scope=public+线上新增路由 | check-generated-consistency+生成后diff逐条核scope | B3a |
| 44 | `apps/web-overlay/src/lib/rest-contracts.generated.ts` | 中 | +6/-0 | +582/-0 | 自动合 | 生成物·禁手合：bindings整合后重生成；线上+582契约与main newsletter 3条须同在 | check-generated-consistency；契约条数=bindings条数 | B3a |
| 73 | `docs/CODEBASE_FILE_INDEX.md` | 中 | +145/-81 | +1340/-1005 | 真冲突 | 生成物·禁手合：整合树定版后重生成（线上+1340/-1005与main+145/-81均作废重算） | check-generated-consistency三件套互洽 | B3a |
| 76 | `docs/docs-index.json` | 中 | +216/-6 | +145/-5 | 真冲突 | 生成物·禁手合：同上重生成 | check-generated-consistency | B3a |
| 77 | `docs/metrics.json` | 中 | +19/-19 | +28/-28 | 真冲突 | 生成物·禁手合：同上重生成 | check-generated-consistency | B3a |
| 30* | `packages/store/migration-source-manifest.json` | 高 | main 新增 | 线上无此文件 | 成对重生成 | 非双方修改、但与 #136 成对：整合后版本数 38→43、sourceFiles 闭包须含 `20261209_idx_sites_browse_covering.ts`，用既有脚本重生成并与 #136 同提交；禁止手改哈希、禁止单侧取用 | `check-generated-consistency` 全绿；manifest 内 migrationVersions 与注册表逐字相等（43 条） | B3c |

\* #30 为高风险成对项，不计入 29。

## 2. 高风险 5 处重点

1. **`schema-migrations.ts`（#136）+ manifest（#30）原子单元**：线上 +71 行是 O-1~O-5 五条注册（中段插入、`20261205_*` 后/`20261206_site_healing_*` 前），main +27/−17 是 M-1 checksum 豁免收紧，两者 hunk 不重叠、自动合。铁律：O-1~O-5 的 version/checksum/up 语义/插入位置**原样保留**（改任一即让已 applied 的生产库 checksum 不一致拒启）；manifest 必须同提交重生成为 43 版。风险不在合并动作、在生产台账未知（§3 是其前置门）。验证：schema-migrations 套件 SQLite+PG 双跑、43 版清单逐字核、隔离库台账副本启动验证。
2. **`route-policy.ts`（#129）**：两侧同改 `PUBLIC_INSTANCE_WRITE_ROUTES` 相邻行——main 加 newsletter 4 条、线上加 `POST /api/submissions` 1 条，自动合后白名单=祖先+5。风险是匿名写面口径：逐条核 why 中的限流/令牌闸门与对应路由实现一致（newsletter 双重确认、submissions 5 次/小时+pending 队列），默认拒绝方向不变。验证：route-policy.test + readonly-token-write-gate + 夹具差集为空，三者同批。
3. **`server.ts`（#13）**：main 只注册 newsletterRoutes（70→71 插件），线上改 ETag 语义版保留与 ADR-0013 scopes 唯一授予（开放模式才授 OPEN_MODE_SCOPES、鉴权模式匿名恒 []）。自动合无冲突，但这是鉴权横切装配点：整合后必须实测三模式（开放/鉴权/只读令牌）scopes 与 304 行为，禁止以「自动合成功」代替。插件注册顺序保持 main 插入位置，线上无注册表改动、无顺序冲突。
4. **`ci.yml`（#2）**：main 改 registry 条件式（push main 走 npmmirror、PR 走官方源）+fetch 超时/重试；线上加 `REQUIRE_PG_TESTS` 双锁与 `check-tag-data --strict` 步。双保留无冲突。注意两点：①线上新增的 tag-data 门禁读 navigation.json，与 B3e 数据裁决同批验证；②3 台 Linux 自托管 runner offline 期间 main CI queued **不算通过**，整合 PR 的 CI 结论以实跑结果为准、未跑标未验证。权限/触发面两侧均未改，整合时逐 hunk 复核确认。
5. **manifest（#30）**：见 §1 表末行。单侧取用（只带 manifest 不带 O-1~O-5、或反之）必致 CI 源码闭包校验红或台账口径错位，故与 #136 绑定为同一原子提交、同一回滚点。

## 3. 迁移对照核对清单（台账 CSV 到后逐条执行）

现状：线上注册 43 条、main/祖先 38 条，差集恰 O-1~O-5；9 条审计条目分布可逆 3（O-6/O-7/M-2）/需前向修复 1（M-1）/生产执行无法证明 5（O-1~O-5，其中可逆 4、O-1 实践不可逆）。**在台账到手前，O-1~O-5 维持「无法证明」，任何部署排期不得假设其 applied 状态。**

### 3.1 台账导出规格（用户/服务器侧只读操作，待批准执行）

- 必需：`_schema_migrations` 全表 CSV（`version,checksum,applied_at` 三列、全行、不筛选）；生产方言（PG/SQLite）与版本。
- 强烈建议同批导出（只读）：触发器 `nav_version_sites_update` 现行定义；5 个索引存在性（`sites_default_browse_idx`、`sites_newest_active_idx`、`embeddings_model_dim_site_idx`、`llm_usage_identity_created_idx`、`idx_sites_active_tag`、`idx_sites_browse_covering`——实为 6 名，O-3 四个+O-4+O-5 各一）；O-1 的 13 列现行类型；`system_states` 中 `schema:column_alters_fp` 行存在性（只看有无、不需值）。
- 导出物只含版本/checksum/时间与结构元数据，不含业务数据与密钥；CSV 入研究库留痕并记导出时间与执行人。

### 3.2 逐条比对步骤（拿到 CSV 后按序执行，全部只读分析）

1. **集合比对**：CSV 的 version 集合 vs 期望集（祖先 38 + O-1~O-5 = 43）。三类差集分别登记：①期望有、台账无 → 待跑集合（整合后首次启动将执行，逐条评估，见 3.3）；②台账有、期望无 → 清单外 version（运行器容忍不校验，但须查明来源，禁止直接删行）；③重复 version 行 → 异常，停下查因。
2. **checksum 三态判定**（逐行）：①等于代码静态串（38 条静态串 / O-1~O-5 的 `v1_*` 串）→ 正常；②16 位小写 hex → 历史运行时指纹，逐条用整合后代码在隔离环境重算同一 `up` 的精确值比对：相等则 M-1 自动豁免、不等则登记进白名单候选（3.4）；③其他形态/与静态串不等 → 不一致，停下查因，禁止改台账存值冒充。
3. **O-1~O-5 销账**：逐条标 applied（台账含 version 且 checksum=对应 `v1_*`）或未 applied；与结构证据交叉验证（索引/触发器/列类型与台账结论是否一致，不一致以结构实测为准并登记——台账记了但结构不在、或结构在但台账无，两种都要查因后再定前向路径）。
4. **顺序核对**：applied_at 时序与数组顺序是否大体一致（中段插入的 O-1~O-5 补跑时 applied_at 晚于其后版本属正常，不作异常）；`20261211_drop_useless_features` 与 O-1 的先后决定 exam_follows 是否已被 drop，与 13 列类型实测互核。
5. **产出**：销账表（43 行逐行结论）+ 待跑集合 + 白名单候选清单 + 异常清单，回写研究库并同步仓库 docs；异常未清零前不进 §4 的 B6。

### 3.3 待跑集合处置（若 O-1~O-5 有未 applied 者）

- O-1 未 applied：整合后首次启动将对 4 表 13 列无条件 ALTER（PG）；部署前须以生产表规模估锁时长（表行数只读统计），安排低峰窗口；SQLite 则 no-op。禁止为避锁改 up 语义。
- O-2 未 applied：启动时原子替换为列级触发器；替换后 `data_version` 递增口径变化属预期，观察缓存失效频率。
- O-3/O-4/O-5 未 applied：建索引（IF NOT EXISTS 幂等）；大表建索引时长纳入部署窗口估算。
- 全部已 applied：整合启动零迁移执行，只过 `verifyMigrationLedger`，风险最低。

### 3.4 前向修复路径（只写路径，执行须用户批准生产侧动作）

- **M-1 白名单**：3.2②中重算不等的 hex，逐版本核验该版本 up 语义未被篡改后，登记进 `LEGACY_MIGRATION_CONTENT_CHECKSUMS`（代码变更、走 PR+用户验收），禁止 `force` 长期绕过、禁止改台账。
- **触发器残留**：整合保留列级（止缓存雪崩的原意）；若用户裁决恢复全列，须独立前向迁移重建+`data_version` 手动 +1 全量失效，不靠删注册。
- **索引去留**：O-3/O-4/O-5 索引若评估要去，独立前向 DROP 迁移；删注册条目只会留清单外 version+索引残留，不是回滚。
- **O-1 不收窄**：BIGINT 扩宽实践不可逆，任何回滚方案不得包含收窄；代码回退到线上版时 BIGINT/索引/列级触发器残留均无害（运行器忽略清单外 version）。
- **manifest**：与 #136 同提交重生成 43 版；CI 一致性红时重生成、禁止手改哈希消红。

## 4. 整合执行计划（批次/门禁/回滚点）

分支策略：从 main 切 `integration/divergence-20261217`（整合分支，不直推 main）；线上 tip 以**单次合并提交**并入（保留双亲祖先、后续合并干净），10 处冲突在合并提交内按 §1 裁决解决，其中生成物/夹具 5 处先以任一侧占位、随即在 B4 重生成定版。禁止逐提交 cherry-pick 182 个线上提交（无 patch 等价、合并节点不可拆，见 commit-divergence）。整合分支 PR 合入 main 须用户验收（18:22 规则），部署另行批准。

| 批次 | 内容 | 验证门禁（全过才进下一批） | 回滚点 |
|---|---|---|---|
| B0 证据冻结 | 台账 CSV 导出（用户批准）+ §3.2 销账；基线三 SHA 复核、tip 变动则重跑试合并 | 销账表 43 行结论齐、异常清单清零或已定前向路径 | 无代码动作；证据文件版本留痕 |
| B1 独有面审查 | 线上独有非资产 671 文件按目录分批语义审查（先 apps/api 96+store 23+core 22，再 web-overlay 263、deliverables 196 去留裁决、其余）；brand-icons 7,415 管线裁决（U-5） | 671 逐批结论登记（保留/不带入须逐项理由，默认全保留）；图标管线裁决落字 | 审查结论文件；未动代码 |
| B2 裁决冻结 | §1 的 29+1 裁决经用户确认（或授权按本表执行）；U-6 www/canonical/llms.txt 口径定版 | 裁决表签字版入研究库；未决项显式挂起不阻塞的批次清单 | 同上 |
| B3 合并提交 | 整合分支合并线上 tip；冲突按 B3c→B3b→B3d→B3e 序解决（B3a 生成物占位）；#136+#30 原子（manifest 此步先重生成 43 版） | 冲突标记 grep 为零；43 版清单逐字核；白名单=祖先+5 逐条核；typecheck 通过 | 合并前整合分支 tip SHA 记录；整批可弃分支重来，不影响 main/线上 |
| B4 生成物定版 | hub-route-policy/rest-contracts/docs 三件套/3 夹具全部重生成并逐条销账 | `check-generated-consistency` 全绿；契约条数=bindings；夹具差集为空；生成物 diff 人工过目 | B3 合并提交 SHA；B4 独立提交可单独 revert |
| B5 全量验证 | 全仓 test（SQLite+PG 双套件，REQUIRE_PG_TESTS 双锁生效）、route-policy/readonly-token/schema-migrations 重点套件、check-tag-data、构建与首页/详情/场景 SSR 抽查 | 全绿或失败逐项归因（整合引入 vs 既有 flaky，附证据）；CI 实跑结论（queued 不算过） | B4 tip SHA；失败修在整合分支、不回滚 main |
| B6 预发布验证 | 隔离库以生产台账副本启动整合代码：verifyMigrationLedger、待跑集合、O-1 锁时长实测；预发布环境全量冒烟 | 启动不拒启、待跑集合与 §3 销账一致、冒烟清单全过 | 预发布环境可弃；生产未动 |
| B7 部署切换 | **用户批准后**：备份证据确认（U-4）→部署整合版→健康检查→观察窗 | 健康端点/首页/hub 三端点 200、迁移执行与待跑集合一致、无拒启 | 代码回退至线上版 b3c421dc（台账/索引/触发器/BIGINT 残留无害，见 3.4）；数据层只前向修复、不做 down |

批次依赖说明：B0/B1/B2 可并行；B3 依赖 B1/B2（审查结论决定合并时取舍）；B6 依赖 B0；B7 依赖全部+用户批准。任一批门禁不过，停在该批修复，不带病进下一批。

## 5. 待用户批准/裁决项（其余按本计划自主推进）

| 编号 | 事项 | 卡住的批次 | 说明 |
|---|---|---|---|
| U-1 | 生产台账只读导出（§3.1 规格） | B0/B6/B7 | 整合与部署第一前置；只读、不改生产 |
| U-3 | 生产基线与切换裁决（何时以整合版替代线上） | B7 | §0 已给仲裁建议，裁决权在用户 |
| U-4 | 备份与恢复证据 | B7 | 无证据不安排发布（现行策略） |
| U-5 | brand-icons 7,415 管线以哪侧为准 | B1/B3 | 整批裁决，不逐文件 |
| U-6 | www/canonical/llms.txt 口径 | B2（SEO 相关行） | 产品/SEO 决策；llms.txt 实验另见 D02 |
| U-7 | 整合分支 PR 合入 main 的验收 | B5 后 | 18:22 规则：默认不自动合并 |
| U-8 | 生产部署执行与窗口（含 O-1 锁窗口，如适用） | B7 | 部署与生产 DB 写均为用户项 |
| U-9 | deliverables/ 196 等线上独有非代码目录去留 | B1 | 默认全保留，剔除须用户点头 |

明确不需批准（已授权范围）：本地整合分支创建与合并解决、开 PR、研究库与 docs 同步、隔离库验证。明确禁止（任何批次）：直推 main、强合红单、覆盖任一侧整文件、改 O-1~O-5 的 version/checksum、改生产台账存值、未经批准部署或写生产 DB。

## 附：证据与复现

- 试合并：隔离克隆 `git merge-tree --write-tree --name-only 99f86ad4… b3c421dc…`，退出码 1、冲突名单 10 文件（§0.1）；hunk 重叠分析为祖先→各侧 `diff --unified=0` 区间交集，与试合并名单一致。
- 29 处量表与分类源：`file-level-diff-manifest.json`（both_modified=29）+ 本轮逐文件 diff 行数复算。
- 本文件为研究库新交付物，同步仓库 `docs/DIVERGENCE-INTEGRATION-PLAN-2026-12-17.md` 开 PR；生成三件套未随本 PR 重生成，CI 一致性结论以实跑为准。
