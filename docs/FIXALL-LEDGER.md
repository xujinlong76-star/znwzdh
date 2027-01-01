# fixall 台账（每 30 分钟深度检查与修复）

> 任务 `znwzdh-fixall-30m`（用户 2026-12-17 16:55/16:57 下令）。每轮更新本台账并同步仓库 `docs/FIXALL-LEDGER.md`。
> 边界：#827 禁合并/禁绕 CI（只读核销）；#553/#690 不动；draft 不直接合并；high 路径只开 PR 等用户；永不直推 main、永不强合红单。

## 轮次记录

### 第 1 轮 2026-12-17 17:17 CST（首轮）
- 实测：main `0587d0da`；打开 PR 32（ready 19 / draft 13）；打开 issue 3（#752 探活、#720、#202）；dependabot 告警 0；CodeQL 开放 9（high 5 / medium 4：#341 #332 #331 #326 #294 #262 #259 #252 #251）。
- 线上 58q8.com：首页/health/hub 均 200（首页 4.3s 偏慢）；线上 build `b3c421dc` ≠ main，仍是旧部署（用户项：服务器重部署）。
- #752：health 探活 ok，采集新鲜度失败（CRON_SECRET 不一致，用户项）。
- #827（P0-34-A，只读）：head `1b420cdd`，CI/CodeQL/links-pr 全 success；按用户令不合并。
- CI 队列：12 queued / 2 in_progress；main push CI 自 08:16Z 排队（自托管 runner `znwzdh-ci-linux` 疑离线，用户项：Linux runner 恢复）。PR CI 为 GitHub-hosted，排队中。
- 本轮深挖区：scripts（主）+ packages/ai、packages/core、apps/api、packages/store（子代理并行只读扫描）。轮换下一轮：apps/web-overlay。
- 全覆盖面：main 生成物一致性本地实跑全绿（file-index/docs-metrics/docs-index/boundaries）；TODO/FIXME 面极小（web-overlay 4 处计数含测试，src 内无阻塞项）；src 内 console.log 仅 mail 兜底日志 2 处（已脱敏）。

#### 本轮修复
- #830 门禁接线红单归因：仅 file-index 漂移（origin.ts 89→127 行、origin-headers.test.ts 34→94 行未重生成索引）。已重生成并推送修复 commit `d0fe6c7c` 到 `fix/fixall-origin-guard-20261217`（head 守卫 + 本地 --check 复验通过），CI 重跑排队中。
- 推送工具沉淀：`maintenance/fixall-push.py`（Git Data API blob→tree→commit→ref，head 守卫、非 force）。
- ai/core 深挖 10 条 finding（SSRF 主链三层完整、无高置信绕过；#262/#341 已被 #831/#829 覆盖）。本轮自修 3 条非 high 并开 PR（见下）：① LLM 非流式被 safeFetch 默认 10s 硬截断（`llm/http.ts` 不传 timeoutMs，20s/思考态 60s 预算失效）→ 调用方预算透传 + DNS 单独钳 10s + 纯函数单测；② `verifyPassword` scrypt 参数无上界（存储串驱动 OOM）→ N≤2^17/r≤16/p≤8/盐哈希长度钳制 + 测试；③ dynamic-tool 执行器先全量读体再限长（内存 DoS）→ 流式计数超限 cancel + 测试。本地验证：定向 vitest 46/46、ai+core typecheck、boundaries/file-index/docs-index/行数棘轮全绿。
- ai/core 其余 finding 入队：embedding 下载守卫无 DNS 层（high，SSRF 面）、vault v1 弱格式仍在新加密路径+v2 AAD 不绑上下文（high，只报告）、vault v2 盐/IV 长度未校验（high）、core `isSafeUrl` 字面校验与 ai 口径漂移（medium，收敛单一事实源）、LogMailTransport 未配置返回 ok:true 静默丢信（low，行为变更需评估 lite 模式）。
- 本轮 PR：#832（LLM 超时/scrypt/dynamic-tool+台账入仓）、#834（robots ReDoS 线性匹配 + PG 布尔字面量），CI 排队中，绿后串行合入。
- api/store 深挖 7 条 finding（scope 分级 426 路由全枚举无降级遗漏、注入/XSS/路径穿越无高置信、任务锁完整、密钥无硬编码）。本轮自修 2 条高严重（#834）：robots 正则 ReDoS、PG 布尔字面量 4 处（真 PG 实跑验证）。入队：已吊销/过期 token 轮换回死凭据（high 鉴权，只报告等用户）、个人令牌 10 条上限裸 check-then-act（high，只报告）、插件安装/卸载计数非原子竞态（low，照 star 事务口径）、三处 admin 写无审计（medium）、`POST /api/sites/:id/visual` 恒 400 死面（low）、robots 两套语义分叉统一（medium）。

