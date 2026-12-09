# 站点数据质量深审与整合收官报告（2026-12-02）

范围：全站 6,149 站（深审起点）→ 6,689 站（整合收官终验，含扩站二轮 +263、扩站三轮 +348、死链两批下线 −71 等净变化）。四条深审线（简介准确性、死链复查、无证据分数补证、悬空引用清理）+ 整合收官（巡检续跑、popularity .9、purgeSite 级联补漏）。证据目录：`~/workspace/verify-logs/site-data-quality-1202/`（descriptions / deadlinks / popularity-evidence / orphans / integration）。

## 1. 简介准确性（PASS，已落地）

- 全量 6,149 站抓取对照，50 站试点误报率 0%（6/6 真阳性）；筛查标记 2,227 站逐站人工定性；未标记池抽样 100 站语义漏报 1%（残留约 40 站级，如实登记）。
- 四类确证：与站点不符 52、转型过时 106、空泛无信息 412、与站名重复 2，另文本损坏 41。
- 落地 2,903 站：人工重写 613 + 机械清理 2,290（填充尾/复述碎句/损坏截断）；待复核 64 站（反爬拦截，保留原简介）；回读 2,903/2,903 通过。
- Seko 按纠正口径：意大利 Seko S.p.A. 工业化学计量泵与计量系统厂商，简介重写为「意大利工业化学计量泵与计量系统厂商，产品用于清洁卫生、水处理与工业流程」。
- 快照：`data/backups/pre-desc-audit-1202.db`。回滚：停 API → 快照覆盖 `data/navhub.db` → 重启 API。

## 2. 死链复查（主体 PASS + 巡检收官见 §5）

- 原 broken 13+1 站处置完毕（broken 13→0）：改址 5（中国就业网、国资委、NSFC 监督委员会、科技部科研诚信、OneDrive）、恢复存活 1（Wails）、机器人墙保留登记 6（CodePen、Couchbase、Glassdoor、JSBin、Stack Overflow、Unsplash）、下线 2（码市/开源众包、公务员考试网 chinagwy.org——DNS 双路复核失效）。
- 增量 2,187 站：改址 12、下线 25（停放/售卖 11 + 死站 14）、机器人墙/TLS 受限保留登记约 67、证书过期存活登记 2。处置后 stats：sites=6385 broken=0 trashed=299。
- 补充线索定性：DramaBox 改规范域名 dramabox.com（确证）；红果短剧 hongguoduanju.com 确证官方（备案京ICP备2021028909号-43 与红果 App 同主体北京笔墨留香科技有限公司）保留；Puppeteer MCP 仓库转移至 modelcontextprotocol/servers-archived（官方归档、停止维护）；crates.io `mcp` 内容错配（2018 文件拷贝工具），改址官方 `rmcp` 并更正描述。
- 快照：`pre-deadlink-1202.db`、`pre-deadlink-1202b.db`（处置批次 c 见 §5）。

## 3. 无证据分数补证（PASS，已落地 .7；整合 .9 见 §6）

- 现查无证据 369 站深挖：补证 50 站（钉住源漏检修正 3：Turbopack 31.23、Helicone 24.84、AgentGPT 0.00 有证据；补充新版 1：Bloom 5.47；历史版 46，含牛面 28.07）；仍无证据 319 站保留 0 分 + `no_public_rank_evidence` 标记并逐站登记已深挖源。SimilarWeb 受阻、站长工具无全球名次，均如实登记未入分——零估算。
- 全量复算：.6 全集 6,149 条按钉住源重跑，6,131 条逐值一致；18 处差异全部定性（§6 修正 7 项 + 去重 max 口径 15 站保留 + Svelte Kit 迁移保留），0 未解释。
- 快照：`data/backups/pre-popularity补证-1202.db`；回填回滚 `data/popularity-rollback-2026-12-02.7.json`。

## 4. 悬空引用清理（PASS，已落地）

