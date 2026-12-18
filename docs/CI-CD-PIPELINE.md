# CI/CD 流水线：现状、方案比较与部署段设计

> 2026-12-18。配套落地：`scripts/deploy-plan.mjs`（增量部署计划生成器）、
> `.github/workflows/deploy-plan.yml`（手动出计划，不部署）、ci.yml PR
> 取消策略、bundle-diagnose 缓存口径对齐。本文只定设计与待点选项，
> 不改 secrets、不改权限白名单、不部署生产。

## 一、现状瓶颈（实测数字）

- 最近 100 个 run 中 CI 20/20 失败，均时 11.5 分钟；DIY 工作流 15/15
  失败。失败不是偶发，是队列与环境层面的系统性问题：main push 走自托管
  runner（电脑 WSL2），runner 无人接单时 run 长时间 queued；PR 走
  GitHub-hosted，旧 push 的 run 不取消时白占 runner 槽位。
- 开放 PR 107 个，required checks 三项。PR 堆积 + 每 PR 全量重作业，
  新 push 不取消旧 run 会让同一 PR 的过期结论继续烧分钟数。
- 部署段没有机器可读的增量计划：同步面靠人肉核对，删除文件与
  migration 命中没有强制标记，整树覆盖事故（public 整组 404）的前置
  防线只靠纪律，没有产物可审。
- 缓存口径不齐：bundle-diagnose 仍用 setup-node 的 `cache: pnpm`
  （每 ref 各存一份，ci.yml 已于 2026-12-16 治理为 restore-only 稳定
  key），且 checkout 未关 persist-credentials、setup-node SHA 与
  ci.yml 不一致。

已落地的微调（本批）：

1. ci.yml concurrency 改为仅 PR 事件 cancel-in-progress：PR 新 push
   取消旧 run 省 runner；push main 不取消，保 ci-passed 必需汇总检查
   always() 上报。
2. bundle-diagnose 对齐 ci.yml：cache/restore 稳定 key、
   persist-credentials: false、setup-node SHA 对齐。

## 二、三条路径比较

### A. 微调（只做上面两项 + 修红）

- 成本最低、零新面；但部署段仍无计划产物，删除/migration 靠人记，
  107 个 PR 的积压与部署核对成本不变。
- 适合作为止血，不解决「增量同步面可审」这个结构问题。

### B. workflow_dispatch 增量计划 + 健康门禁 + 回滚（推荐）

- 新增 deploy-plan：手动触发、只读权限、无 secrets，产出 manifest
  artifact（分类、deletions 人工确认、web/api/migration 标记）。
- 部署仍由人/协调线执行宝塔增量同步，但同步清单以 manifest 为准，
  同步后双域名 200 门禁 + 公网回读，失败自动回滚到同步前文件集。
- 优点：不引入生产凭据进 CI，不改变现有上线流水线定则（复核通过 →
  PR → CI 绿 → 合并 → 增量部署 → 双域名 200 与公网回读）；每一步
  可审、可停、可回滚。缺点：部署触发仍是手动，速度上限受人在线影响。

### C. 全自动 CD（main 合并即部署）

- 速度最快，但需要把生产部署凭据放进 GitHub secrets、配 environment
  保护与审批、服务器侧接收端改造；当前 CI 20/20 失败、main 信号不稳，
  全自动会把不稳定信号直接放大到生产，且与「只上传修改代码、落地前
  与现网比对」定则冲突面最大。
- 前置条件（CI 转绿稳定、secrets 治理、回滚自动化实测）未齐，
  现在上是拿生产可用性换速度，不推荐。

**推荐 B**：本批已落地 B 的计划段；健康门禁与回滚段按第三节设计，
待点选后分批实施。

## 三、部署段设计（B 路径）

1. **出计划**：以现网已部署 SHA 为 base、待部署 SHA 为 head 跑
   deploy-plan，manifest 随部署记录留档。deletions 非空必须人工逐条
   确认；requires.migration 为 true 必须先评估备份与停写窗口，
   不随普通增量同步直接上。
2. **增量同步**：只同步 manifest 中 production 类文件，绝不打包
   上传全部代码、绝不整树 swap 覆盖（2026-12-14 定则）；构建在
   电脑/云电脑完成，服务器不跑构建与重测试。
3. **现网比对**：落地前把待同步文件与服务器现网逐文件比对，
   保留他人同时开发上传的改动；比对不一致先停下核对，不强覆盖。
4. **双域名 200 门禁**：同步后立即验 www 与裸域（301→www）首页
   200 且为完整版（横幅 + 计数 + 体积三者同看，180/1293 是完整页
   徽标不是降级）；任一不过即触发回滚。
5. **自动回滚**：同步前留存被覆盖文件的现网副本清单（只留本次
   变更面，不做整站备份）；门禁失败按清单还原并复验 200，
   先恢复可用再排查。
6. **公网回读**：回读新功能在公网可见（搜索命中/详情页 200 等
   真实路径），回读不过不算部署完成；部署记录写明 base/head SHA
   与 manifest 链接，verdict 绑定 SHA。

## 四、待 William 点选

1. **secrets**：是否把任何生产凭据放入 GitHub secrets（B 路径不需要；
   C 路径必需）。默认不放。
2. **环境保护**：是否为 deploy-plan 或未来部署 job 建 GitHub
   environment + 必需审批人（影响手动触发摩擦）。
3. **升配**：服务器 2 核/1.75G 容量墙与自托管 runner 稳定性——
   升配、或把 main CI 迁回 GitHub-hosted、或维持现状观察，三选一。
4. **DIY 工作流 15/15 失败**：停用、修复还是并入 ci.yml，
   需单独定性后点选。
