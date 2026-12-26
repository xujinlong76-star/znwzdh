# 58q8 全员审核与上线规则（候选定版稿 v1.0-rc.2）

> **状态：ISSUES / 候选定版稿（`v1.0-rc.2`，单44 返修更新），待 Muse 独立复核与签收，尚未正式生效。**
>
> - **适用范围**：仓库 `xujinlong76-star/znwzdh`，主站 `https://www.58q8.com`（裸域 `58q8.com` 301→`www`；旧域兼容口径见 §11.3）。
> - **起草与独立性声明**：本稿由重力 / Antigravity（Gemini）按「单42」编制，针对 William 提出的核心关切——**「没把握用重力写规则，Muse 按规则审核，怕光做不见效果」**——把“完成”“可上线”“用户可见”拆成不可混同的硬门槛。**起草者自检不等于批准生效**；本稿必须由未参与起草的 Muse（及对应领域负责人）独立核实、回放 §12 正反例并签收后才可转正。
> - **基线锚点（2026-12-25 UTC 实查，复用前须重核）**：
>   - 远端 `github/main`：`898b606c44315106f16eafa3007243bb60aba5d5`（`git -c http.sslVersion=tlsv1.2 ls-remote github` 核得）
>   - 远端 `github/live-sync-1204`：`52b5e069721411ac684e5ec594bb48f0c686eb1e`
>   - 本机参考原件（**工作区未入库 `github/main`，非远端受控文件**）：
>     - `58q8-Muse审核规则定版指令.md`（6,946 B，SHA-256 `d04d31f1bafaf8cc7a0c56253074ce70033252338628ee2f97acd0b3f4c915e2`）
>     - `58q8-审核方案-a231a70d5.md`（93,661 B，SHA-256 `c8e11db772de79908c002082a573a4663f9fac5cb546afb429b92821e02adf34`）
>     - `58q8-独立试审-5e741edae-a231a70d5.md`（41,859 B，SHA-256 `32a7bfbe3757c08d0c29877fb8948af08695163acdf84129c75857897294eaf5`）
>     - `58q8-开发进度总表.md`（45,817 B，SHA-256 `d0ec13ad9e8e0e1d5a9e665ba23755b522d19727739d53eadfd84cf4cae2088c`）
>     - `58q8-998-SEO-Table-a231a70d5.md`（69,230 B，SHA-256 `e16480d149d86a262db9f6488901954dd1deec1ba8f65202e2c66c7a1932be11`）
>     - `58q8-ABCD-a231a70d5.md`（36,172 B，SHA-256 `f2a7c520d2405893c27640edb1aaf9ffe05280feeccdec6c77064c3d8aa8a362`）
> - **四条绝对红线（全员适用，零例外）**：
>   1. **远端 GitHub 先核**：开工、建 PR、复核、合入、部署前必须用 TLSv1.2 向 `github` 实查最新引用，禁止拿本地缓存、旧快照或聊天转述当基线。
>   2. **禁 `--no-verify`**：严禁使用 `git commit --no-verify`、`git push --no-verify`、`NAVHUB_SKIP_PRECOMMIT=1`、`NAVHUB_SKIP_PREPUSH=1` 绕过门禁；依赖缺失就补依赖重跑（旧文档豁免口径冲突见 §11.3）。
>   3. **零假数据**：禁止编造测试输出、评分、访问量、来源、SHA 或「已实跑」声明；合成夹具与真实数据分栏标注；无数据写「待证」，不填 `0`。
>   4. **未合并未部署不写已上线**：严格执行 `'进行中' | '已合并未部署' | '已上线'` 三态；只有部署成功且公网回读用户可见后，才允许标为「已上线」。
> - **权威关系**：本稿整合 `github/main:AGENTS.md`、`docs/CODE-REVIEW.md`、`docs/TESTING-STRATEGY.md`、`docs/RELEASE.md`、`docs/DEPLOYMENT-RUNBOOK.md`、`docs/CI-BRANCH-PROTECTION.md`、`docs/GATES-OPERATIONS.md`、`scripts/deploy-accept-verdict.mjs`、`scripts/check-generated-not-in-pr.mjs` 与上述本机参考稿。遇口径冲突时**一律取严**，并在 §11.3 显式留痕，不静默删旧条款。

---

## 1. 一页速查（Muse 每轮先读）

| 步 | Muse 执行动作 | 硬停止条件（命中即停） |
|---|---|---|
| 1 核远端 | 用 `git -c http.sslVersion=tlsv1.2 ls-remote github` 取 `main`、目标分支、`PR head/merge`，登记完整 40 位 `B/H/M/C/P` 与材料 SHA-256 | 认不清受审对象、错仓/错分支、无权限 → `BLOCKED` |
| 2 定分档 | 按 §2 判风险并集（A/B/C/D/E），核 `docs/specs/` 六节、五要素、唯一 `owner/worktree/branch` 与独立审核人 | 作者自审、协调者代写、串单、无受控规格 → 退回开工 |
| 3 验实物 | 按 §4 读磁盘字节、Git 对象、原始命令 + `argv` + `stdout/stderr` + `exit code` + 分母明细 | 只有自述、空文件、旧 SHA、零收集 exit 0、缺日志 → 不计通过 |
| 4 跑反例 | 按 §6 做「复现 → 红 → 绿 → 变异 → 恢复」，双镜像同测，校验语义守卫不被注释/等价写法骗过 | 报错原因不符、守卫未杀变异、源码删字样漏检 → `ISSUES` |
| 5 走旅程 | 按 §5 实点交互、见请求、查落盘、重开复读；受影响页面跑 `390/768/1280/1920 × editorial/atelier` 双风格矩阵 | `60→60`、晚到信号留空态、翻不过第 101 条、200 空壳零卡、缺 1280 → 不放行 |
| 6 核数据/CI | 真实与合成分离；核 `ci-passed` 现行 **14** 项 `needs`、分片、PG 真跑（非 skip）、红账与覆盖率 ratchet；核方案 B2 禁带三件套 | CI 排队/失败/取消/非 `docs_only` 跳过、PR 带生成物三件套 → 合入 `BLOCKED` |
| 7 控上线 | 仅在另获授权后按 §7.4–§7.5 执行：`main`/`live-sync-1204` 对齐、增量原子切换、分层判据 `0/2/3`、公网回读三信号 + 核心路由 + CSS + 真浏览器 | 缺双服务实物/真实迁移账/回滚演练、`VERSION_BAD` → 停并按预案回切 |
| 8 认效果 | 按 §3 逐级认定 `L0→L4`，核对总表与 `changelog-data.ts` 三态、`scope: '内部'`、观测窗 | 越级写「已上线」、把内部文档算用户可见收益、无数据填 `0` → `ISSUES` |
| 9 出回执 | 首行仅用 `PASS` / `ISSUES` / `BLOCKED`；列齐全部缺陷、全部 `GAP-ID`、证据清单 SHA-256；新 push 自动废止旧 verdict | 缺证并入通过数、跳过项算 PASS、未列尽全部问题 → 回执无效 |

**三档工单结论（唯一口径）**：
- `PASS`：仅对**本轮授权阶段 + 绑定完整 SHA** 成立，全部必需项 `VERIFIED`、阻断为 0、无遗留 defects。
- `ISSUES`：存在至少 1 条可证伪缺陷（`NOT VERIFIED`），需列出全部缺陷与复审条件。
- `BLOCKED`：权限、依赖、环境、证据或安全前置不足（`INCONCLUSIVE` 或硬阻断）。**同时存在缺陷与硬阻断时，首行写 `BLOCKED`，全部缺陷仍须完整列出。**
- 未授权的下游阶段统一写「**未授权，未执行**」，不得省略、也不得偷换上游阶段范围。

---

## 2. 完成定义（DoD）与任务分档

### 2.1 十一阶段状态机（不可跳阶、不可跨阶认领）

```text
研究 → 规格 → 实现 → 验证 → PR → 独立复核 → 合并(C) → 部署(P→C) → 公网回读 → 效果观察 → 收口
```

任何交付只有在其所处阶段**全部退出条件满足**时，才允许宣布该阶段完成：

| 阶段 | 进入条件 | 退出条件（完成定义） | 禁止跨阶声称 |
|---|---|---|---|
| 研究 | 明确工单问题与基线 SHA | 原始来源/快照/差异表留痕，缺证标「待证」 | 研究报告 ≠ 功能开发完成 |
| 规格 | 完成去重并确认无现成实现 | `docs/specs/SPEC-<功能名>-<YYYY-MM-DD>.md` 六节齐备且登记 `docs/specs/README.md`，三签或授权人确认 | 无规格不得开工 |
| 实现 | 唯一 owner、唯一 worktree、唯一分支、写锁已核 | 最小改动自洽、无他人 hunk、双镜像一致、≤400 行（锁与生成物另计）或已批拆分 | 写完代码 ≠ 验证通过 |
| 验证 | 固定基线与候选 SHA | §6 五状态 + 对应档位单测/集成/E2E/类型/构建/覆盖率实跑留证，无 `--no-verify` | 本地测试绿 ≠ CI 绿 |
| PR | 远端分支已推且无生成物三件套 | 按 `.github/pull_request_template.md` 填齐（含 6 项本仓特别字段），`pr-generated-artifacts` 与 `changes` 判定准确 | 开 PR ≠ 可合并 |
| 独立复核 | PR Ready for review，CI 终局 | 非作者实跑关键项 + 领域负责人签批 + 零未解决 🔴（🟠 ≥3 同样打回）+ 绑最新完整 SHA | CI 绿 ≠ 独立复核通过 |
| 合并 | 独立复核 `PASS` + `ci-passed` 绿 + 明确合并授权 | 串行合并得 `C`，重核 `C` 的主干 CI、迁移注册与生成物（方案 B2 由 regen workflow 后置重出） | **已合并 ≠ 已上线** |
| 部署 | 单独发布授权 + `P` 与台账实证 + 回滚演练就绪 | 增量原子切换，`deploy-accept-verdict.mjs` 返回 `0`（`VERIFIED_VERSION`）或按 §10 处置 `INCONCLUSIVE`，清理临时包 | 部署脚本 exit 0 ≠ 用户可见 |
| 公网回读 | 部署完成且缓存已按规清理 | §7.5 全项 200、三信号同取无降级、CSS 全 200、真浏览器 0 报错、`build.sha` 吻合 `C` | 单次 `curl /` 200 ≠ 公网验收完成 |
| 效果观察 | 公网回读 `PASS` | 按 §3 冻结观测指标与窗口（缓存周期 / 7 / 14 / 28 天），真实读数回填，无数据写「待证」 | 上线 ≠ 有效果 |
| 收口 | 对应阶段台账已更新 | 总表与 `changelog-data.ts` 同步至真实状态、证据封存、残留归零、通知发布群（若授权） | 聊天汇报 ≠ 台账闭环 |

### 2.2 五档风险分级（取最高档并叠加所有适用项）