- 31 条全部类别①（目标站彻底删除）：health_checks 15 + category_remaps 16；删除 31、重定向 0；108 表行数对照仅两表变化、106 表零变化；悬空 31→0、零误删。
- 根因：purgeSite 清理清单不含 category_remaps（taxonomy 迁移回滚台账，scripts/taxonomy-migrate.mjs 写入）；health_checks 15 行为旧删除路径遗留。
- 快照：`data/backups/pre-orphan-clean-1202.db`。
- 代码补漏见 §7。

## 5. 全站巡检续跑与 dispose3（整合收官）

- 巡检续跑：patrol-cont 复用同一 T0 无损续跑至第 40 轮 patrol-complete，覆盖 fresh 6,359/6,384 = 99.61%（≥99.5% 达标）；巡检峰值 broken 351、failingFresh 1,054。巡检导出（2026-12-02T17:22Z）：active 6,033、broken 351、pending 1、trashed 299。
- 分诊（patrol-triage + 电脑侧 deep-probe 1,010 站 + DoH 双解析/GitHub API 二轮复核 285 站 + 终局探针 probe1–probe5）：botwall 395（broken 0）、tls 559（154）、other 341（118）、http404 37（31）、http5xx 29（17）、conn 26（15）、dns 18（16）。电脑本地 DNS 为代理 fake-IP（198.20.x.x）不作存活证据；VM 出网被拦，第二视角改走 DoH 双解析 + GitHub API + 文本搜索。
- 处置决策（decisions.json，make-manifest 覆盖校验 351/351）：reactivate 244（机器人墙/维护页/DNS 存活 TLS 受限/证据不足不下线）、urlfix 90（探针重定向与搜索确证改址，含 DramaBox、QStash、Puppeteer/crates 归档改址）、del 41（确证关停/域名出售/与现存条目重复合并）、descfix 33 + 先行 descfix 2（crates.io rmcp、Puppeteer 停维护登记）。与现存健康条目同产品的旧条目按全站去重口径删重复（东奥题库、HDRI Haven、文汇网、大瀚猎头、混元视频、中国军网 chinamil、盒马 freshhema 等），逐条理由见 dispose3-manifest。
- dispose3 落地：快照 c `pre-deadlink-1202c.db`（141,627,392 B，sha256 11e55c10cc9d39e9a3a4d644891544973162a7e856cfed068a3baae4da9e2ecb）；扩站三轮入库（348 站）完成后才执行写批次，写前重新导出核对漂移 0。首跑撞 API 限流（429）完成 reactivate 149；补跑 dispose3b（节流 + 429 退避）完成 reactivate 95/95、urlfix 86/90、复查后 forceActive 5；dispose3b2 补 urlfix 4（Monarch Money、蜻蜓 FM 成功；Godly→recent.design、当代电影→cfa.org.cn 撞全站去重守卫 409——现存 Recent、中国电影资料馆条目已覆盖，dispose3d 按重复删除）与 del 3；dispose3c/e/f 扫尾复查误判（见下）。生效合计：reactivate 244、urlfix 87、del 44（决策 41 + 转 del 3；trashed 299→343 恰 +44 佐证）。descfix 先行 2 + descfix2 30 落地，3 项因站点已删跳过（东奥题库、Godly、当代电影）。
- 复查误判根因与扫尾：urlfix 后 API 复查大面积 broken，health_checks 错误统一为「Client network socket disconnected before secure TLS connection was established」——API 健康检查走巡检 DNS（8.8.8.8）直连 IP 做 TLS，电脑网络对直连 TLS 做 SNI 过滤重置；代理路径直探则正常。属巡检路径受限、非站点死亡。dispose3c 直探 68 站：19 转 active、47 因电脑代理（Karing）休眠后节点失效全 ECONNRESET（重启 Karing 后恢复）；重跑 31 转 active、16 仍失败；dispose3e 长超时重试 + GitHub API/DoH 佐证转 active 12；dispose3f 第二视角（文本抓取/搜索）确证 Alignment、Superstream、半岛电视台中文网存活转 active，码市 codemart.com 多源确证已停止运营（2026 盘点：官网仅剩停运公告）转 del——纠正先行 urlfix 决策。
- broken 前后对照：13（深审起点）→ 0（主体处置后）→ 351（全站巡检峰值）→ 68 → 47 → 16 → 4 → **0（终验，实况站 6,689）**。逐站对照表 integration/broken-before-after.md（351 站全覆盖、无决策 0）。证据：integration/patrol-export.json、verdicts.json、decisions.json、dispose3-manifest.json、dispose3*-run.log、dispose3*-result.json、probe*-result.json、live-export-final.json。
- 遗留 ISSUE（巡检路径受限）：本网络下 API 直连 TLS 健康检查会把 SNI 过滤重置的存活站重新标 broken（PATCH 转 active 不清零 consecutive_failures），未来巡检可能复发。建议 guardedFetch 直连 TLS 失败时回退系统解析器/代理路径复探再定性——产品级修复超出本线范围，待 William/主聊定夺。

