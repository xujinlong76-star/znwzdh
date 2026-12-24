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

## 2026-12-23 19:17 CST fixall 周期
- main `a010d5bf2a66909b129e4d0f553f11913575fb23`（#1372 合入）；open PR 22（ready 11/draft 11）、issue 7（新增 CD 回滚告警 #1364/#1366/#1373）；CodeQL open 1（#252，修复 PR #1360 在途）、dependabot 0；runner 1/4 online（Linux 3 台 offline）；main 头 CI pending/CodeQL queued/E2E in_progress，未终局不算通过。#1323 基线集成已于 17:19 合入。
- 线上旧部署未变（回滚成功）：www 200/741,677B/TTFB 2.66s，apex 301→www，/api/hub/sites 200。流量无数据源标无。
- 本轮修复（#844 已认领）：CD 三次回滚根因=服务器 deploy-entry 旧版未传 --web-tar，atomic 空值失败（run 51317266865 日志实证，SSH/scp/密钥正常）。scripts/ops/deploy-atomic.sh 加按 --sha 缺省推导+早失败（白名单校验不放宽），docs/CI-CD-PIPELINE.md 加服务器双脚本同步清单。本地 bash -n + 4 用例实测过（推导/早失败/坏路径拒绝/api 推导）。
- 用户项：服务器同步 deploy-entry.sh + deploy-atomic.sh 并核 sha256（命令见 CI-CD-PIPELINE.md 第六节），同步后再触发真部署；PR 逐单验收不自动合并。