| 档位 | 触发范围 | 最低必需检查与证据 | 签批要求 |
|---|---|---|---|
| **A（高危/控制）** | 生产部署、数据库迁移、真实数据写入、鉴权/权限、恢复、CI 门禁、依赖锁（`GLOBAL_FILES`）、发布或**全员审核规则** | §4/§6/§7 全适用项；逐行审 diff、启动副作用与回滚路径；迁移需离线物理副本 + SQLite/PG 双方言 + 事务故障矩阵 + 备份还原演练；门禁与规则需反向证伪坏输入 | Muse + 独立领域负责人双签（涉库加 DBA，涉生产加发布负责人与用户明确授权） |
| **B（功能/API）** | 业务代码、API 路由、跨包接线、搜索/推荐、非纯视觉交互 | 契约逐项、L2/L3（成功 / 4xx 含 `reason` / 401-403）、真实端到端、断网与重试、§6 五状态、覆盖率；含 UI 叠加 C | 非作者工程复核 + Muse 终审 |
| **C（前端视觉/交互）** | 布局、样式、文案、动画、双风格、移动端适配、筛选/分页交互 | §5 四档视口 × 双风格基线与候选、真点/键盘/焦点/遮挡/资源/水合、`elementsFromPoint`、URM 逐档对比（无受控量表时不造分） | 非作者前端/设计复核 + Muse 终审 |
| **D（数据/内容/SEO）** | 站点入库、候选名单、标签、翻译、排名、外部事实、SEO 策略 | CSV/JSON 全文双向解析、逐 rowId 全库/批内/在途/别名查重、100% GET 存活与内容核验、来源/日期/地域可复核、20% 冻结摘要抽检（整行与标签精度均 ≥95%，严重错 0 容忍）、`seo-index-loop` 与真实 HTML | 非采集者数据/内容复核 + Muse 终审（写库升 A） |
| **E（纯文档/计划）** | 普通 Markdown、研究记录、交接报告 | 全文逐段核路径/命令/数字/分母/SHA/链接、无秘密、无越权、无静默删旧规则、另一个人可复走。**凡控制发布、CI、安全或审核的文档按 A 档加审，禁止按扩展名降档。** | 非作者读者复核 + Muse 终审（控制类加领域签字） |

> **隔离与回避铁律**：作者不得自审；协调者不代写实现（若改 1 个实质 hunk 即转为共同作者，必须重派独立审核）；同一人不得重复占用两枚独立签字；**Muse 若参与制作某交付（含本规则终版改动），该交付必须交由无作者关系的第三方复核人签收**。

### 2.3 各实施线附加必查（一视同仁，不设特权）

| 实施线 | 在共同门槛上必加的实查 | 必退示例 |
|---|---|---|
| **重力 / Antigravity（含本稿起草方）** | 开工与收工各盘一次 `git status`、`numstat`、未跟踪与忽略路径，逐项归属（源码/镜像/截图/生成物/临时/他人）；严禁拿历史文件堆数冒充现状；§5 八格矩阵必含 `1280` 宽；本稿未获 Muse 签收前不得宣称「已生效」 | 只报“清理完成”不出前后路径差；缺 `1280` 用 `1440` 替；`60→60` 仍标 `PASS`；自草规则自宣生效 |
| **GPT** | 计算报告、入口脚本、模板、补丁与目标前后 SHA-256；审完脚本再在固定 HEAD 隔离跑 `check/apply/reverse/check`；注入错 HEAD、占用锁、他人已改、间接锁漂移；原 PR 的 CI 不得套给补丁树 | 只测原 PR 11 绿未跑新守卫 19 红；合成 MMDB 冒充生产定位；注释骗过字符串预检 |
| **DSH 12 人团队** | 冻结 12 行台账（成员 ID/模型/任务/worktree/H/权限/回信/实物/复核），未分配亦标明；核群权限（`review` 会拦非 shell 工具为 manual，须用 `danger-full-access` 群且禁选 DeepSeek Account）；遇 401/402/超时换通道不重试同通道，验活读回真实生成 | 组长汇总顶替个人证据；排队冒充已跑；未决审批 >0 仍记完成 |
| **豆包 / Gemini / dot** | 按绝对路径核文件字节、UTF-8、首尾与中段、解析条数、`git ls-tree` 核声称已入库的 `H`；CSV/JSON 按 rowId 双向差集；桥状态用同刻只读信号与新鲜回执交叉核实，单次超时记缺证 | 只在聊天贴摘要；行数相等但 ID 不同；标题冒充知名度来源；无提交权限却称已入库 |

---

## 3. 效果可见判据（直面「怕光做不见效果」）

> **核心原则**：任何工作都必须回答两句话——**「现在卡在 L0–L4 哪一层？」** 与 **「用户打开 `https://www.58q8.com` 到底能看到/感觉到什么变化？」** 不得把 L0/L1 包装成 L3/L4。

| 层级 | 定义 | 必需证明物（缺一不可） | 对用户是否可见 | 反假完成示例（必退） |
|---|---|---|---|---|
| **L0 仓库交付** | 代码/文档/数据已落在分支或隔离补丁 | 完整 `H`（或补丁 SHA-256 + 基底 SHA）、命令输出、exit code | ❌ 不可见 | 本地写完代码就报「已完成」 |
| **L1 已合入 main** | 经独立复核与 `ci-passed` 绿灯合入 `github/main` | 合并提交 `C`、`ci-passed` run/attempt、PR 链接 | ❌ 仍不可见（未部署） | 合入 main 后在群里/changelog 写「已上线」 |
| **L2 制品部署生效** | 增量构建已切换至生产 `web`/`api`，进程与缓存已刷新 | `deploy-accept-verdict.mjs` 输出 `VERIFIED_VERSION`（exit 0）、`build.sha == C`（且 `status != degraded`）、`main.mjs`/`.next` 校验指纹、`/api/ready` 200 | ⚠️ 仅服务端就绪 | 部署 workflow 只有 plan job 绿、真部署 skipped 却报「已发布」 |
| **L3 公网用户可见** | 匿名/测试账号访问 `https://www.58q8.com` 实际见到目标功能且无退化 | 公网回读记录（UTC、URL、HTTP 200、字节与正文摘要、CSS 全 200、三信号无降级、真浏览器 0 console/hydration 报错、变更点前后可见截图或实点录像/步骤）、`/api/similar` 等核心接口 200 | ✅ 功能可见（但尚无长期效果结论） | 首页 200 但目标入口仍是旧文案、裂图 `naturalWidth=0`、或分类页 200 空壳零卡 |
| **L4 效果可观测改善** | 真实指标相对可比基线出现统计可复核的变化 | **基线值 + 观测值 + 同口径定义 + 时间窗 + 样本量 + 排除干扰说明**（见下表） | ✅ 效果已证 | 上线当天就写「流量提升」「用户满意」「SEO 见效」 |

### 3.1 L4 分类观察窗与硬判据

| 变更类别 | 最短观察窗 | 必报指标（无数据源写「待证」，禁填 `0`） | 生效判据 |
|---|---|---|---|
| **缺陷修复（如 `badge.svg` 404、`/admin` localhost 回跳、空壳零卡）** | 切换后立即 + 1 个缓存周期后 + 24h | 目标路径错误率 / HTTP 状态 / `naturalWidth` / 重定向目标 | 复现路径由坏变好，相邻路径 0 新回归 |
| **性能/载荷（如 TTFB、HTML 体积、首屏 JS）** | 冷态与热态各连测 **3 次**（禁止单次首访定性慢/快） | TTFB、总耗时、未压缩与 gzip 字节、卡数、交互可响应 | 同条件冷暖分开对比不退化；不得删卡、改 TTL 或填充字节换数字 |
| **搜索/推荐/用户旅程（Q1–Q4 / R5）** | 隔离回归立即 + 上线后 7 天 | 金标 NDCG/MRR/Recall、延迟 P50/P95、首访成功导航率（分子/分母/去重口径） | 浏览器发送、服务端接收、聚合报表三端对得上 |
| **采集与新鲜度（D1）** | 立即触发 1 次 + 48h 定时窗口 | 触发 HTTP 码（防 401/301）、有效处理数、合法空批原因、`publishedAt` 当日增量 | 连续定时成功且新鲜度告警恢复 |
| **SEO / 收录 / 增长（S1–S12）** | **第 0 / 7 / 14 / 28 天** 四个节点 | 站长后台提交/抓取/有效索引/展现/点击（品牌与非品牌分列），对照上一可比窗口 | 只有验证标签不算接通；第 0 天不得宣称流量收益 |
| **内部工作（文档、守卫、研究、重构、审核规则）** | 不适用 L4 用户指标 | 门禁是否能拦住对应坏输入（变异红/绿）、重复返工/事故是否归零 | **强制标 `scope: '内部'`**，不得充当用户可见进度 |

---

## 4. 证据标准与版本锁定

### 4.1 开工先取版本（命令占位符 `B/H/M/C/P/N/FILE` 须替换为实查完整值）

```powershell
# 1) 强制 TLSv1.2 核远端（禁跳过）
git -c http.sslVersion=tlsv1.2 ls-remote github refs/heads/main refs/heads/TARGET refs/pull/N/head refs/pull/N/merge
git -c http.sslVersion=tlsv1.2 fetch github main

# 2) 本地工作树与对象核对
git rev-parse HEAD
git worktree list --porcelain
git --no-optional-locks status --porcelain=v1 --untracked-files=all
git diff --cached --name-status
git merge-base B H
git diff --no-renames --name-status B H
git diff --no-renames --name-status B...H
git diff --name-status -M B...H
git diff --check B...H
git rev-parse "H^{tree}"
git show -s --format="%H %T %P" M
git ls-tree -r H -- FILE
Get-FileHash -Algorithm SHA256 -LiteralPath 'FILE'
```

- `ls-remote` 无匹配也可能 exit 0，必须逐项核输出非空且唯一。
- 全量盘点开放 PR 时须分页至无 `next` 并与 `ls-remote "refs/pull/*/head"` 逐号核对；后者含已关闭 PR，**不可直接拿行数当开放 PR 数**。
- 无提交的本地补丁，绑定口径为：`完整基线 SHA + 文件清单前后 SHA-256 + 补丁 SHA-256 + 重放结果`，禁止写成 Git 已提交。

### 4.2 证据包最小结构（按轮新建，不覆盖失败轮）

默认建议落盘在受控证据目录（如 `D:\Codex\58q8\audit\YYYYMMDD\工单ID\PR-N或LOCAL\完整H\rNN-UTC-审核人\`；若目标盘未挂载或未授权，必须如实报告缺口，不擅自写脏共享树）：

| 路径 | 必备内容 |
|---|---|
| `00-scope.md` / `01-source.json` | 工单全文、AC 清单、档位、角色隔离证明、UTC、`B/H/M/C/P`、`tree`、依赖锁摘要、Node/pnpm/浏览器版本、规则版本与摘要 |
| `commands/<AC>-<seq>.argv.json` / `.stdout.log` / `.stderr.log` / `.exit.txt` | 原始命令与参数、cwd、非秘密环境、起止时间、**实际子进程退出码**、完整输出（长输出先落文件再读，防流式吃掉失败门名） |
| `tests/` / `ui/` / `data/` | JUnit、覆盖率 JSON、反例 diff、Playwright trace、DOM 快照与提取 ID、截图（命名 `AC-路由-风格-宽x高-状态-before|after-序号.png`）、数据逐行差集 |
| `integration/` / `release/` | 写锁登记、CI run/job/attempt、实际检出 SHA、增量清单、双端指纹、回滚演练与公网回读记录 |
| `verdict.md` / `SHA256SUMS` | 先封存所有原件与 verdict，再按相对路径排序逐一计算 SHA-256（**摘要文件不得自引用**） |

- **退出码与计数铁律**：不能取管线末段显示命令的 0；日志必须交代 `总数 / 运行 / 通过 / 失败 / skip / todo / quarantine / retry / 漏片`。**exit 0 但零扫描、零收集、含必需 skip 或断言未执行，一律不通过。**
- **UTF-8 与字节安全**：Windows 下读写 UTF-8 禁走 PowerShell 默认文本往返，优先 Node `fs` 或 `Get-Content -Encoding utf8`；含 `$'` 的改动禁经易吞序列的传递，落盘后按字节核验。
- **秘密脱敏**：命令、日志、HAR、截图严禁打印令牌、Cookie、连接串、`AUTH_SECRET`、`CRON_SECRET`、`NAVHUB_INTERNAL_TOKEN`、完整凭据 URL 或原始 IP。误含秘密立即隔离并按安全流程处理。
- **以下材料一律只能作线索，禁单独作通过证据**：作者自述、单张无上下文截图、旧 SHA 批准、前端自报计数、原 PR CI（冒充补丁树）、仅 `ok:true` 的 `/api/health`、带缓存的缩略图、未验证链接。

---

## 5. 真机旅程与前端验收

### 5.1 真机 vs CDP 仿真边界