## 6. popularity 整合版 .9（原定 .8，扩站三轮已先行落地 .8，本线增量对齐为 .9）

- 基线：扩站三轮 .8（2026-12-03.8，6,780 条 = 扩站二轮 .7 的 6,410 + 三轮 348 新站 + 22 种子条目；与 .7 逐值比对 added 370 / removed 0 / changed 0，三轮 348 站分数与打分 CSV 逐值一致）。
- .9 合并：补证 50 站整条取补证线 .7 条目（保留 pin 旗）；修正登记错误 7 项（ACE-Step 68.26→50.33 补 platform_catalog 折扣；微医→weiyi.com 0/T0、Wox→wox.one 10.24、Roomote→roomote.dev 18.12、SciSpace→scispace.com 39.86、Microsoft To Do→todo.microsoft.com 66.61 五站迁移重算；国家公务员局 tier T5→T4）；移除回收站 25 站；id 重映射 417 条（种子 nav- id 按唯一 URL 对齐实况 UUID，含 dispose3 改址别名，pins 对象同步重建）；与 dispose3 后实况存活集求交（移除下线 44 站与非实况种子条目 22 中 21 条，xmind.cn 按 URL 重映射保留）；URL 同步实况 377 条，host 变化 71 站（dispose3 改址 65 + 并行线改址 6）逐站以 06_score_any.py 钉住源重算（证据 urlfix2-scores.csv + urlsync6-scores.csv；DramaBox 35.60、QStash 20.32 与先行重算一致）。
- 全量复算校验：.9 条目 6,689 = 终验实况站数；与 .8 基线逐条比对，变更 1,013 条全部落在枚举内（evidence50 50、fix7 7、remove-recycled25 25、id-remap 417、remove-nonlive 66、url-sync 377、url-sync+rescore 71），0 未解释；pin 20 站分数与 .7 逐值不变；实况存活站无条目遗漏 0。证据 integration/v9-verify.log、v9-changes.json。
- 回填落地：快照 `pre-popularity-9-1203.db`（145,031,168 B，sha256 4005a7a134e8a84ea36a10d60179bd62d40326dd99c847a66fe32b8e3aea1c42）；实况树 `apps/api/src/popularity-data.json` 同步 sha256 95bd7726dd192dd62779aee85958612feba655c277b09813b94d840fa4dc9174 与 .9 一致；popularity 回填 id 命中 6,689、changed 119、未匹配 0（与预期对账：score/tier 变更预期 108 中 105 项 score 变更 + 13 项 source-only 变更 + tier-only 项不写库，418 项 id 重映射条目 DB 已正确未计 changed，0 未解释，见 integration/popularity-rollback-9.json）；category align moved 157、sort changed 0；三重放 changed 全部 0。align 数据集 49 个 nav- 条目与 sort 数据集 5 个类目在实况无匹配，为数据集既有属性（条目已下线/类目已调整），未做处置。

## 7. purgeSite 级联补漏（代码）