#### 待合入（验证全绿后串行合，CI 排队中）
- #831 `39463841` webhook/vimeo 锚定+staging 限长（CodeQL/links-pr/E2E 已绿，CI pending）。
- #829 `f4bf18ae` 日志注入净化+__proto__+MCP 错误面（CodeQL/links-pr 已绿，CI pending）。
- #830 `d0fe6c7c` origin 守卫（修复后 CI 重跑排队）。
- #828 战略轮次33 文档（非 fixall，CI queued）。

#### 剩余队列（按优先级）
1. CI 真红/冲突：ready PR 中 10 个与 main 冲突（dirty：#826 #798 #796 #792 #791 #790 #789 #788 #786 #775），多为 main 前移后的 rebase+索引重生成问题，与每小时维护/战略轮次协调分工，避免重复 rebase 同一 PR。#811 红 5 项（依赖审计/SQLite 分片1/覆盖率/门禁/汇总），#794/#791/#788 门禁接线红（疑索引漂移），#790 红 4 项。
2. CodeQL 剩余：#341 stack-trace-exposure、#262 file-system-race 待定位判定（本轮扫描中）；其余 7 个已被 #829/#831 覆盖，合入后复测是否关闭。
3. #812 堆叠在 #811 分支上（base 非 main，CI 不触发），等 #811 落地后改 base。
4. draft 簇：DNS 确定性 #763/#764/#767/#768/#770、CI 隔离 #771/#772、迁移 #756/#777（#827 合入前不关闭）、#759、#690 探针、#503 egress 代理——评估重复/过期后留言建议，不直接合并。
5. 用户项（只复测不假装修）：服务器重部署当前 main、CRON_SECRET/AUTH_SECRET 对齐轮换、Linux runner 恢复、nginx www 301、SEC-25、扩展上架、生产 SMTP。

## 深挖轮换位置
- 已挖：scripts（第1轮）、packages/ai+core（第1轮子代理）、apps/api+packages/store（第1轮子代理）。
- 下一轮：apps/web-overlay，再下一轮 docker/workflows（high，只读报告+开 PR）。

### 第 2 轮 2026-12-17 17:47 CST
- 实测（轮内 main 前移）：开轮 main `0587d0da`、PR 35（ready 25/draft 10）；#827 经用户 17:53 批准合入，main 变 `99f86ad4`，#756/#777 已关闭，PR 32（ready 24/draft 8）。issue 3（#752/#720/#202）；dependabot 0；CodeQL 开放 9（同第1轮，待 #829/#831 合入后复测）。
- 线上：首页 200（5.6s 偏慢）、`/api/health` 200（degraded→ok）、`/api/hub/sites` 200；build 仍 `b3c421dc` 旧部署，www 200 无 301（用户项不变）。
- CI 阻塞根源实测：3 台 Linux 自托管 runner 全部 offline（仅 Windows runner online），CI workflow pending/queued，#828-#834 均 blocked 等 CI，本轮无可合入 PR，不强合。
- 本轮修复：① #831 门禁红归因=file-index 漂移（唯一失败步），已按分支 head 实测行数重出索引推送 `459b6423`；② #829 同类漂移（CI 未跑先修）推送 `76284428`；③ apps/web-overlay 深挖（子代理）6 条 finding，修 4 条开 PR #835 `396aab7e`：合集书签导出未转义 XSS（medium）、侧边栏 /algorithms 死链、视频沙箱日志无上限、插件 homepage 未过 safeHref。入队：overlay↔apps/web 跟踪镜像 5 文件漂移且 CI vendor 后比对查不出（medium-low，需 mirror 同步+CI 前置校验，workflows 属 high 只开 PR）、小猫猫 widget safeCardUrl 弱于 safeHref（low，只有 min.js 在仓）、health 内部 token `===` 比较（low）。
- #811 红 5 项、#794 红 2 项门禁步同为 file-index 漂移（旧分支），正解是 rebase 到新 main 后重生成，与维护/战略轮次协调，不在旧基点上打补丁。ready dirty 簇更新：#826 #798 #796 #792 #791 #790 #789 #788 #786 #775 #771 #767 #764（13 个）。
- 深挖轮换：已挖 scripts/ai/core/api/store（第1轮）、apps/web-overlay（第2轮）；下一轮 docker/workflows（high，只读报告+开 PR 等用户）。