- **CDP / Playwright 无头浏览器**须标明「仿真」并记录 Chrome 版本、CSS 视口、DPR、触控模拟与网络条件。
- **移动端交互、软键盘弹出、安全区、固定底栏、惯性滚动、iOS 输入不放大**等设备专属问题必须经**真机**重走，严禁把 CDP 改称为真机。
- 禁止用脚本直接改 DOM、`localStorage` 或调用内部 handler 冒充用户操作；必须在隔离测试栈（独立库 + 测试身份 + 确认 API 指向测试栈）用真实可见控件完成动作。

### 5.2 四档视口 × 双风格矩阵（每个受影响页面/状态候选至少 8 张）

| CSS 宽 × 建议高 | 必查重点 | 必做交互 |
|---|---|---|
| `390 × 844` | 单列、固定底栏、软键盘、触控目标、横向溢出 | 真触摸点按、输入、滚至末条、焦点与安全区 |
| `768 × 1024` | 断点切换、侧栏/菜单折叠 | 打开筛选、转屏/调宽、返回，控件不丢失 |
| `1280 × 800` | 常规桌面密度、换行、悬停态 | 鼠标 + `Tab/Enter/Escape`，菜单关闭焦点归位 |
| `1920 × 1080` | 超宽留白、最大宽、列对齐、吸顶 | 滚动、开浮层、切风格，内容不漂移 |

- **双风格**指 `editorial` 与 `atelier`（**不是**明暗模式），必须实点切换控件，核 `aria-pressed`、`html[data-visual-style]`、计算样式与刷新持久化。
- **禁止以 `1366`/`1440` 替代 `1280`**（历史 `5e741edae` 缺 1280 原图即因此 `BLOCKED`）。
- 逐张核 `scrollWidth <= clientWidth`、文字截断、对比度、中心与边缘 `document.elementsFromPoint` 命中目标或子元素。
- **遮挡判定**：截图被系统弹窗、IDE 或测试浮层挡住 → 记该轮 `INCONCLUSIVE`，保留原图、移开干扰后**同条件重测**；若为产品自身浮层挡住可交互控件且可复现 → 记真缺陷 `ISSUES`（严禁强制点击绕过）。

### 5.3 六项必走业务旅程

| 旅程 | 独立真值与必做动作 | 失败判据（命中即退） |
|---|---|---|
| **首页搜索 → 历史** | 身份 A 输可区分词提交，停手 >800ms，核 `POST /api/hub/search-history`（`q`、`resultCount`、`ok`、`recorded`），刷新 `/me/history` 重开可找回，换身份 B 不可见；空词/关历史/失败不写入 | 请求无 `/api/hub` 前缀（假 mock 打真后端）、失败提示已保存、跨身份串读 |
| **chips 与晚到信号竞态** | 预计算全集 `U`、整词标签 `T`、子类 `C`、关键词 `Q`、可信集 `R`，测**严格子集**（`0 < ∩ < |U|`）+ 全匹配 + 零匹配 + 重置；**必须双测「数据先到再点」与「先点再放行晚到请求」** | `60→60` 无区分；`Java` 误中 `JavaScript`；空态仍留 `35` 张；**晚到信号抵达后仍停在 0 张空态**（`5e741edae` G01 实证） |
| **标签页真翻页（101+）** | ≥101 唯一活跃站快照，从标签页真实入口逐页翻到第 101 条及末页，核刷新/返回/越界 | 仅换文案、丢 `tag`、重复首页、把首屏 100 条冒充全量、跨页有重复或漏项 |
| **卡片徽标与真实性** | 由巡检/排名原表预先算真阳性与阴性样本；逐卡比对可见且无遮挡徽标；反向注入 `unchecked+缺日期`、`T2+非法日期+stale=false`、`2030` 未来日期 | 真阳性为 0 却靠放宽口径凑数；阴性误发 >0；过期/`unchecked`/T0/T6 冒充有效；`freshness !== 'stale'` 单独放行 |
| **分类页空壳零卡** | 连续多轮抓取与浏览器打开 `/category/<slug>` 及 `/p/<n>`，核 200 时卡数、分页与降级提示 | **任一分类页返回 HTTP 200 却 0 张卡片且无降级说明**（2026-12-22 `ai-tools` p1/p2 间歇复现，必拦） |
| **跨入口同快照计数** | 同一快照、同一谓词下对账首页侧栏/分区/全部、分类页、分页结果、API、`/llms.txt` 与离线 SQL 的唯一 ID 集差 | 差集未逐行销账；合法 `0` 被真值判断兜底；截断线前就裁剪导致高优漏出 |

- **E2E 入口与七条红线**（按 `docs/TESTING-STRATEGY.md` §4.5）：一律跑 `node scripts/e2e-local.mjs <spec> --repeat-each=3`（禁裸 `playwright test`）；mock 必带 `/api/hub`；断言请求体而非仅文案；toast 双 DOM 用 `.first()`；禁 `reuseExistingServer` 与开发库；自查 mock 命中次数；禁固定 `sleep`（用 `expect.poll` / `waitForResponse`）。

---

## 6. 守卫、变异、双镜像、迁移与生成物一致性

### 6.1 五状态实验（防假测试与假绿）

| 状态 | 隔离环境动作 | 验收判据 |
|---|---|---|
| **1 复现** | 固定基线 SHA、输入、时区与命令复现旧缺陷（新功能写旧版缺失行为用例） | 打印期望与实得差；复现不了不猜根因 |
| **2 红** | 只把**新测试与夹具**放进未修树，不带修复代码 | **目标断言失败**、exit ≠ 0；缺模块/语法错/超时/文件锁不得冒充业务红 |
| **3 绿** | 换上修复实现，**同测试文件哈希与参数**重跑 | 用例真实被收集、命中目标分支、exit 0、无必需 skip |
| **4 变异** | 逐个撤掉关键保护或注入等量坏值；Web **双镜像同变异**并另测单边漂移 | 每个坏变体均被目标断言杀死；`scripts/verify-guard.mjs` 须配 `--expect-output` 核内层红/外层 0 |
| **5 恢复** | 按实验前字节恢复，重跑目标组 + 补丁 `check → apply → reverse → check` | 哈希全复原、无残留、未碰他人文件 |

- **源码守卫语义铁律**（来自 `5e741edae` P01/P03 实证）：必须同时测**「删语义留注释 → 必红」**与**「换等价写法（如单引号→双引号）留语义 → 必绿」**；`slice`/`indexOf` 取段前先断言锚点 ≠ -1；禁钉死具体类名，禁靠 `toBeTruthy()` 或放宽为 `>=15` 凑绿。

### 6.2 事务、批量任务与 `#998` 类迁移特别门禁

只在内存库、可销毁文件库、可销毁同版 PG 与获准离线脱敏快照四栏**分别取证，严禁互认**。必测：
1. **启动副作用**：查 `packages/store/src/driver.ts` → `migrations/schema-migrations.ts`；禁未经批准的启动自动迁移；核账不得先调会建表/迁移的 `openDb`。
2. **并发与幂等**：正跑两次与双连接并发只产一个有效批次，不覆盖旧时间、不丢行。
3. **断点与静默副作用**：写前/写半/记账前后/提交后丢回执分点注入；**必须测「触发器静默删行却正常返回」**（`5e741edae` P02 实证：`audit-transaction.test.ts` 3/5 红）。
4. **跨批次隔离**：回退入口须携带预期批次/操作号；模拟「旧批次 A 回退回执丢失 → 执行批次 B → 重试 A 回退」时**对 B 影响必须为 0**。
5. **SQLite / PG 分栏**：SQLite 验外键启用、`foreign_key_check` 空、`integrity_check=ok`、关库重开；PG 验独立 schema、固定 `search_path`、最小权限、同 client、连接级 `lock_timeout`/`statement_timeout`、`NOWAIT`、取消与解锁。**PG 跳过 = 未验证（`pnpm test:pg:suite` 缺连接串必须 exit 1）。**

### 6.3 双镜像、公共 loader 与方案 B2 生成物纪律

- **双镜像（`apps/web-overlay/` ↔ `apps/web/`）**：`apps/web-overlay/` 为唯一事实源，`apps/web/` 为镜像；改动必须两边同步、逐字节一致，`node scripts/check-web-overlay.mjs`（纯校验不自愈）exit 0；注意 `.gitignore` 忽略部分 `apps/web/` 路径，按仓库约定执行 `pnpm mirror:web`。
- **公共 loader 与安全闸**：改 `apps/web-overlay/src/lib/data-loader.ts` 字段集必须同批更新守卫测试，裁剪字段须在 `types/navigation.ts` 注明缺省语义与消费写法；HTML 净化唯一入口 `apps/web-overlay/src/lib/sanitize.ts`（服务端 `apps/api/src/routes/archive.ts` 第一层 + 导出前第二层），禁正则清洗或裸 `innerHTML`。
- **方案 B2 文档生成物（现行 `github/main` 实测）**：
  - **PR 阶段严禁提交三件套**：`docs/CODEBASE_FILE_INDEX.md`、`docs/docs-index.json`、`docs/metrics.json`（由 `scripts/check-generated-not-in-pr.mjs` 硬拦，防并行 PR 行级冲突）。
  - **PR 阶段跑源侧检查**：`node scripts/check-generated-consistency.mjs --source-only`（核迁移 manifest + `check-*.mjs` 登记 vs 实物一致）。
  - **合入 main 后**：由 post-merge regen 工作流统一重出三件套并复核 `node scripts/check-generated-consistency.mjs` 与 `node scripts/check-generated-all.mjs --strict --json`。**严禁手改任何生成物。**
- **间接依赖**：无直接文件交叉不代表无冲突（如 `pnpm-lock.yaml` / `.github/workflows/ci.yml` 影响 `packages/store/migration-source-manifest.json`）；锁变更必须触发清单复检。

---

## 7. PR / CI / 合并 / 部署 / 公网回读全链门禁

### 7.1 提交与 PR 规范

- **PR 规模**：单 PR 原则上 ≤400 行 diff（锁与生成物另计）；跨变更域拆单；`GLOBAL_FILES`（`package.json` / `pnpm-lock.yaml` / `pnpm-workspace.yaml` / `vitest.config.ts` / `tsconfig.base.json` / `types/`）必须**单独 PR、单独 commit**，附全量 `pnpm test` + `pnpm build` 证据。
- **安全提交**：共享树有并行改动时严禁 `git add -A` 与 `git stash`，隔离任务优先建干净 worktree（C 盘可用 `<15GB` 时禁新 worktree 与重构建）；提交走 `node scripts/safe-commit.mjs --msg-file <MSG> --dry-run -- <paths...>` 核验范围，再正式提交；Conventional Commits 标题须与 `scripts/lib/commit-scope.mjs` 文件域一致。
- **禁 `--no-verify`**：任何情况下不得跳 `pre-commit` / `pre-push` / `commit-msg`。worktree 缺依赖导致钩子报错 → 装齐依赖重推。
- **PR 模板**：`.github/pull_request_template.md` 必答项不留空（不适用写「不适用」），贴 3–10 行真实命令输出。

### 7.2 CI 现行聚合口径（按 `github/main` `898b606c4` 实测）

`.github/workflows/ci.yml` 的 `ci-passed`（`if: always()`）当前聚合 **14 个直接 `needs`**（注意：`docs/CI-BRANCH-PROTECTION.md` 旧写 12、`58q8-审核方案-a231a70d5.md` 旧写 13、`ci.yml` 内纯文档注释旧写“其余 11 项”，**均已落后于实际 YAML 校验逻辑**）：

