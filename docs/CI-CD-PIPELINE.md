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

## 五、安全启用（2026-12-18 William 点选「安全改造后启用」）

对方 Antigravity 的 deploy.yml / ci-build-release.mjs / deploy-atomic.sh
已嫁接进来并完成安全改造（分支 ci/cicd-secure-enable-1218）：

- **触发**：删 push live-sync-1204 自动部署。push main 只跑 plan job
  出增量 manifest + 迁移守卫报告（不部署、不碰 secrets）；真部署仅
  workflow_dispatch 且显式 `dry_run=false`（默认 true 只出计划），
  job 挂 `environment: production`，内硬校验 ref 必须是 main。
- **基底门禁**：仓库变量 `BASELINE_CONFIRMED` 未设为 `true`、或
  `DEPLOY_BASE_SHA` 未设/与入参 base 不一致，真部署直接 fail。
  服务器侧 deploy-atomic.sh 同步要求 `ops/.baseline-confirmed` 标记
  文件存在（回滚不受限）。
- **增量门禁**：部署前跑 deploy-plan manifest；deletions 非空须显式
  `confirm_deletions`；须显式 `confirm_live_compare`（已按 manifest
  与现网逐文件比对、保留他人生产改动）；health 若暴露 build sha 且
  与基底/目标均不一致自动阻断。整包产物替换（.next/node_modules/
  public 原子 mv）只在基底确认、无未入仓生产补丁后才允许——这正是
  基底门禁存在的理由，不绕过「只上传修改代码」定则的比对要求。
- **迁移守卫**：`scripts/check-destructive-migrations.mjs` 查
  base..head 全 diff（新增行 DROP TABLE|COLUMN|INDEX|VIEW|TRIGGER|
  DATABASE|SCHEMA、TRUNCATE、ALTER TABLE...DROP；既有迁移被改/删/
  重命名一律报）。放行仅 dispatch 显式 `allow_destructive_migration`。
- **验收**：health 版本、58q8 首页完整页判据（>500KB 且
  无降级横幅文案；180/1293 徽标不误判）、
  核心路由、CSS chunk；失败自动回滚 + 建 Issue。skip_tests 仅
  dispatch、默认 false，开启时 summary 警告。

### 部署身份设计（低权 + forced command + host key pin）

- 服务器用户 `navhub-deploy`：非 root、不进 docker 组（docker 组
  等同 root）、无 sudo 全权。sudoers 唯一放行一行：
  `navhub-deploy ALL=(root) NOPASSWD: /www/wwwroot/www.58q8.com/ops/deploy-atomic.sh`
  （deploy-atomic.sh 与入口脚本均 root 所有、部署账号不可写）。
- authorized_keys 一行：
  `restrict,command="/usr/local/bin/navhub-deploy-entry" ssh-ed25519 <公钥> github-deploy`
  入口 `scripts/ops/deploy-entry.sh` 只认四种形态：`scp -t
  /tmp/release-<12hex>.tar.gz`、`scp -t /tmp/api-main-<12hex>.mjs`、
  `deploy --target=... --version=... --sha=<40hex>`、`rollback`，
  其余拒绝。部署密钥拿不到 shell、写不了特权脚本。
- host key pin：secret `DEPLOY_HOST_KEY` 预置完整 known_hosts 行，
  workflow 用 StrictHostKeyChecking=yes 校验，禁 ssh-keyscan TOFU。
- secrets 清单（Environment `production`，值只进 GitHub 设置页，
  私钥不经聊天/日志）：`DEPLOY_HOST`、`DEPLOY_USER`
  （=navhub-deploy，workflow 拒绝 root）、`DEPLOY_SSH_KEY`（专用
  ed25519 私钥）、`DEPLOY_HOST_KEY`（known_hosts 行）。仓库变量：
  `BASELINE_CONFIRMED`、`DEPLOY_BASE_SHA`。

### William 本人步骤（启用前，顺序执行）

1. **GitHub Environment**：仓库 Settings → Environments → 新建
   `production` → Required reviewers 加自己 → Deployment branches
   选 Selected branches 只加 `main`。