### 第 3 轮 2026-12-17 18:17 CST（全球研发体系首周期，主题 K 安全/工程质量）
- 实测：main `99f86ad4`；开放 PR 33（后 +#838）；issue 3（#752/#720/#202）；dependabot 0；CodeQL 开放 9；3 台 Linux runner 全 offline（Windows online），CI 队列冻结；线上首页/health/hub 200（4.9s/1.3s/2.3s），build 仍 `b3c421dc` 旧部署，www 200 无 301（用户项不变）。第一阶段认知工程 docs 分支 `c6de7fdf` 已推送（协调线），验收 73 分 C 不通过待补齐（用户 18:22 新规：所有 PR 禁自动合并等验收）。
- 深挖（Agent 6 docker/workflows + Agent 1 镜像漂移，并行只读）：①高 diy-layout-e2e PR 触发注入真实 AUTH_SECRET；②中高 standard compose api 全网卡；③中 .dockerignore 嵌套 .env 不排除；④中低 3 workflow checkout 未 persist-credentials=false；⑤overlay↔web 5 文件真实漂移属实，CI 先 vendor 后比对查不出已提交 blob（修复分两批入任务池，apps/web 镜像同步与 workflows 前置校验均等人工）。
- 本轮交付：#830 索引冲突解掉（merge commit `d202b52d`，双亲、head 守卫；生成顺序 metrics→docs-index→file-index，--check 绿）；新 PR #838 `b53dedbc` 修①②③④（high，不合并等人工；AUTH_SECRET 若与生产同值须用户轮换）。#831/#832 同法解冲突进行中。
- 轮换：已挖 scripts/ai/core/api/store/web-overlay/docker/workflows；下一轮主题 A/B（架构逐文件补齐或竞品深研，配合第一阶段补齐重研）。
- 更正/收尾：第3轮 #831 解冲突 merge `d1ec9441` 已推送；#832 同法本地解冲突完成但推送 SSL EOF 失败、worktree 已清理，未重试——18:33 GOV-RESEARCH-002 生效（只读审计、未经批准不实施修复、禁止合并），后续周期按新规只研究/提方案，开发须用户另行批准。#838/#830/#831 均保持未合并等验收。