- 复核全部站点引用列（driver 双 DDL + migrate 版本表）：原 purgeSite 覆盖 site_tags / site_facets / site_relations / embeddings / site_radar / site_archives / health_checks / favorites / collection_items / events。
- 新增物理清理：category_remaps（回滚台账，硬删后永不参与回滚）、site_prices、watch_entries（platform_site_id）、site_id_aliases（双向）；site_reports / submission_owners / submission_reviews 已有 FK CASCADE，显式删保证双库一致。
- 指针型只断链：site_discovery_candidates.site_id 置空（不 resurrect 已审核候选回待审队列）；wanted_searches 被通知站点消失后重新 open。
- JSON 型引用复核不改：comparison_snapshots.site_ids 为历史快照内容；user_profiles 的 visited/favorite_site_ids 为可重建画像缓存（读路径按现存站点过滤、重建即收敛）。
- driver 双 DDL 补 category_remaps 建表（与 taxonomy-migrate 脚本同形、IF NOT EXISTS 幂等），使 purgeSite 可无条件清理。
- R7：新测试 `packages/store/test/purge-site-cascade.test.ts` 在旧实现下必红（category_remaps 残留 1 行），修复后绿；dispose3 全部删除落地后悬空复查（orphan-probe3，2026-12-03）hcMiss/crMiss 仍为 0。

## 8. 待复核登记（不硬处置）

- 伊对 yidui.com（851c11c2…，证书 CN=127.0.0.1 异常，本轮 reactivate 登记）与 yidui.net（nav-00856e5c8f88）：证据不足判断是否同一站，未合并，待 William 瞄一眼。
- 蓝字典AI求职（nav-8c1c184f5c09）、Cliclic AI（nav-995a9c4c7f7d）、响指 HaiSnap（nav-2060db196279）：待复核保留。
- 数眼智能AI / XCell / 腾讯交互翻译：证书过期但存活，登记保留。
- Puppeteer MCP Server 已改址至官方归档仓库并登记停止维护；后续是否下线（有 Playwright MCP 等替代）留 William 定夺。
- QStash 改址 upstash.com/qstash（官方产品页确证）；电脑网络对 upstash.com TLS 不可达（DNS 可解析、连接失败），巡检健康检查在该网络下可能持续 failing——属网络受限保留口径，非站点死亡。
- 证据冲突组（公开 DoH NXDOMAIN 但国内网络路径有服务器应答、备案有效，本轮 reactivate 保留）：场库 Vmovier、妈妈帮、有缘网、高工智能汽车/高工锂电（gg-lb.com）；新媒体管家 xmt.cn（www 子域已撤，产品在营证据为第三方测评）。请 William 复核这五站的保留处置。
- 合并处置（请 William 复核）：国泰君安改址国泰海通证券 gtht.com、海通证券条目下线（合并重复）；快手快聘与 BOSS 蓝领专区下线（网页入口已撤、App 为主，与快手/BOSS 直聘条目重复）；正面连接下线（品牌在微信/腾讯新闻更新，独立官网已下线无可链站）；上海网络辟谣下线（piyao.jfdaily.com 已撤，辟谣平台为上观新闻频道栏目，与上观新闻条目重复）。
- 巡检 TLS 直连路径受限（§5 遗留 ISSUE）：guardedFetch 直连 TLS 失败回退复探的产品级修复方向，待定夺。

## 9. 回滚总览

| 批次 | 快照 | 回滚 |
|---|---|---|
| 简介 | pre-desc-audit-1202.db | 停 API → 覆盖 data/navhub.db → 重启 |
| 死链 13+1 | pre-deadlink-1202.db | 同上 |
| 死链增量 | pre-deadlink-1202b.db | 同上 |
| 巡检后处置 | pre-deadlink-1202c.db | 同上 |
| 补证回填 | pre-popularity补证-1202.db / popularity-rollback-2026-12-02.7.json | 整库覆盖或 `--restore` 只回滚 popularity 三列 |
| 悬空清理 | pre-orphan-clean-1202.db | 同上 |
| .9 回填 | pre-popularity-9-1203.db / popularity-rollback-2026-12-03.9.json | 整库覆盖或 `--restore` 只回滚 popularity 三列；实况树 popularity-data.json 同步回 .8（pre-sync sha256 d5e12c34…） |