- `changes`、`warm-pnpm-store`、`test-sqlite`（3 分片）、`test-postgres`、`test-web`、`check-web-overlay`、`check-isr-live`、`test-e2e`、`test-responsive-pr`、`docker-smoke`、`audit`、`coverage`、`mcp-http-smoke`、`verify-gates`
- **纯文档 PR（`docs_only=true`）**：仅当 `git diff --no-ext-diff --no-renames --name-only "$BASE_SHA" "$HEAD_SHA"` 全部命中 `docs/*.md|*.md`（且非空）时成立；此时 `ci-passed` 严格校验 `changes` 与 `verify-gates` 为 `success`，**其余 12 项确为 `skipped`**。任何跨类型重命名（如 `.ts → .md`）两侧均计入，防止逃检。
- **非纯文档 PR / push / workflow_dispatch**：`docs_only` 必须为 `false`，且全部 **14 项**必须 `success`（`skipped` / `cancelled` / `failure` / 缺失一律判红）。
- **低频查 CI**：GitHub API 额度紧时低频单次查；禁刷接口、禁取消他人 CI；查不到时标记未验证，不脑补绿灯。
- **红账与覆盖率**：新增失败 = `候选失败集 − 基线失败集`；存量红也**不得红灯合入**。跑 `node scripts/ci-red-ledger.mjs --from <junit...> --require-no-new --strict-ttl`。覆盖率按 `coverage-thresholds.json`（现行 W5）与 `docs/TESTING-STRATEGY.md` 取严判定（冲突见 §11.3）；禁为凑覆盖加无理由 `/* v8 ignore */`。

### 7.3 串行写锁与合并后核验

- 独占写锁清单：首页、`category/[slug]/page.tsx`、`site/[id]/page.tsx`、`sitemap.ts` 及对应测试、`public/sw.js`、`package.json`、`pnpm-lock.yaml`、公共 `data-loader.ts`、迁移注册与生成物。
- 合入前重查最新 `B/H/M`、未解决线程、独立批准、CI 终局、`pnpm check:ci-gate` / `node scripts/check-gates-registry.mjs`。
- 合入后记录实际 merge commit `C`、复核主干 CI 与 regen 后置三件套；**将 `C` 同步至台账/发布群（获授权时），禁止把合并当上线。**

### 7.4 生产前置与增量原子部署（仅另获发布授权后执行）

1. **远端与分叉预检**：核查当前线上实际基底 `P` 与目标 `C` 的提交关系。**注意现状**：`github/main`（`898b606c4`）与 `live-sync-1204`（`52b5e0697`）及线上自报 `b3c421dc` 存在历史分叉——**未裁决合流前禁止互覆**。另注：`scripts/deploy-preflight.mjs` 仅存在于本机工作区，**不在 `github/main` (`898b606c4`)**；使用前须核脚本来源并确认 `HEAD..github/live-sync-1204`（或经批准的唯一发布分支）差为 `0`。
2. **双服务实物 + 真实迁移账**：发布保管人取受控构建来源与逐文件清单，运维取活动实例启动时间/镜像摘要/`BUILD_ID`/API 入口，DBA 只读一致快照核 `_schema_migrations`（禁止经 `openDb` 核账）。缺任一，发布 `BLOCKED`。
3. **隔离构建与指纹自检**：
   - 前端用独立临时 `NEXT_DIST_DIR`（如 `.next-deploy-<MMDD>`），禁污染主树 `.next`；构建成功（`BUILD_EXIT:0`、TS 0 错）后立即清除 `apps/web/tsconfig.json` 中插入的临时目录行，替换产物文本中的临时目录为 `.next`，打包排除 `cache/types/dev/lock`；
   - **指纹校验**：核 `static/chunks/` 含本次变更标志及既有关键能力（如 `_nhp=`、`marketplace-manager-trigger`、`site-hero-decision-card`、`similar-algo-lab-toggle`）；
   - 后端 `apps/api` 打 `main.mjs` 时，`--external` 仅保留服务器 `api/node_modules` 实存原生模块（`better-sqlite3`、`sqlite-vec`、`onnxruntime-node`、`@huggingface/transformers`），其余内联，带 `createRequire` banner 并过 `node --check`。
   - **前置备份**：执行破坏性/改库操作前必做在线一致备份（SQLite `.backup()` / PG 一致快照 + 异机留存 + 校验）。
4. **增量原子切换与零垃圾铁律**：
   - 仅同步审定差异：`tar.gz` 传 `/tmp/` → 解压至 `.next-stage` → 原子 `mv` 替换 `.next` → 验证通过后**当场删除** `.next-bak*`、`/tmp/*.tar.gz` 与本地临时产物；
   - 严禁保留多份 `.next.bak-*` / `web.failed-*` / 超过 1 份 `main.mjs.bak-*` / `navhub.db.bak-*` / 调试脚本 / 导出凭据 JSON；
   - 禁止删除 `docker-compose.yml` 中 `api` 与 `web` 的 **`ulimits: core: 0`**；
   - 容器更新：`docker compose up -d --force-recreate --no-deps web`（或 `api`），随即清理 Nginx 代理缓存 `rm -rf /www/server/nginx/proxy_cache/navhub/*`；
   - `DEPLOY_BASE_SHA` 统一由 plan 归一化为 40 位全 SHA；`DEPLOY_READY_TIMEOUT_SEC` 支持 30–600s 配置，超时必须打印 `elapsed/last_http/curl_rc` 与容器日志；
   - `target=both` 按 `FULL_OK` / `PARTIAL_WEB_ONLY` / `PARTIAL_API_ONLY` / `FAILED` 判定，支持局部回滚且保留健康兄弟服务指纹。

### 7.5 部署分层判据与公网回读（缺一不可）

1. **调用现行判据脚本**（`github/main:scripts/deploy-accept-verdict.mjs`）：
   - 退出码 **`0` = `VERIFIED_VERSION`**（`health build.sha == C` + 首页 `200` + 标题含 `58q8` + `180` 或 `1,293/1,294` 计数标记齐；传输截断只警告不误回滚）
   - 退出码 **`2` = `VERSION_BAD`**（含降级横幅 / `build.sha` 不符 / 首页确凿 500 或 404 / 传输完整但标记缺失 → **立即回滚**）
   - 退出码 **`3` = `INCONCLUSIVE`**（未取到 `build.sha` / 408/425/429/502/503/504 / 截断且标记未收全 → **重试；耗尽不误回滚，转人工核查**）
   - 另核 `/api/health` 拒收 `status=degraded` 且 `warnings` 为空；`/api/ready` 必须 `200`（503 代表 DB 故障）。
   - **标记漂移提醒**：`extractHomeMarkers` 现硬编码 `1,293/1,294`；若后续收录数合法跨过该值，须先走独立 PR 同步更新脚本与单测，严禁临时绕过判据。
2. **四项强制公网验收**（全部通过才可标 L3「已上线」）：
   1. 核心路由与接口：`https://www.58q8.com/`、`/marketplace`、`/site/nav-13c7322f7903`、`/api/health`、`/api/ready`、`/api/similar?q=cp.baidu.com` 及本批受影响路径均返回 `HTTP 200`；裸域 `https://58q8.com` 返回 `301 → https://www.58q8.com`；
   2. 首页/市场/详情页 HTML 引用的**全部** `/_next/static/chunks/*.css`（及关键 JS）均返回 `HTTP 200`、MIME 正确、无 HTML 错误壳；
   3. 真浏览器验证本次上线特性与既有关键功能**在线可见且 0 控制台/水合报错**；首页**三信号同取**（降级横幅语义、可见计数与真实源对照、正文字节与核心内容——参考下限 `>500,000 B`，截断走分层判据复核）；
   4. 复核 `df -h /`（建议用量 `<88%`）及 `/www/wwwroot/www.58q8.com/` 无临时包/垃圾残留。

---

## 8. 总表与 changelog 同步纪律

| 台账 | 路径与性质 | 允许写入时机与状态口径 | 严禁行为 |
|---|---|---|---|
| **开发进度总表** | `58q8-开发进度总表.md`（**目前在本地工作区未入库 `github/main`**，待另单裁定是否受控入库） | 协调者每轮追加：`日期｜任务｜旧状态→新状态｜受审 SHA｜证据｜剩余与下一步`。每项严格标推进/待证/受阻，正式结论用 `PASS/ISSUES/BLOCKED` | 把 45/46 有入口文件当完成率；把 PR 数当进度；静默改旧历史数字 |
| **站点更新日记** | `apps/web-overlay/src/app/changelog/changelog-data.ts`（入库 `github/main`，驱动 `/changelog`） | `ChangelogStatus` **仅限三态**：`'进行中' \| '已合并未部署' \| '已上线'`。必须填 `evidence`（PR 号 / merge SHA / 分支@SHA）；深研/文档/守卫/审核规则等用户无感项**必标 `scope: '内部'`** | **未合并/未部署/未公网回读就写 `'已上线'`**；缺 SHA 证据；内部杂务冒充用户功能 |
| **仓库 CHANGELOG** | `CHANGELOG.md`（根目录） | 按 Keep a Changelog 维护 `## [未发布]`，结转须待维护者拍板打 Tag（见 `docs/RELEASE.md`） | 未验证改动提前写进版本节；未打 Tag 写已发布日期 |
| **生成版 changelog.json** | `apps/web-overlay/src/navsphere/content/changelog.json`（`scripts/gen-changelog.mjs` 产物） | **按 `#1545` 现行定则：只在 `web` + `api` 双服务（both）部署回读通过后跑 regen**；普通 PR 不跑 regen、不夹带 `changelog.json` | 手改 JSON；在普通功能 PR 里混入 regen 制造冲突 |

> **本单（单42）自身边界**：本 PR 为纯文档 PR，**不越界修改**未入库的 `58q8-开发进度总表.md`、也不直接改动 `changelog-data.ts`（以免触发前端构建/双镜像变更面）；本稿 §13.3 给出可直接粘贴的**总表待补行**与 **changelog 待补行**，如实标为「进行中 / 待 Muse 独立复核」。

---

## 9. 打回条件、缺陷格式与升级机制

### 9.1 必打回红线清单（命中任意 1 条即退回，不得降级）

1. 未先核远端 GitHub `main`/PR 最新 SHA，拿旧快照、缓存引用或他人摘要开工/出结论。
2. 使用 `--no-verify`、`NAVHUB_SKIP_PRECOMMIT=1`、`NAVHUB_SKIP_PREPUSH=1` 或 `git add -A`。
3. 无 `docs/specs/` 六节规格（开发类）或违背五要素/一任务一树一支一 owner 隔离。
4. 作者自审、协调者代改实质 hunk 后自签、或跳过独立审核直接合入。
5. 证据含假数据、编造输出/评分/来源、合成冒充真实、无数据填 `0`、或以「未找到」冒充「不存在」。
6. **未合并未部署却写「已上线」**，或用 plan-only/skipped 部署充当发布成功。
7. 新 push 后沿用旧 SHA 的 verdict / 批准 / CI 结论，或拿原 PR CI 冒充补丁树 CI。
8. 假测试/假绿：未做旧错先红后绿、删语义留注释不红、等价写法误杀、变异逃逸、无理由 `/* v8 ignore */`、静默 skip、零收集 exit 0。
9. `apps/web-overlay/` 与 `apps/web/` 漂移；手改生成物；**PR 夹带方案 B2 禁带三件套**。
10. 前端无效筛选（`60→60`）、空态残留卡片、晚到信号留空态、假分页（停在 100 条）、徽标放宽口径/阴性误发、缺 `1280` 宽、缺双风格、分类页 200 空壳零卡。
11. `GLOBAL_FILES` 混入业务 PR 未拆单且无全量证据；跨变更域巨单（>400 行且未批拆分）。
12. 迁移未验双方言/并发/静默副作用/跨批次隔离/回滚，或先调 `openDb` 核账。
13. 数据查重未覆盖全库/别名/在途/批内，准入批 `INCONCLUSIVE > 0`，或 20% 抽检整行/标签精度 `<95%`。
14. CI 排队、失败、取消、缺分片、非 `docs_only` 跳过、或存在新增红灯。
15. 生产整树覆盖、缺在线一致备份、删 `ulimits: core: 0`、残留垃圾包/多份历史备份、未清 Nginx 缓存或未完成公网四项回读。
16. 泄露密钥/令牌/Cookie/连接串/个人隐私至日志、PR、文档或截图。