### 第 4 轮 2026-12-17 19:17 CST（只读锁解除后首轮，主题 D SEO + 深挖 extension/e2e/根级配置）
- 实测：开轮 main `31f402a4`（#764 19:16 合入），轮内并发线合入 #835，main 前进至 `053428b79620b072b5887bb7cb6f0dc4e3c67136`；打开 PR 39（ready 32/draft 7，含本轮新开 #843）；issue 3（#752/#720/#202）；dependabot 0；CodeQL 开放 9；3 台 Linux runner offline、Windows online，main CI queued。线上首页/health/hub 200（2.5s/0.8s/1.3s），build 仍 `b3c421dc` 旧部署，www 200 无 301（用户项不变）。本地克隆执行被安全检查拦截，本轮未运行仓库代码/测试套件，修复走 GitHub API 编辑+CI 验证，如实标注。
- PR 队列核查（Agent6，#828–#842 逐个实测）：可直接合入 0；冲突 10（#828/#830/#831/#832/#834/#836/#837/#838/#839/#840，#764+#835 连合后果）；真红 2（#829 覆盖层规范性检查、#842 门禁接线+CI整体，另 12 skipped 含真门禁不计通过）；堆叠 2（#833/#841，链 #828→#833→#841）。#832 解冲突推送确未落地（dirty、仅 1 check）。合入顺序建议：先 #828 解冲突→#833→#841 retarget 串行，再 #831/#830/#834/#839 逐个解冲突重跑，#832 重做推送等全量 CI，#836/#840/#837/#838 次之，#829/#842 先修真红。并发协调线正在处理 #828（本地 work-828 脏/冲突），本轮不抢合、不重复解冲突。
- 深挖 extension/e2e/根级配置（Agent1）：无 high 路径问题。权限面干净（storage+activeTab、host 仅 58q8.com）。本轮自修 4 项开 PR #843 `01caa614`：R1 .gitignore env 变体不忽略（密钥泄漏面）→`.env.*`+`!.env.example`；E1 newtab href 无协议白名单→仅 http/https；E2 搜索竞态→seq 比对；T3 display-mode 写锁释放不在 finally→对齐 settings/degrade。索引行数实测更新，node --check 通过，CI 排队中。
- 入队：E3 验真靠关键词前5误报未收录（中，需主站按 host 精确查询端点，跨区）；E4 api() 无超时/搜索带令牌；E5 anonId 非原子；E6 收藏连点；E7 扩展零测试（tsconfig exclude 复数 extensions 笔误）；T1 copilot 全局 AI 配置 4 project 并行踩踏+reset 不断言（中高 flake）；T2 文件锁无所有权令牌+读锁下写导航；T4 fixme 超 QUARANTINE 14 天且台账 0 登记；T5 signInAsAdmin 假绿；T6 admin-token 不吊销/撞名/trace 明文；T7 retries 覆盖+waitForTimeout 164 处；R2 playwright 密钥 `??=` 空白串不一致；R3 PLAYWRIGHT_TEST_BASE_URL 无 localhost 护栏+diy 写死 :3000；R4 NAVHUB_E2E_DB_PATH 无护栏 rmSync；R5 .npmrc 镜像/注释矛盾（决策项）；R6 esbuild 无上界/@types/node 26 错位；R7 playwright.vm.config 注释与入库矛盾；R8 devcontainer 已知缺口。
- SEO（Agent3 主题 D）：canonical 无分裂（apex/www 双 200 但 canonical/og/sitemap/robots 全统一 www）；已修待部署 3 项（robots 去 /search Disallow、首页 description 人话化、sitemap 缓存头）；详情 /site/<uuid> 无 slug 建议单独立项不本轮改；tags 473 无 lastmod 不修（宁缺勿假）；用户项 nginx apex→www 301+重部署后复测。流量无数据源不编造。
- 轮换：已挖 scripts/ai/core/api/store/web-overlay/docker/workflows/extension/e2e/根级配置；下一轮主题 A 代码认知或 B 竞品，深挖区 packages/mcp+apps 其余。未运行专项：Agent2 竞品、Agent4 AI技术、Agent5 产品方案本轮未运行。

### 第 5 轮 2026-12-17 19:47 CST（SEO 第一优先首轮，补记于 21:47 周期）
- 实测：main `efbe93c27fafa18742fdfc9793c41099c393589e`；open PR 31 / issue 4（新增 #844 SEO 中枢）；dependabot 0；CodeQL 9；Linux runner 3 offline，main check-runs 4 queued。线上首页 200/812732B/5.03s，www 200 无 301，health/hub/sitemap/robots 200，build 仍 `b3c421dc`。
- 切片：站长验证五变量 compose web 未透传确证硬阻塞，INDEXNOW_KEY 别名亦未透传；#844 认领 comment 7804930597、回链 7804961407。本地克隆检出被系统执行检查暂停，未开 PR、未绕道直推，如实标注。