2. **服务器建低权用户与入口**（宝塔终端/SSH 以 root 执行；本线无
   安全通道未代改，命令如下，私钥在服务器生成后只粘贴进 GitHub
   secrets 设置页，不发聊天）：
   ```bash
   useradd -m -s /bin/bash navhub-deploy
   install -o root -g root -m 0755 scripts/ops/deploy-entry.sh /usr/local/bin/navhub-deploy-entry
   install -o root -g root -m 0755 scripts/ops/deploy-atomic.sh /www/wwwroot/www.58q8.com/ops/deploy-atomic.sh
   echo 'navhub-deploy ALL=(root) NOPASSWD: /www/wwwroot/www.58q8.com/ops/deploy-atomic.sh' > /etc/sudoers.d/navhub-deploy
   chmod 0440 /etc/sudoers.d/navhub-deploy && visudo -c
   sudo -u navhub-deploy ssh-keygen -t ed25519 -N '' -f /home/navhub-deploy/.ssh/github_deploy
   install -d -o navhub-deploy -g navhub-deploy -m 0700 /home/navhub-deploy/.ssh
   printf 'restrict,command="/usr/local/bin/navhub-deploy-entry" %s\n' \
     "$(cat /home/navhub-deploy/.ssh/github_deploy.pub)" \
     > /home/navhub-deploy/.ssh/authorized_keys
   chown navhub-deploy:navhub-deploy /home/navhub-deploy/.ssh/authorized_keys
   chmod 0600 /home/navhub-deploy/.ssh/authorized_keys
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub   # 回读指纹核对
   cat /etc/ssh/ssh_host_ed25519_key.pub              # 拼 known_hosts 行入 DEPLOY_HOST_KEY
   ```
   私钥文件 `/home/navhub-deploy/.ssh/github_deploy` 内容粘贴进
   Environment secret `DEPLOY_SSH_KEY` 后，删除服务器上的私钥文件
   （`shred -u`），只留公钥与 authorized_keys。
3. **填 secrets/变量**：按上清单在 Environment `production` 填
   4 个 secrets；仓库 Variables 先不设 `BASELINE_CONFIRMED`。
4. **定基底**：确认现网代码与哪个 main 提交一致、无未入仓生产补丁
   后，设变量 `DEPLOY_BASE_SHA=<基底SHA>`、`BASELINE_CONFIRMED=true`，
   并在服务器 `echo <基底SHA> > /www/wwwroot/www.58q8.com/ops/.baseline-confirmed`。
5. **首部署**：Actions → Deploy Production → Run workflow（main
   分支）先 `dry_run=true` 看 manifest；确认无误后 `dry_run=false`
   + 勾 confirm_live_compare（及需要的 deletions/迁移放行），
   在 Environment 审批处批准。成功后把 `DEPLOY_BASE_SHA` 更新为
   本次部署 SHA。

在上述步骤完成前：不要填 root 私钥、不要 Run 真部署；push main
只会出计划，不会触碰生产。

## 六、CI 分级闸门（2026-12-30）

真部署（`workflow_dispatch` 且 `dry_run=false`）在进入 `environment: production`
审批前，必须先通过 `deploy.yml` 中的前置 `gate` job：

- **强制接线**：`deploy` 显式声明 `needs: [plan, gate]` 且
  `if` 包含 `needs.gate.result == 'success'`；`gate` 不接受 `skip_tests` 绕过，
  不挂 `continue-on-error: true`，只声明最小权限 `contents: read` + `actions: read`。
- **判定逻辑**：`scripts/lib/deploy-ci-gate.mjs`（CLI `scripts/deploy-ci-gate.mjs`，
  纯 Node 内置零依赖）动态解析 `.github/workflows/ci.yml` 中 `ci-passed.needs`
  的 14 个上游作业与矩阵分片（当前共 23 个实例：`test-sqlite` 3 片、`test-e2e` 8 片、
  其余 12 个单作业），只采信 `main` 上 `push` / `workflow_dispatch` 触发的最新已完成 run
  （拒绝 PR `docs_only` 跳过跑出的假绿）。
- **不可豁免态**：无 CI run、排队/进行中、`cancelled` / `timed_out` / `skipped` /
  缺失分片、API 故障或 `ci-passed` 本身异常均一律 fail-closed 阻断。
- **过渡豁免清单**：`.github/deploy-ci-exemptions.json`（`policy.mode = "shrink-only"`，`weeklyCleanupTarget = 2`，`maxTtlDays = 60`），
  按 2026-12-30 Muse 裁定刷新为当前存量失败集——取自 `main@89062e1ee` 全量 run `52689534940`
  （PR `#1865`，与 PR `#1867@0310a4ae` run `52690240489` 完全一致，且与 `main@75effcf63` 零代码差异）的 **16 项**实锤上游失败实例（分 8 周错峰到期：`2027-01-06`–`2027-02-24`，每周清 2 项）。
  原 `51559096533` 中已转绿的 `test-postgres` 已移出豁免；`changes`、`warm-pnpm-store`、`test-postgres`、`check-web-overlay`、`docker-smoke`、`audit`、`mcp-http-smoke` 共 7 个绿灯上游实例不可豁免。
  - 每次真部署前先运行 `--check-shrink-against`（对比 `DEPLOY_BASE_SHA`）与
    `--validate-exemptions`：禁止扩张数量、禁止新增/替换 job 或分片、禁止延长到期日、
    禁止同日堆积到期、禁止豁免 `ci-passed` 或手动作业。
  - 失败集为未过期清单子集且零新增红时放行（`exempted-pass`），并提醒本轮已转绿可删条目。
  - `entries` 清零后自动收紧为 `strict-all-green`（全绿才放行）且永久锁定不可重启豁免。