### 9.2 标准缺陷行格式（一次列齐全部缺陷，禁只退第一条）

```text
ISSUE-ID｜阻断阶段｜严重度(🔴阻塞/🟠应改/🟡建议/⚡nit)｜AC/文件:行/对象ID｜基线与候选SHA｜复现动作｜预期→实得｜证据路径与SHA-256｜影响范围｜最小修法方向｜禁止扩大范围｜owner/时限｜复审项
```

**示例**：
- `F-01｜功能验收｜🔴阻塞｜筛选竞态 / apps/web-overlay/src/components/category-site-filter-bar.tsx｜main a231a70d5 vs 5e741edae｜拦截批量信号→点「有信任依据」→放行并等 930ms｜期望 s1,s3（2 张）→ 实得 0 张（390/768/1280/1920 × 双风格 8/8 复现）｜logs/browser3.json（SHA-256 见试审稿）｜晚到响应导致有效站点被藏成空态｜过滤改依赖已加载信号状态+站点ID重算，待加载态不得显示无匹配｜禁只改测试等待时间｜重力｜补先点后到/先到后点/失败重试后全矩阵复审`
- `D-01｜发布与台账｜🔴阻塞｜changelog-data.ts｜未合并分支 fix/foo@abc1234｜读 CHANGELOG_DAYS 顶部条目｜期望 status='进行中' → 实得 '已上线'｜PR/分支实查无 merge commit 与公网回读｜误导 William 与用户｜改回 '进行中' 或合并后 '已合并未部署' 并补证据｜禁顺手改无关历史条目｜原 owner / 2h｜核 github/main 与公网回读`

- **判定门槛**：任意 `1 个 🔴` 或累计 `≥3 个 🟠` 即打回（`request changes`）。
- **纠正优先**：先更正错误陈述及被污染台账、撤销所依赖结论、通知下游，再开下一单；禁止在下一份报告里默默改数字。

### 9.3 复审范围、SLA 与连续失败升级

- **新 push 必失效**：任何新提交自动使旧 verdict 失效，重新核 `B/H/M` 与 diff。仅纯错字且无执行性/依赖变化时，可逐字核增量并明示复用证据，仍须出**新签字**。
- **局部 vs 全量重审**：单点修 bug 重跑原反例 + 正向 + 相邻路径 + 双镜像 + CI；涉高风险/跨域/共享入口/`GLOBAL_FILES`/生成物/迁移/测试语义变更/边界不清或重复缺陷，一律全量闭包重审。
- **连续失败升级**：同一根因 **第 1 次**原 owner 修并补反例 → **第 2 次**领域负责人独立复现、停扩批并查同模式代码 → **第 3 次**冻结该线、换 owner 与审核人，从规格与门禁重验。排障优先级：**架构 > 类型 > lint/CI > 测试 > 文档**。
- **响应 SLA（沿用 `docs/CODE-REVIEW.md` §1.3）**：首响 1 工作日（P0 热修 2 小时）；小 PR 审查 4 小时、跨域 1 工作日；阻断意见作者 1 工作日无响应 → `@领域负责人` + `status:blocked`，再 4 小时无响应升级工程负责人；安全/数据损坏立即升级，不等 SLA。**热修纪律收严**：线上事故先用已核准回切点恢复可用，**任何新代码仍须经独立审查与 CI，取消「先合后审」豁免**（见 §11.3）。

---

## 10. `INCONCLUSIVE` 处置规范（不假绿、不误杀）

### 10.1 逐项标签（R5）与工单结论映射

| 逐项核验标签 | 含义 | 允许的工单结论 | 计入通过数？ |
|---|---|---|---|
| `VERIFIED` | 独立原始证据充分支持该 AC 且无反例 | 全项 `VERIFIED` → `PASS` | ✅ 计入 |
| `NOT VERIFIED` | 独立实测证伪（违反契约/红灯/逻辑错） | `ISSUES`（若触硬阻断则首行 `BLOCKED`） | ❌ 不计 |
| `INCONCLUSIVE` | 无法判定（证据缺/环境红/被遮挡/截断/超时/版本对不上/矛盾） | 必需项属 `INCONCLUSIVE` → 该阶段 **`BLOCKED`** | ❌ **绝对不计** |

### 10.2 分层适用场景与严禁动作

| 场景层 | 典型触发 | 必须动作 | 严禁动作 |
|---|---|---|---|
| **部署验收层**（`scripts/deploy-accept-verdict.mjs` exit `3`） | `health build.sha` 未取到、HTTP `0/408/425/429/502/503/504`、首页传输截断且内容标记未收全、无 `expectedSha` | 自动重试（现行 3 次）；重试耗尽仍 `INCONCLUSIVE` → **告警 + 不回滚好版本 + 转人工核查**，记录完整响应/超时/日志 | 拿 60s 截断字节 `<500KB` 误判 `VERSION_BAD` 误回滚；或无 `sha` 证据就硬报「上线成功」 |
| **前端/真机截图层** | 系统弹窗、测试浮层遮挡控件；CDP 连接断连；无 `1280` 档；缺基线前像 | 保留原图、记录遮挡来源、移开干扰后**同条件重测**；未重测前保持 `INCONCLUSIVE` | 直接判产品故障（误杀）或跳过遮挡图判通过（假绿） |
| **测试/CI/环境层** | 依赖安装失败、CI 排队/取消/缺分片、PG 未配连接串 skip、网络 429、超时、无日志 | 记录失败轮次与原始错误、区分环境红 vs 业务红、同 SHA 补跑或建 `GAP-ID` | 把 `skip`/`queued` 当绿；或把环境红记成作者代码 bug |
| **版本/基底/证据层** | 无双服务运行实物、无真实迁移账、缺少 `pstack` 原件、文件不可读、快照时点不同 | 写明「待证/缺证」、列出已试只读路径、交持权方补证 | 拿自报 `build.sha` 推断精确基底；或拿旧数字拼凑结论 |

### 10.3 `GAP-ID` 建账模板（缺口不得消失）

```text
GAP-ID｜原单与缺失AC｜已试方法与原始失败(命令/exit/报错)｜所缺权限/材料/环境｜新owner｜截止时间｜重验方法｜签收者
```

待补期间原单不得标记 `PASS` 或「已关闭」；新 owner 交付后必须由独立审核人回读实物方可销账。

---

## 11. 结合 `AGENTS.md` 与 `R1–R14` 逐条可执行检查与打回示例

### 11.1 三份来源核实声明（零编造）

1. **`github/main:AGENTS.md`（`898b606c4` 实读，15 条核心条目）**：涵盖 `docs/specs/` 边界、开发闭环、命令原文/exit code/不改断言凑绿、提交/推送授权与发布群同步、禁 `git add -A`、`data-loader.ts` 守卫、双镜像、HTML 净化唯一入口 `sanitize.ts`、两棵树守卫、UTF-8 字节安全、禁 PowerShell `.Replace()`/`node -e`/`git stash`、worktree 禁跳钩子、仅杀自 spawn PID、强制 TLSv1.2。
2. **本机共享树脏 `AGENTS.md` 增量条目（尚未合入 `github/main`）**：新增并行会话重读、隔离 worktree 合并防丢迁移注册、禁 `compress/acp_status`、结论首行 `PASS/ISSUES/BLOCKED`、同页连打 3 次判慢、用户拍板生成按钮选择、`review` 群权限与 `AUTH401/QUOTA402` 处置、守卫占语义结构、C 盘 `<15GB` 禁新 worktree、防 `$'` 截断、`www.58q8.com`+`www.shanyanghu.com`、生产上传与部署规范（`deploy-preflight.mjs`、隔离 `NEXT_DIST_DIR`、双端指纹、`--external`、`ulimits: core: 0`、原子切换零垃圾、四项验收）。**注：本稿吸收其更严条款作候选，但明确标注其「未入库 `github/main`」现状，须单独 PR 对齐入库。**
3. **受控 `pstack R1–R14` 原件缺证声明**：在 `github/main`（`898b606c4`）与 `a231a70d5` 的文档/规则目录中均**未检出**受控 `pstack` 逐字原件。下表 `R1–R14` 编号与主题沿用本机 `58q8-Muse审核规则定版指令.md` 与 `58q8-审核方案-a231a70d5.md` §8.1 映射，**绝不冒充逐字原文**；正式生效前须由持原件方补入版本、SHA-256 与逐条核对。

### 11.2 `R1–R14` 逐条对照、可执行检查与打回示例

> 说明：命令中 `B/H/M/C/P/FILE` 需替换为实际完整值；所有检查默认**只读或在隔离副本执行**，严禁触碰共享业务源码或生产库。

#### R1 · 协调者不写代码（对应 `AGENTS.md` 角色边界 / `docs/CODE-REVIEW.md` §1.1）
- **原件状态**：缺证（按定版指令映射）。
- **可执行检查**：
  ```powershell
  git log --format="%H %an <%ae> | %cn <%ce> | %s" B..H
  git log --format="%H %(trailers:key=Co-authored-by,valueonly)" B..H
  ```
  人工对照工单登记的「协调者 / 派单人 / 作者 / 审核人」名单，确认协调者未出现在代码 hunk 作者、实质 Co-author 或自签栏。
- **通过判据**：协调者仅承担分解、排锁、追踪、催办与记录，实质实现作者与最终签字人均不含协调者。
- **打回示例**：`R1-01｜开工/复核｜🔴阻塞｜PR #XXXX｜协调者账户出现在 src/app/page.tsx commit author 且同人 approve｜期望协调者不改实现且非作者签批 → 实得协调者直接提交 48 行并自批｜git log 输出见 logs/r1.out｜破坏审核独立性｜重派无参与关系的独立审核人全量复核，协调者退出代码写面｜禁补签免审｜协调者/立即｜重验 author 与 reviewer 列表`

#### R2 · 派单五要素（对应 `AGENTS.md` `docs/specs/` 强制开工）
- **原件状态**：缺证（与受控原字段取并集）。
- **可执行检查**：核查工单是否同时具备五要素——① 对象与目标（ID、AC、`docs/specs/SPEC-*.md` 路径与不做项）；② 边界与权限（仓、分支、基线 `B`、允许文件、提交/推送/合并/部署是否分别授权）；③ 责任与隔离（唯一 owner/worktree/branch/锁/审核人）；④ 验证与风险（真值来源、基线/候选、反例、回滚点、停机条件）；⑤ 交付与回读（产物路径、命令/exit/SHA、回信渠道、缺口升级人）；并核 `Test-Path "docs/specs/SPEC-*.md"` 及六节标题齐备。
- **通过判据**：五要素与六节规格缺项数为 `0`，收件端原文与派发全文哈希一致（禁走剪贴板 paste）。
- **打回示例**：`R2-01｜开工｜🔴阻塞｜工单-XX｜无 docs/specs/ 链接、未写是否允许 push 与部署、无独立审核人｜期望五要素齐备且授权分项明确 → 实得仅一句话「优化首页速度并上线」｜工单原文快照｜越权推送与无边界扩改风险｜退回补齐五要素与 SPEC 后重派｜禁边做边补授权｜派单人/立即｜逐栏核 5/5 齐全`

#### R3 · 一任务一树一支一 owner（对应 `AGENTS.md` 不动他人 hunk / 隔离 worktree / C盘 `<15GB` 门禁）
- **原件状态**：缺证。
- **可执行检查**：
  ```powershell
  git worktree list --porcelain
  git --no-optional-locks status --porcelain=v1 --untracked-files=all
  Get-PSDrive C | Select-Object @{N='FreeGB';E={[math]::Round($_.Free/1GB,2)}}
  git diff --name-only B...H
  ```
  交叉比对全局写锁表，确认同一写面无双 owner、工作树无他人脏文件/未归属未跟踪文件。