### 第 6 轮 2026-12-17 20:17 CST（补记于 21:47 周期）
- 实测：main `efbe93c2` 未变；open PR 31→32；dependabot 0；CodeQL 9；Linux runner 3 offline。线上首页 200/812732B/TTFB 2.18s，www 无 301，health build `b3c421dc`，流量无数据源。
- 交付 PR #847 head `2a551d3b4c635f52e9703a53b99bb08820bfd173`：站长验证五变量+INDEXNOW_KEY compose 透传，parity 8/8、env-surface 64 变量 0 未登记、双 compose YAML 通过；CI 6 queued+1 skipped 不算通过，未合并等用户验收。#844 认领 7805681241、回链 7805734451。

### 第 7 轮 2026-12-17 20:47 CST（补记于 21:47 周期）
- 实测：main `efbe93c2` 未变；open PR 34（#845–#849 在途，A/B/C 线已认领不重复）；dependabot 0；CodeQL 9；Linux runner 3 offline；线上 `b3c421dc`、www 无 301、首页 812732B/TTFB 1.66s。
- 交付 PR #857 head `560e08a26744ddd630282c659f23f6f624f4c287`：canonical 规范域名仲裁拍板 www 为准，推翻 #846 裸域口径；#844 认领 comment 7807209430。国内直连承接页核查移交 B 线（后落地 #854）。

### 第 8 轮 2026-12-17 21:17 CST（据 #844 评论回链补记，21:47 周期）
- 交付 PR #860 `fix/seo-llms-search-20261217`：llms.txt 部署回归保留+内容重写（推翻 #846「有意下线」），/search 确认 noindex,follow + robots 放行。未合并等用户验收，CI 未过（旧基线 TS 问题，据 #844 评论 7807928726）。

### 第 9 轮 2026-12-17 21:47 CST
- 实测：main 前进至 `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`（#843 合入）；open PR 48 / issue 4；dependabot 0；CodeQL 9；4 台 runner 全 offline（Windows 亦 offline），main CI pending、CodeQL in_progress，不算通过。线上仍 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：裸域/www 双 200 无 301（812961B/812732B，TTFB 1.87s/2.25s），health/hub/llms.txt/robots 200，robots 仍 Disallow /search、sitemap 为 www 口径。流量无数据源。
- 矛盾登记：#861（全球扩容）与 #864（国内扩容）同把 tool-facts 27→30 顶到上限，不能双合，待仲裁；cycle-state.json 合并口径过期与现行禁自动合并规则冲突，勿按其执行。
- 本轮切片（#844 认领 comment 7808054213）：about/privacy/terms/drama/weather 五页补 canonical（相对路径，origin 交 metadataBase）+ pageShareMetadata og:url，canonical-coverage 守卫扩至 18 条。PR 号与 head 见 #844 回链。
- 未运行专项：Agent2 竞品、Agent4 AI技术、Agent5 产品方案本轮未运行（SEO 第一优先，状态/#844/台账三线已运行）。