- **验证入口**：`scripts/deploy-ci-gate.test.mjs`（24 例，含旧版无闸门证伪、
  变异测试、端到端 shell 仿真与豁免清单校验）及
  `node scripts/deploy-ci-gate.mjs --check-workflow .github/workflows/deploy.yml` /
  `--validate-exemptions`。

## 七、Runner 策略：默认 GitHub-hosted `ubuntu-latest` 与可信 push 自托管例外（2027-01-01）

- **背景（实测堵点）**：2026-12-27 至 2027-01-01，3 台本机 WSL2 Linux 自托管 runner（`znwzdh-ci-linux`）因 `ext4.vhdx` 缺失持续离线，导致 `main@4c5dff76` 的 CI run `52712882921` 中 21 个核心作业全部排队超时 `cancelled`（`ci-passed` 级联失败），进而被第六节部署分级闸门拦截，阻塞 12 单串行队列落地；同时 `ubuntu-26.04` 钉版镜像在托管池中也存在排队延迟。
- **现行策略**：
  1. **全仓默认 `ubuntu-latest`**：全部 16 个 workflow 的 Linux 作业均默认运行在 GitHub-hosted `ubuntu-latest`（`ci.yml` 顶层 `NPM_CONFIG_REGISTRY` 统一直连 `https://registry.npmjs.org/`），合并至 `main` 后主干 CI 可立即产出完整实跑结论，不再因本机自托管 runner 离线卡死。
  2. **保留可信 `push` 自托管例外（显式变量门控）**：`ci.yml` 的 12 个核心 Linux 门禁作业保留表达式
     `github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') && vars.USE_SELF_HOSTED_MAIN_CI == 'true' && fromJSON('["self-hosted", "Linux", "X64", "znwzdh-ci-linux"]') || 'ubuntu-latest'`。
     - **安全理由**：`pull_request` / `pull_request_target` / fork PR 永不调度到长期自托管 runner，防止不可信代码访问本机宿主机或凭据；
     - **运维与回退理由**：默认未配置 `USE_SELF_HOSTED_MAIN_CI` 即 100% 走 GitHub-hosted；未来在独立窗口按既有预案重建并验活 WSL2 `znwzdh-ci-linux` 后，仅需设置仓库变量 `USE_SELF_HOSTED_MAIN_CI=true` 即可免改 workflow 切回自托管，异常时删/关变量即刻秒退 `ubuntu-latest`；全程不执行 `wsl --unregister`、不删盘、不取消在途 CI。
- **守卫覆盖**：`scripts/lib/workflow-actions.test.ts` 与 `scripts/ci-pnpm-cache.test.ts` 锁死全仓零 `ubuntu-26.04` 残留、零无门控 `self-hosted` 死锁、零 `pull_request` 自托管越界。
- **Hosted 运行时硬化（2027-01-01，分支 `ci/hosted-hardening-0101`，未合并未部署）**：
  1. `ci.yml`、`diy-layout-e2e.yml`、`responsive-nightly.yml` 补齐 `NODE_OPTIONS` `--max-old-space-size=4096`（与 `deploy.yml` 对齐），并在 `ci.yml` `test-e2e` 内以 4GB 堆预建 `apps/web/.next-e2e`（对齐 `diy-layout-e2e.yml` `#1494` 复用 `BUILD_ID`），同时将 `test-e2e` `timeout-minutes` 调至 `75` 并注入 Playwright `--global-timeout=3300000`（55 分钟，留足 20 分钟缓冲保证优雅落盘 `junit-e2e-*.xml` 并以 `failure` 而非不可豁免的 `cancelled` 收尾），根治 8 分片 2048MB 构建 OOM 与 60 分钟硬取消丢 JUnit 故障；
  2. `ci.yml` `changes` 作业改为 `git -c core.quotepath=false diff`，消除中文文档 PR 因路径转义加引号误判 `docs_only=false` 触发全量 24 作业占队列的问题；
  3. 全仓 11 处废弃短参数 `tail -N`/`head -N`（`ci.yml` 10 处 + `indexnow.yml` 1 处）统一改 POSIX `tail -n N`/`head -n N`，修复 Ubuntu `uutils-coreutils` 报错；
  4. `responsive-nightly.yml`（`upload-artifact` v7）与 `links-weekly.yml`（`actions/cache` v6）对齐 Node 24 兼容 SHA（避让 M3-4 `#1964` 在 `ci.yml` L1471–1506 / L1559–1575 的行段）。