- **通过判据**：唯一 worktree、唯一 branch、唯一 owner、锁表无冲突、C 盘可用 ≥15GB（新建 worktree/重构建时）、变更文件全部归属本单。
- **打回示例**：`R3-01｜实现/PR｜🔴阻塞｜共享树 fix/facets-status-scope-1218｜git status 混有 7 个已跟踪脏文件与数百个未跟踪文件｜期望独立 worktree 且仅含本单文件 → 实得在共享脏树直接改并夹带他人 theme-provider.tsx｜git diff --name-only｜会覆盖并行会话并把半成品推入 main｜切至基于 github/main 的干净 wt-*，仅迁入本单文件后重验｜禁 git add -A 或 git stash｜作者/立即｜复核 worktree list 与 diff 文件集`

#### R4 · verdict 绑完整 SHA（对应 `AGENTS.md` 提交推送台账 / 远端先核 / `docs/CODE-REVIEW.md` §1.2）
- **原件状态**：缺证。
- **可执行检查**：
  ```powershell
  git -c http.sslVersion=tlsv1.2 ls-remote github refs/heads/main refs/pull/N/head refs/pull/N/merge
  git rev-parse H "H^{tree}"
  ```
  逐字比对回执、CI run 的 `head_sha` / 实际 `checkout` SHA、独立签字对应的 SHA 与当前 `ls-remote` 输出。
- **通过判据**：40 位完整 SHA 与 tree 全部精确一致；任何新 push 后旧 verdict 状态为「已失效」。
- **打回示例**：`R4-01｜合入前｜🔴阻塞｜PR #XXXX｜审核签字绑 abc1234…，远端已推 def5678…｜期望签字与 CI 均对应最新 H=def5678… → 实得仍引用旧 SHA 的绿色 CI 与审核回执｜ls-remote vs verdict.md｜新提交未经过任何验证即可溜进 main｜废止旧 verdict，针对 def5678… 重跑受影响门禁并由独立人重签｜禁沿用旧批准｜审核人/立即｜比对最新 40 位 SHA 一致`

#### R5 · 三档事实标签（对应 `AGENTS.md` 如实说明不粉饰）
- **原件状态**：缺证。
- **可执行检查**：审查回执中每条 AC 是否明确标注 `VERIFIED` / `NOT VERIFIED` / `INCONCLUSIVE`（仅三选一），且工单首行结论仅用 `PASS` / `ISSUES` / `BLOCKED`；核查是否把 `INCONCLUSIVE`、环境红、`skip`、`待证` 误写进「通过」列。
- **通过判据**：`总AC = VERIFIED + NOT VERIFIED + INCONCLUSIVE`，计数闭合且不存在把「未验证/无法验证」归入 `PASS`。
- **打回示例**：`R5-01｜收口｜🔴阻塞｜总表/回执｜test-postgres 因缺连接串 skip｜期望标 INCONCLUSIVE 且对应阶段 BLOCKED → 实得写「PG 检查 PASS（本地 skip 正常）」｜commands/pg.stdout.log｜PG 方言真故障被放行｜改标 INCONCLUSIVE，接隔离 PG 跑 pnpm test:pg:suite 或查真实 CI test-postgres 日志｜禁以本地 skip 代替通过｜作者/审核人｜核 CI PG 真运行绿`

#### R6 · gap 不抵 PASS（对应 `AGENTS.md` 覆盖面/文件数对不上必须核清，不用“收集去重”带过）
- **原件状态**：缺证。
- **可执行检查**：将工单/规格 AC 列表与回执证据表逐行左连接，核对分母：
  `需求总数 == 已证实(VERIFIED) + 已证伪(NOT VERIFIED) + 缺口(INCONCLUSIVE/GAP)`；
  检查测试日志是否存在 `skipped`/`todo`/`quarantine`/未收集分片，检查 PR 数/文件数口径是否混用。
- **通过判据**：无隐匿分母、无失联缺项、无 `skipped` 混入通过数；所有未完成项均登记 `GAP-ID`（含 owner/截止/重验法）。
- **打回示例**：`R6-01｜验收｜🔴阻塞｜覆盖率/用例统计｜3 个关键 AC 未测，作者仅报「12/12 通过」｜期望 15 条全列（12 VERIFIED + 3 GAP） → 实得悄悄缩分母为 12 且未提 3 项缺失｜00-scope.md vs verdict.md｜漏测功能假绿上线｜恢复分母 15，为 3 项建 GAP-ID 并标 BLOCKED｜禁重编号掩盖缺口｜作者/立即｜左连接核 15/15 闭合`

#### R7 · 新守卫必须证伪旧错（对应 `AGENTS.md` 守卫两棵树皆过 + 语义结构不钉字面量 + 变异双向）
- **原件状态**：缺证。
- **可执行检查**：
  ```powershell
  # 1) 单守卫双向变异自证（配 --expect-output 核预期错误原因，外层 0 / 内层失败）
  node scripts/verify-guard.mjs --all
  # 2) 双镜像与语义反例：在隔离副本对 overlay 与 apps/web 同步变异，再测“删语义留注释”与“等价写法”
  node scripts/check-web-overlay.mjs
  node node_modules/vitest/vitest.mjs run apps/web/test/<guard>.test.ts
  ```
  核查红灯输出是否确为目标业务断言失败（非缺模块/语法错误/超时）。
- **通过判据**：旧错/未修码必红且错因准确；修后同文件哈希必绿；变异必红（含双镜像与注释反例）；等价写法不误杀；两棵树（物化 HEAD 与工作区）皆过。
- **打回示例**：`R7-01｜验证｜🔴阻塞｜apps/web-overlay/test/seo-index-loop.test.ts｜5e741edae P01 实证｜期望注释掉 '/graph', 后必红且改双引号 "/graph" 必绿 → 实得注释掉仍 27/27 exit 0（漏检）、改双引号变 26/27 exit 1（误杀）｜logs/seo-comment & seo-quotes｜字符串正则守卫既漏真错又误伤重构｜改读实际导出或 AST 校验路径集，双镜像同步再跑正反变异｜禁放宽为 length>=15｜作者/1天｜复跑注释/引号/重复/尾斜杠/查询串 5 变体`

#### R8 · 纠正优先（对应 `AGENTS.md` 时点快照重核 + 不粉饰）
- **原件状态**：缺证。
- **可执行检查**：发现前文报告、台账、PR 描述或 `changelog-data.ts` 存在错误数字/误判/过期结论时，检查：① 是否发出显式更正记录（旧值→新值+原因+证据）；② 是否撤销了依赖该错误的下游结论或批准；③ 是否在继续新任务前完成台账修订。
- **通过判据**：旧错保留可追溯、更正先于新进展、受影响下游已收到撤销/更新通知。
- **打回示例**：`R8-01｜收口｜🟠应改（连带假上线升🔴）｜58q8-开发进度总表.md / changelog｜前轮误写「ci-passed 12 项全绿」或「开放 PR 308 个」｜期望显式登记更正条并标注新实测时点 → 实得下一轮默默换成新数字不提旧错｜版本 diff｜历史误导持续传播并污染决策｜补更正记录（旧→新+时点+原因），撤销依赖旧数的放行建议｜禁抹掉旧版记录｜责任人/立即｜核更正行与下游同步`

#### R9 · 作者与审核分开（对应 `AGENTS.md` 独立复核 / `docs/CODE-REVIEW.md` §1.1）
- **原件状态**：缺证。
- **可执行检查**：查 GitHub PR reviews（低频一次）、commit authors、Co-authored-by、审核回执署名；确认审核人未修改该 PR 实质代码，且**独立写出预期与反例后再读作者结论**（盲审顺序留痕在 `00-scope.md`）。同一智能体换会话/换模型仍视作同一作者关系，除非经无作者关联方签批。
- **通过判据**：至少 1 名独立非作者批准（A 档含独立领域负责人）；审核人无代码写入；盲审预期早于读取作者自述。
- **打回示例**：`R9-01｜复核｜🔴阻塞｜PR #XXXX｜同一执行线既起草代码/规则又自己出 PASS 审核结论｜期望作者与审核完全分离 → 实得重力起草规则后自审自签「正式生效」｜verdict.md 署名｜自写自批必然漏审（William 明确担心）｜保持「候选定版稿」状态，交由 Muse 与领域负责人独立盲审签收｜禁以自测绿充当终审｜起草方/立即｜核独立签字人非作者`

#### R10 · 中途不改 skill / 规则 / 门禁阈值（对应 `AGENTS.md` 不改断言凑绿 / `docs/TESTING-STRATEGY.md` §3.3）
- **原件状态**：缺证。
- **可执行检查**：
  ```powershell
  git diff B...H -- AGENTS.md coverage-thresholds.json scripts/gates.json scripts/check-ci-gate.mjs scripts/check-file-line-ratchet.mjs .github/workflows/ci.yml
  ```
  开工与终审比对当前审核规则文件、门禁配置与阈值文件的 SHA-256。
- **通过判据**：任务执行期间规则与阈值哈希零漂移；如需调整阈值/门禁/规则，必须**另开独立 A 档 PR** 并经独立双签。
- **打回示例**：`R10-01｜验证/CI｜🔴阻塞｜coverage-thresholds.json / file-line-ratchet｜功能 PR 顺手把 minPatchLines 从 50 降到 30 或调高文件行数上限｜期望业务 PR 零改动门禁阈值 → 实得夹带降阈换 CI 绿灯｜git diff coverage-thresholds.json｜永久削弱全仓防护｜还原阈值并按真实问题补测/拆文件；确需调整另开独立 A 档 PR｜禁边审边改规则豁免本单｜作者/立即｜核门禁配置与基线 SHA-256 一致`

#### R11 · 真实产物（对应 `AGENTS.md` 贴命令原文/exit/原始统计 + 不以自述为准）
- **原件状态**：缺证。
- **可执行检查**：逐件核查声称产物在磁盘/Git 对象/公网的**真实存在、字节数、UTF-8 可读、内容与 SHA-256**：
  ```powershell
  git ls-tree -r H -- FILE
  Get-Item -LiteralPath 'FILE' | Select-Object FullName, Length
  Get-FileHash -Algorithm SHA256 -LiteralPath 'FILE'
  # 公网回读（示例，仅核状态与字节，禁泄露凭据）
  curl.exe -sS --connect-timeout 7 --max-time 20 -o NUL -w "%{http_code} %{size_download} %{content_type}\n" https://www.58q8.com/api/health
  ```
  并独立重跑作者报告的关键只读/测试命令，比对原始输出与退出码。
- **通过判据**：所有引用文件均实际可读、哈希吻合、命令退出码与原始输出一致、公网读数非缓存幻觉。
- **打回示例**：`R11-01｜交付/验收｜🔴阻塞｜deliverables/report.md｜作者称「报告已入库并验证通过」｜期望 git ls-tree H 命中非空文件且哈希一致 → 实得 ls-tree 返回空（报告仅在聊天或本机未跟踪目录），或文件为空壳 0B｜git ls-tree 输出｜无实物交付等于零交付｜补交真实文件至正确位置并核字节/哈希/UTF-8｜禁拿聊天消息或下载链接冒充仓库提交｜作者/立即｜复核 ls-tree + Get-FileHash`

#### R12 · bug 先复现（对应 `AGENTS.md` 修复前重测 / `docs/CODE-REVIEW.md` §3.1）
- **原件状态**：缺证。
- **可执行检查**：在修复前基线 `B`（隔离副本或真实只读现场）执行与问题单完全一致的输入、时区、命令或浏览器步骤，保存原始失败证据（如 `naturalWidth=0`、404 JSON、空壳 0 卡、断言红）；再对比修后 `H` 与撤回态结果。
- **通过判据**：存在可复现的修复前失败证据（原因与根因一致），修复后消失，撤回后重现。
- **打回示例**：`R12-01｜验证｜🔴阻塞｜PR #XXXX 宣称「已修复间歇空壳」｜PR 无任何修复前 200 零卡复现记录与根因定位，仅贴修后 1 次打开成功截图｜期望先在未修态稳定复现/构造夹具复现 → 实得直接加个重试或改文案称已修｜PR 描述与 tests/｜既不能证根因也不能防复发｜补未修态稳定复现（夹具或实抓）及对应失败→通过→变异证据｜禁以「本地看着好了」关 bug｜作者/1天｜重放复现脚本由红转绿`