### 第 10 轮 2026-12-17 22:17 CST（SEO 第一优先，sitemap 质量）
- 实测：main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba` 未变；open PR 51→52（本轮 #868）；issue 4；dependabot 0；CodeQL 9；4 台 runner 全 offline，CI queued 不算通过。线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex/www 双 200 无 301、首页约 812.8KB、health/hub 200。流量无数据源标无。
- 切片（#844 认领 7808892851、回链 7809056930）：视频 sitemap 诚实性（#863 候选①）——enrich 不再抹掉显式 `indexable=false`，sitemap/RSS/audit 与详情页 noindex 同口径；删 `qualityScore/20` 冒充 `video:rating`、硬编码 `family_friendly`/`isFamilyFriendly`；详情页 JSON-LD 无 origin 不输出、不回退假域名。PR #868 head `db1dafc3c1829300a112b4c99e107e7b7e1d3304`，6 文件，未合并等用户验收。
- 验证：vendor 镜像 vitest 守卫 5/5 + video-multi-platform-seo 15/15 exit 0；indexation-policy/video-mega-suite 过；fullscan-l-residuals 1 条 main 预存失败（plugin-presentation.ts:257，未触碰）；check-syntax 0 错误；生成物三件套 --check 全 0；推送 tree 与本地一致。vendor 刷新的已跟踪 apps/web 文件已还原未卷入。
- 未运行专项：Agent2 竞品、Agent4 AI技术、Agent5 产品方案本轮未运行（SEO 切片单线，状态/#844/台账已运行）。下一周期候选：六类详情页降级壳可索引（#863 候选②）或免费额度/商用词簇（先仲裁 #861/#864）。

### 2026-12-23 00:17 CST（fixall）
- 实测：main 轮内前移（开轮 187151d7 → e93ebc59，merge-all 清仓中）；open PR 71（draft 10）；open issue 4（#844/#752/#720/#202）；CodeQL open 11（#831/#829 覆盖 7，#345/#349/#351/#352 已于 6aebe4611 修入 main、告警待 CodeQL 在新 main 跑完关闭——轮内 CodeQL/CI 因连续合并 pending 替换未完成，如实标未完成）；dependabot 告警 0。
- 线上：www 首页 200/814296B/TTFB 1.60s（载荷仍超 600KB 预算，用户项部署后复测）；/api/health 200；apex 301→www 正常；robots/sitemap 200（旧部署 b3c421dc 口径）。
- 本轮修复（#844 认领）：apex 裸域残留收口——marketplace/publish 模板、quick-tools-drawer 与 palette-actions curl 示例、public/.well-known/security.txt 的 Contact/Canonical 改 www（#1110 扩展、#1106 health-probe 不重复）；新增守卫测试 apex-canonical-guard.test.ts 扫 src+public 防回潮。本地定向 vitest 1/1 过、变异注入 apex 即红已验。

## 2026-12-23 02:47 CST fixall 周期
- main `7a77f510ced7417101c76f957ddfa088646bd6b2`；open PR 16（draft 10）、issue 4；CodeQL 11、dependabot 0；runner 1/4 online，main CI 无成功终局。
- 队列余量=硬例外（#1020/#826 巨型树、#553 DO NOT MERGE、#690 探针）+仲裁对（#864/#854 dirty）+draft 10，无普通可合单。
- CodeQL 11 条逐条核 main 原文：#331/#332/#326/#351/#345/#252/#294 修复已在 main，告警未关因重扫未跑完；#341/#262 代码已移位待重扫；#352/#349 test 文件。
- 线上旧部署 b3c421dc 不变；首页 814,296B TTFB 1.87s；sitemap 7,640 URL 无重复全 www。
- 报告 docs/strategy/fixall-20261223-0247.md，PR 回链 #844。本地测试未运行（克隆执行被安全检查拦截）。

## 2026-12-23 04:17 CST fixall 周期
- main `5a69aecf9b39c3d018094725989ea529a75e2244` 未变；open PR 15（draft 10，ready 仅巨型单 #826/#1020、#553 禁合、docs #1310/#1311）、issue 4；CodeQL 6、dependabot 0；runner 1/4 online，main CI pending≠通过，未部署。
- 清继承债：03:17 认领的 CodeQL 6 条逐条核 main——#294/#252 修复已在 main 待重扫；#356/#355/#354（test-telemetry 通配转义+文件竞态）与 #353（apex 守卫子串口径）真实未修，本轮改代码+守卫测试开 PR，未合并等验收。
- 线上旧部署 b3c421dc 不变：www 200/814,296B/TTFB 1.54s，health/hub/robots/sitemap/llms.txt/indexnow-key.txt 均 200，apex 301→www。流量无数据源标无。
- 本地测试未运行（克隆执行被安全检查拦截，改动走 GitHub API），CI/CodeQL 以 PR 为准。报告 docs/strategy/fixall-20261223-0417.md。

> 2026-12-25 同步注：本地第3–10轮（2026-12-17）补入，与 main 12-23 三条并集，消除双份分叉。本台账已停更逐轮记录，逐轮报告见 `docs/strategy/fixall-*.md` 与 Issue #844 回链。