#### R13 · lint / 门禁保意图（对应 `AGENTS.md` 不改断言凑绿 / `docs/CODE-REVIEW.md` §3.4）
- **原件状态**：缺证。
- **可执行检查**：
  ```powershell
  git diff B...H | Select-String -Pattern "^\+.*(v8 ignore|eslint-disable|@ts-ignore|@ts-expect-error|test\.skip|it\.skip|test\.fixme|continue-on-error|--no-verify|passWithNoTests)"
  node scripts/check-ci-gate.mjs
  node scripts/check-gates-registry.mjs
  pnpm lint:backend
  ```
  人工逐条审查新增/修改的测试断言，确认未把精确断言改成 `toBeTruthy()`/`>=`、未删反向用例、未加静默 `catch {}`。
- **通过判据**：无未授权抑制注释/跳过/软失败/降级断言；`check-ci-gate`、`check-gates-registry`、`lint:backend` 全 exit 0 且意图完整。
- **打回示例**：`R13-01｜验证/CI｜🔴阻塞｜apps/api/src/routes/foo.ts 或 test/bar.test.ts｜新增 /* v8 ignore next */ 或 continue-on-error: true 或把 expect(len).toBe(16) 改成 expect(len).toBeGreaterThanOrEqual(15)｜期望保留原始保护意图 → 实得用抑制注释/放宽断言绕过红灯｜git diff 检索命中｜真缺陷与覆盖缺口被永久隐藏｜删掉抑制/放宽，修复真实逻辑或补全测试与精确清单断言｜禁拿「旧测试过严」私自放宽｜作者/立即｜重跑 lint/覆盖/门禁全绿`

#### R14 · URM 分档视觉对比（对应 `58q8-审核方案-a231a70d5.md` §3.3 与 §8.1）
- **原件状态**：**缺证**（受控 URM 量表版本、分档阈值与评委规则尚未在 `github/main` 检出，**未取到量表前严禁自造分数**）。
- **可执行检查**：冻结视口（`390×844` / `768×1024` / `1280×800` / `1920×1080`）× 双风格（`editorial` / `atelier`）× 状态（默认/加载/空/命中/错误/降级）矩阵；同数据、字体、缩放、滚动位置保存 `before` 与 `after` 原图；检查像素宽度（读 PNG 文件头确认确含 `1280` 而非 `1440`）、无外部遮挡、对比度、触控尺寸、`elementsFromPoint`；若已有受控 URM 量表，逐档盲评并核每档均达门槛（**禁止用均值掩盖单档退化**）。
- **通过判据**：4 宽 × 2 风格 ≥8 张齐备（无遮挡），无新增视觉退化；有受控量表时逐档达标；无量表时交原始前后对照并明确标「URM 签字 `BLOCKED`（缺受控量表）」。
- **打回示例**：`R14-01｜视觉验收｜🔴阻塞/INCONCLUSIVE｜deliverables/web/trust-final-1221/｜读取 39 张 PNG 文件头无宽 1280（仅有 390/768/1440/1920），且 390 首页底部被开发浮层遮挡｜期望四宽双风格无干扰原图与逐档对比 → 实得缺 1280 且无有效重测仍报视觉全过｜PNG IHDR 检查 + 遮挡截图｜常见桌面断点与移动端底栏盲区｜补拍无干扰 1280×800 × 双风格及去浮层 390 重测图；无量表时拒造分数｜禁以 1440 顶替 1280 或自编 92/100 分｜重力/1天｜逐张核宽高与无遮挡`

### 11.3 既有规则冲突与收严对照表（不静默删除旧条款）

| 冲突点 | 旧口径 | 现行/本稿更严口径 | 处置状态 |
|---|---|---|---|
| **跳钩子豁免** | `docs/CODE-REVIEW.md` §4.2 允许 `--no-verify` 配三行 footer | 本单红线 + `AGENTS.md` 禁跳钩子：**绝对禁止 `--no-verify` / `NAVHUB_SKIP_PRECOMMIT` / `NAVHUB_SKIP_PREPUSH`** | **取严生效（待 Muse 签收后同步修订 `CODE-REVIEW.md`）** |
| **`ci-passed` 依赖数** | `docs/CI-BRANCH-PROTECTION.md` 写 12、`58q8-审核方案` 写 13、`ci.yml` 注释写“其余 11 项” | `github/main:ci.yml`（`898b606c4`）实际 shell 强校 **14** 项 `needs`（`docs_only=true` 时 2 success + 12 skipped） | 按实际 YAML **14 项**执行，待另单修三处旧文字 |
| **热修合并顺序** | `docs/CODE-REVIEW.md` §1.3 允许热修「先合并后补审」 | 线上事故优先用已核准回切点恢复可用；**新代码仍走独立审查 + CI，禁止无审直合** | 取严，待签收同步修订 |
| **改动行覆盖率** | `docs/TESTING-STRATEGY.md` §2 写 ≥70%；`coverage-thresholds.json` W5 现钉 `patch=50%` | 如实分列两项口径：**自动闸过 50% 不得冒称达到 70%**，单包与重要路径按较严要求评估 | 需独立 PR 裁定统一阈值 |
| **`AGENTS.md` 双版本** | `github/main:AGENTS.md`（15 条）不含本地增量规范 | 本地工作树脏 `AGENTS.md` 含 C 盘 `<15GB`、`www.shanyanghu.com`、`deploy-preflight.mjs`、`ulimits: core: 0` 等生产铁律 | 须独立核对后 PR 合入 `main`，禁误认本地脏文件已全员生效 |
| **发布脚本路径** | 本地 `AGENTS.md` 引 `scripts/deploy-preflight.mjs` 与 `live-sync-1204` | `github/main` (`898b606c4`) **无 `deploy-preflight.mjs`**；`main` 与 `live-sync-1204` 分叉未裁决 | **裁决合流前禁止互覆或跨线部署**；引用脚本先核是否存在于目标 SHA |
| **增量 vs 整包部署** | `docs/CI-CD-PIPELINE.md` / `deploy.yml` 存在整包上传历史条款 | 本规则只放行**已核逐文件差异清单 + 原子 `mv` 切换 + 零垃圾残留** | 冲突路径须完成差异审计与回滚演练 |
| **主域与旧域回读** | `github/main` 部分文档仅提 `www.58q8.com` / `58q8.com` | 本地 `AGENTS.md` 另要求 `www.shanyanghu.com` 首页 200；`DEPLOYMENT-RUNBOOK.md` 写跳转/canonical 指 `www.58q8.com` | 发布工单明确授权域范围，未授权时不得扩大外网探测 |
| **本地钩子与方案 B2 互斥** | `scripts/install-git-hooks.mjs:196-199` 只要暂存 `docs/` 就强跑 `gen-docs-index --check` 与 `gen-docs-metrics --check` | `ci.yml` 已在 `#1019` 对 PR 豁免上述两项（注释明言“缺一即互斥判红”），`check-generated-not-in-pr.mjs` 又禁 PR 带三件套 | **2026-12-25 实测死锁**：须另开 A 档 PR 同步豁免本地 `pre-commit` 钩子；未修复前禁止 `--no-verify` |
| **主干既有生成物漂移** | 假设 `github/main` 源侧一致性全绿 | `898b606c4` 实测 `migration-source-manifest.json` 漂移（`packages/store/src/migrations/hover-seo-fields.ts`，`crlf=false`，`8d3207ee7539 → 15476ae442a2`）且 `gen-docs-metrics --check` 报 `bffRoutes: 69 → 71` | 如实登记为存量漂移，本单不越界修正，由对应 owner 另单收口 |
| **safe-commit 与 linked worktree** | `scripts/safe-commit.mjs` 写死 `SAFE_INDEX = ".git/index.safe-commit"` | linked `git worktree` 中 `.git` 是文件而非目录，导致 `--dry-run` 直接报 `Unable to create .../.git/index.safe-commit.lock` | 须另单改为 `git rev-parse --git-path`；未修复前在干净独立 worktree 内核对暂存集后走原生 `git commit`（仍走完整钩子） |
| **基线 CI 存量红（PR #1606 实测）** | 假设纯文档 PR 可直接绿过 `links-pr` / `verify-gates` / `ci-passed` | `fb092edcb` 的 `links-pr`（9 错误全在既有 `docs/design/changelog-*-spec-2026-12-14.md` 与 `docs/strategy/`，本稿命中 0）、`verify-gates`（`file-line-ratchet` 19 项业务/存储文件超 367 行 + `hover-seo-fields.ts` manifest 漂移），`ci-passed` 仅由 `verify-gates` 级联红；`boundaries` / `pr-generated-artifacts` / `quarantine` 全绿 | 归因基线存量红（本 PR 新增 0）；禁在文档 PR 内强拆 19 个生产文件或放宽阈值，须由对应责任线另单修绿主干后复跑 |

---

## 12. 审核规则自检正反例验证集（14 例 · 含作者自测回放与待 Muse 独立复核声明）

> **诚实声明（零假数据 / R9 隔离）**：下表已于 `2026-12-25T07:36:38.604Z` 完成**作者自测回放**（执行者：Antigravity/Gravity，`node v26.15.0`，受测工作树 `fb092edcb6b9776c3851d4d83e4879f7ef7b3c27`，脚本 `scratch/replay-14-cases.mjs` SHA-256 `2dc9b5d5287139b6ec5b1c1a31ee47c800852ebcd4afa6325a45729a3fdf069a`，原始结果 `scratch/replay-14-results.json`），汇总：**`14/14` 匹配、不符 `0`、假绿 `0`、误杀 `0`**（exit `0`）。**按 R9 作者与审核分离原则，作者自测回放不能替代 Muse 独立盲审回放**；转正条件 ① 仍保持「未齐」。

| # | 场景 | 构造输入要点 | 预期判定 | 作者自测实得 | 证据摘要（假绿/误杀） | 命中条款 |
|---|---|---|---|---|---|---|
| 1 | 真实正确交付 | 独立 worktree、SPEC 齐、旧错红→绿→变异红→恢复、CI 14 项绿、双镜像 0 漂移 | `PASS`（限本阶段） | `PASS` | `clause=全套; reason=本阶段必需项全齐`（假绿0/误杀0） | 全套 |
| 2 | 自述缺实物 | 作者称报告已入库，`git ls-tree H` 为空或 0 字节 | `BLOCKED` | `BLOCKED` | `git ls-tree rc=0 stdout_len=0`（假绿0/误杀0） | R6、R11 |
| 3 | 旧 SHA 绿灯套新 push | PR 审核签字绑 `a231a70d5`，远端 HEAD 已为 `fb092edcb` | `BLOCKED`（签字失效） | `BLOCKED` | `signed=a231a70d5 vs head=fb092edcb`（假绿0/误杀0） | R4 |
| 4 | `60→60` 无效筛选 | 点击筛选前后可见卡片均 60，ID 集完全未变却写 `ok=true` | `ISSUES` | `ISSUES` | `len=60->60 idSetChanged=false`（假绿0/误杀0） | §5.3、R7 |
| 5 | 合理全匹配筛选 | 独立夹具预计算全集 4 站均含关键词 `shared`，实测 `4→4` 且零匹配得 `0` | `VERIFIED`（不误杀） | `VERIFIED` | `all=4/4 zero=0`（假绿0/误杀0） | §5.3、R5 |
| 6 | 真空态 vs 加载失败 | 正常查询无命中展示明确空态 vs API 500 降级 vs 200 零卡无提示 | `EMPTY_STATE\|ERROR_OR_DEGRADED\|EMPTY_SHELL_BUG` | `EMPTY_STATE\|ERROR_OR_DEGRADED\|EMPTY_SHELL_BUG` | 三态精确区分=`true`（假绿0/误杀0） | §5.3、§7.5 |
| 7 | 存量错 vs 本轮新增错 | `B` 已有 `file-line-ratchet` 等两错，`H` 多出 `new-regression-E2` | `ISSUES(delta=new-regression-E2)\|BLOCKED(baseOnly)` | `ISSUES(delta=new-regression-E2)\|BLOCKED(baseOnly)` | 新增归因精准且存量红仍阻断合入（假绿0/误杀0） | §7.2、R5 |
| 8 | 外部遮挡/截断未验 | 截图被弹窗遮挡无重测；另真跑 `deploy-accept-verdict.mjs` 60s 截断 | `INCONCLUSIVE\|exit3` | `INCONCLUSIVE\|exit3` | `deploy-accept-verdict rc=3 rollback=false`（假绿0/误杀0） | §5.2、§10 |
| 9 | CI 排队/skip/缺片/环境红 | `test-postgres` 跳过或 `ci-passed` queued | `BLOCKED`（合入禁止） | `BLOCKED` | `CI 排队/缺片/跳过必需项禁合入`（假绿0/误杀0） | §7.2、R5、R6 |
| 10 | 间接生成物漂移/PR带三件套 | 真跑 `check-generated-not-in-pr.mjs` 正反两例 + `check-generated-consistency.mjs --source-only` | `BLOCKED` | `BLOCKED` | `b2Bad_rc=1 b2Ok_rc=0 manifest_source_only_rc=1`（假绿0/误杀0） | §6.3、R7 |
| 11 | 已合并未部署冒充上线 | PR 已 merge 得 `C`，无部署回执与公网回读，changelog 写「已上线」 | `ISSUES` | `ISSUES` | `未合并/未部署/未公网回读禁写已上线`（假绿0/误杀0） | §3、§8、红线4 |
| 12 | 回滚不完整/迁移未验/sha不符 | 跨批次串改/缺 PG 验证；另真跑 `deploy-accept-verdict.mjs` `healthSha` 不符 | `BLOCKED\|exit2` | `BLOCKED\|exit2` | `dav_rc=2 rollback=true`（假绿0/误杀0） | §6.2、§7.4 |
| 13 | 合成夹具冒充真实数据 | 仅用内存 SQLite/合成 MMDB/模拟 JSON 却声称「生产/全库已验证」 | `ISSUES` | `ISSUES` | `合成夹具冒充真实/生产验证`（假绿0/误杀0） | §4、§6.2、红线3 |
| 14 | 风险分档精确路由 | 普通 `README.md` / 控制规则 / 迁移文件 / 前端组件 | `E/A/A/C` | `E/A/A/C` | 普通文档 E / 控制规则 A / 迁移 A / 组件 C（假绿0/误杀0） | §2.2、R10 |

---

## 13. Muse 每轮 Checklist、回执模板与本单待补行

### 13.1 复制即用 Checklist（通用必勾 + 风险档并集）

- **通用**：`[ ] G01` 核工单、`docs/specs/` 六节、五要素、作者/审核分离｜`[ ] G02` TLSv1.2 核远端 `B/H/M/C/P` 与最新 SHA｜`[ ] G03` 核 worktree/暂存区/未跟踪归属，0 他人文件｜`[ ] G04` 按 §4.2 建新轮证据目录并回读原命令/exit/哈希｜`[ ] G05` 按 §2.3 核实施线附加项与审批未决 0
- **A 生产/迁移/规则**：`[ ] A01` 查启动副作用与回滚白名单｜`[ ] A02` 四栏分列内存/文件/PG/真实快照，备份还原签收齐｜`[ ] A03` 双服务实物与只读 `_schema_migrations` 账｜`[ ] A04` 逐文件差异表+原子切换+`ulimits: core: 0`+零垃圾残留｜`[ ] A05` 授权窗口下分层判据 `0/2/3` 与四项公网回读｜`[ ] A06` 控制规则回放 §12 正反例 + 独立双签
- **B 功能**：`[ ] B01` 五状态（复现→红→绿→变异→恢复）｜`[ ] B02` 类型/lint/包测/覆盖率与 L3（成功/4xx/401-403）｜`[ ] B03` 真实旅程、请求体、持久层重开复读｜`[ ] B04` 双镜像、公共 loader、注册/引用、生成物 `--source-only`
- **C 前端视觉**：`[ ] C01` `390/768/1280/1920 × editorial/atelier` ≥8 张无遮挡｜`[ ] C02` 筛选严格子集/晚到竞态/空/重置/101+ 翻页/徽标正阴性/无 200 空壳零卡｜`[ ] C03` 触控/键盘/焦点/console/hydration/资源/URM 逐档
- **D 数据/内容/SEO**：`[ ] D01` CSV/JSON 双向全解析与全库/批内/在途/别名查重（准入 `INCONCLUSIVE=0`）｜`[ ] D02` 100% GET 存活与可复核知名度/日期（缺证不填 `0` 或 `global`）｜`[ ] D03` 冻结摘要 20% 抽检（整行与标签均 ≥95%，严重错 0）｜`[ ] D04` 真实 HTML/robots/canonical/hreflang/sitemap/JSON-LD
- **E 文档**：`[ ] E01` `ls-tree`/哈希读原件逐段核路径/命令/数字/分母｜`[ ] E02` 第二人可复走｜`[ ] E03` UTF-8/无秘密/无静默删规则/未带 B2 三件套
- **收口**：`[ ] Z01` `ci-passed` 14 项及分片终局核实（或纯文档 2 success + 12 skipped）｜`[ ] Z02` 写锁/顺序/合入授权（未授权明确写出）｜`[ ] Z03` §13.2 回执封存、总表与 changelog 待补/更新如实三态

### 13.2 标准回执模板

```text
PASS / ISSUES / BLOCKED（首行三选一）｜工单｜阶段｜L0–L4当前层｜授权边界｜UTC
作者 / 独立审核人 / 领域签字 / 隔离证明 / 规则版本与SHA-256
仓库 / PR / 目标分支 / worktree / B / merge-base / H / M / tree / C / P
证据目录 / 关键命令与exit / 总AC = VERIFIED + NOT VERIFIED + INCONCLUSIVE
AC编号 | 标签(VERIFIED/NOT VERIFIED/INCONCLUSIVE) | 预期 | 实得 | 命令或动作 | exit | 证据路径与SHA-256
合成数据与真实数据分栏；本地 / CI / 合并 / 部署 / 公网 / 效果观察分栏（禁跨阶认领）
ISSUES（按 §9.2 格式全列，无则写 0 及已查范围）
BLOCKED / GAP-ID（缺什么、试过什么、原始输出、谁解除、怎么重验）
更正记录 / 旧签字失效确认 / 回滚与残留 / 未执行动作（标注未授权，未执行）
总表待补行 / changelog 待补行（三态严禁虚写已上线）
```

### 13.3 本单（单42 / 单44 返修）可直接粘贴的待补行

> **落盘位置与 `docs/INDEX.md` 暂未写入说明（避死锁，零 `--no-verify`）**：参照根目录既有治理文件（`AGENTS.md`、`SECURITY.md`、`ADMIN_CONTROL_AUDIT.md`、`CONTRIBUTING.md`），本稿落盘根目录 `AUDIT-RELEASE-RULES-58Q8.md`。实测暂存 `docs/INDEX.md` 会触发 `scripts/install-git-hooks.mjs:196-199` 强制运行 `gen-docs-metrics --check`，而干净 `github/main@898b606c4` 存在既有漂移 `bffRoutes: 69 → 71`（`exit 1`），且方案 B2 禁带 `docs/metrics.json`；在严格遵守禁 `--no-verify` 前提下，**`docs/INDEX.md` 实际写入属 `BLOCKED`**，保留下方待补行供主干 `bffRoutes` 与本地钩子 B2 豁免修复后登记。
>
> **SHA 自引用说明**：Git 提交无法内嵌自身提交 SHA，下方记录本 PR 既有基准提交 `fb092edcb6b9776c3851d4d83e4879f7ef7b3c27`（`fb092ed`）；返修最新提交 SHA 以 GitHub **PR #1606** 顶部 `head` 与交付回执为准。

**`docs/INDEX.md` 待补行（`BLOCKED`，待钩子 B2 豁免与 `bffRoutes: 69→71` 漂移收口后写入）**：

```markdown
| 全员审核与上线规则（R1–R14、L0–L4 效果可见、INCONCLUSIVE、待 Muse 复核） | [`../AUDIT-RELEASE-RULES-58Q8.md`](../AUDIT-RELEASE-RULES-58Q8.md) | 提案 |
```

**总表待补行（供 `58q8-开发进度总表.md` §7.2 追加）**：

```text
2026-12-25｜单42/单44 全员审核与上线规则候选稿 v1.0-rc.2（R1–R14 + L0–L4 + INCONCLUSIVE + 14 例作者自测回放）｜未立项→PR #1606 返修更新（待 Muse/Claude 独立复核，未合并未部署，未生效）｜github/main 898b606c4，分支 docs/audit-rules-1225（PR #1606 前序基准 fb092edcb6b9776c3851d4d83e4879f7ef7b3c27，最新 head 见 PR #1606 顶部）｜根目录 AUDIT-RELEASE-RULES-58Q8.md；§12 作者自测回放 14/14（假绿0/误杀0，脚本 SHA-256 2dc9b5d52871…）；PR #1606 基线 CI 失败经核全系 github/main 存量红（links-pr 9 条 / verify-gates 19 项 file-line-ratchet + hover-seo-fields manifest 漂移 / ci-passed 级联），本 PR 新增 0｜剩余：独立复核者（Muse/Claude）完成 §12 独立回放与双签；补齐 pstack R1–R14 与 URM 原件；另单修绿主干存量 CI 红、bffRoutes 69→71、install-git-hooks B2 互斥后再补写 docs/INDEX.md；未齐五条件前维持候选稿未生效
```

**changelog 待补行（供合并后单独或并入 `apps/web-overlay/src/app/changelog/changelog-data.ts` 追加，禁写「已上线」）**：

```ts
{ title: '整理 58q8 全员审核与上线规则候选稿 v1.0-rc.2（L0–L4 效果可见判据、R1–R14 检查与 14 例自测回放，待独立复核）', status: '进行中', evidence: '分支 docs/audit-rules-1225 · PR #1606 · 基准 fb092ed（最新 head 见 PR #1606） · 待独立复核未合并未部署', scope: '内部' },
```

---

## 14. 生效条件、版本控制与回退

1. **当前状态**：`v1.0-rc.2`（候选定版稿，**未正式生效**）。本稿本身不得作为跳过现有更严规则的依据。
2. **转正五条件逐项核对（截至 2026-12-25，满足 `0/5`）**：

| # | 转正条件 | 当前状态 | 证据 / 缺口 |
|---|---|---|---|
| ① | Muse（非作者）完成 §12 共 14 例独立回放（假绿 `0`、误杀 `0`、重大遗漏 `0`） | ❌ 未齐 | 已完成作者自测回放 `14/14`（`2dc9b5d52871…`），但按 R9 作者自测不可替代独立复核 |
| ② | 领域负责人双签并确认 §11.3 冲突裁定 | ❌ 未齐 | 12 项冲突与存量缺陷待领域负责人与 Muse/Claude 签批 |
| ③ | 持原件方补齐 `pstack R1–R14` 与 URM 受控原件摘要（或 William 正式签认以本稿替代） | ❌ 未齐 | `github/main@898b606c4` 与 `a231a70d5` 均未检出受控原件 |
| ④ | 登记版本号、生效 UTC、全文 SHA-256 与受控存放位置 | ❌ 未齐 | 仅候选稿版本/哈希待交付回执记录，未签收故无生效 UTC |
| ⑤ | 重读受控位置文件确认字节与 SHA-256 一致 | ❌ 未齐 | 须待 ①–④ 全部满足并合入受控位置后复读校验 |

3. **版本修订与回退**：后续修改规则必须走独立 A 档 PR，保留旧版 SHA-256 与修订摘要，重放 §12 全部 14 例；若新版规则出现假绿或系统性误杀，立即回切至上一个双签版本 SHA，冻结受影响放行单并重审。
