# AGENTS.md

## 工作方式

- 严格读取 `docs/specs/` 下的立项规格文件开工，遵守目录与文件写权限边界；不动他人在途 hunk 或他人在途文件，确需跨边界变更必须先 @架构师 确认。
- 开发闭环：存储/契约确认 → 前后端并行编码 → 测试工程师浏览器实测出证据。
- 回报要贴命令原文、exit code 与原始统计/输出，数字只能来自本次实跑；覆盖面、文件数或条目数对不上必须核清，不用“收集去重”等说法带过；跑不通或前提不成立就如实说明，不粉饰、不改断言凑绿。
- 所有问题自主决定执行，不必逐项请示；提交/推送只在工单明确授权时做，工单写「不提交不推送」时不碰 commit/push（共享仓库有其他团队在同步，越权推送会互相覆盖）。
- 提交/推送完成后把 sha 台账同步发进「全员发布群」，不能只报在单聊——成员看不到状态图会把已完成的事当待办（已因此让四人重复排活）。
- 只提交自己验证过的文件，绝不 `git add -A` —— 收敛期工作树混着他人的在途改动和调试垃圾，全量提交会把半成品推上去、甚至回退 HEAD 已有修复。
- 改公共 loader（`apps/web-overlay/src/lib/data-loader.ts`）字段集必须同批更新守卫测试，裁剪字段还须在 `types/navigation.ts` 注释写明缺省语义与消费写法；守卫未更新视为未交付。原因：64e682eb 裁剪未配测试直接引出三条 CI 真红（W253 ③，双签）。
- 源码与测试是双份镜像（`apps/web-overlay/` 与 `apps/web/`，测试运行时读的是镜像）：改动两边同批同步、逐字节一致，验证与变异两边都要命中；只改一边会假绿，变异也抓不到。
- HTML 净化唯一入口：`apps/web-overlay/src/lib/sanitize.ts`（R12/R21，isomorphic-dompurify + CSP meta）。任何地方要把不可信 HTML 变成可渲染/可导出的 HTML，只调这里，不许各自写正则清洗、不许直接 innerHTML / Blob 导出原始 HTML；服务端快照清洗（`apps/api/src/routes/archive.ts` 的 sanitizeSnapshotHtml）是第一层，导出前净化是第二层。
- 守卫断言要两棵树皆过：提交树（`git worktree` 物化 HEAD）与主工作区（混着他人未提交的重构，源码形态可能不同），逐条各验一次再交；只验工作树形态，推上去 CI 依旧红。

## 本地环境

- 读写 UTF-8 源码/文档时不要用 PowerShell 默认文本往返；用 Node fs 或字节安全的编辑方式，或用 `Get-Content -Encoding utf8`，避免 GBK 解码造成乱码、吞行或结构损坏。
- 改代码或跑实验不要用 PowerShell 的 `.Replace()`、`node -e`（引号会被吞、改动可能静默不生效），用 Node fs 字节安全地改；构建、变异等临时实验只在仓库外临时目录或 `git worktree` 副本里做，绝不碰主工作区的已跟踪文件，也不要在共享树用 `git stash` 造干净树（stash 不收未跟踪文件，会让依赖错配并破坏并行会话）；误改了按实验前哈希/备份还原到实验前状态，别直接 `git checkout HEAD -- <file>` 覆盖他人改动。
- `git worktree` 副本没有 `node_modules`，pre-push 门禁会因依赖解析不到而拒推；装好依赖重推，绝不跳钩子绕过。原因：W224 起同一坑反复出现，跳钩子等于交付未过门禁的代码。
- 临时起的服务/实验进程只终止自己 spawn 的 PID，禁按端口或进程名匹配去杀（有过自匹配误杀宿主的教训）；被 Windows 文件锁顶住的临时目录不强制清理，`git worktree prune` 摘掉注册即可。
- 访问远端仓库要强制 TLSv1.2（`git -c http.version=TLSv1.2 fetch/push`），否则卡在 TLS handshake；根因是握手协议协商，不是凭据。

## 生产上传与部署规范（58q8.com，CD 安全改造版）

生产部署以 `.github/workflows/deploy.yml`（CD 安全改造版 2026-12-18）为唯一入口；生产实测与验收回读 `www.58q8.com`（apex 58q8.com 永久 301→www）与 `www.shanyanghu.com`。`push main` 只跑 plan job 出增量 manifest，不部署、不碰 secrets。

1. **触发与基底门禁**：
   - 真部署仅 `workflow_dispatch` 且显式 `dry_run=false`，job 挂 `environment: production` 并硬校验 ref 必须为 main。
   - 仓库变量 `BASELINE_CONFIRMED=true` 且 `DEPLOY_BASE_SHA` 与入参 `base_sha` 一致，否则只允许 dry-run。
   - 禁止复活 `push live-sync-1204` 自动部署，禁止以 `root@8.140.52.52` 直连部署。
2. **身份与增量门禁**：
   - 部署身份为低权用户 `navhub-deploy`（拒绝 root），forced-command 入口限定 deploy/rollback/scp 上传三形态，host key 由 `DEPLOY_HOST_KEY` 预置 pin（禁 ssh-keyscan TOFU）。
   - 部署前跑 `node scripts/deploy-plan.mjs` 生成 manifest；deletions 非空须显式 `confirm_deletions`，须显式 `confirm_live_compare` 与现网逐文件比对并保留他人生产改动，破坏性迁移须 `allow_destructive_migration` 且先在线备份。
3. **隔离构建与产物校验**：
   - 构建在 GitHub-hosted runner 隔离完成，生产机不跑构建或重跑测试。
   - 前端使用独立临时 `NEXT_DIST_DIR`，构建成功（`BUILD_EXIT:0`、TS 0 错误）后清 `apps/web/tsconfig.json` 临时行、产物文本替换 `.next`、打包排除 cache/types/dev/lock；上传前校验 `static/chunks/` 指纹标志（`_nhp=`、`marketplace-manager-trigger`、`site-hero-decision-card`、`similar-algo-lab-toggle`）。
   - 后端 `apps/api` 打包 `main.mjs` 时 `--external` 仅保留服务器实存原生模块（`better-sqlite3`、`sqlite-vec`、`onnxruntime-node`、`@huggingface/transformers`），其余内联并带 `--banner:js="import { createRequire as __navhubCreateRequire } from 'node:module'; const require = __navhubCreateRequire(import.meta.url);"`，上传前必过 `node --check`。
4. **原子切换与零垃圾**：
   - `scripts/ops/deploy-atomic.sh` 采用 `/tmp/*.tar.gz` → `.next-stage` → 原子 `mv` 替换，验证通过后当场删除 `.next-bak*` 与 `/tmp/*.tar.gz`。
   - 严禁服务器保留多份备份、`next-*.tgz`、调试垃圾或删除 `docker-compose.yml` 中 `api`/`web` 的 `ulimits: core: 0`；`data/backups/` 仅保留最新 1–2 份每日全量自动备份。
5. **清缓存与强制验收**：
   - 容器更新后立刻清 Nginx 代理缓存 `/www/server/nginx/proxy_cache/navhub/*`。
   - 按 `scripts/deploy-accept-verdict.mjs` 三档判据（`VERIFIED_VERSION` / `VERSION_BAD` / `INCONCLUSIVE`）验收 `/api/health` 版本、核心路由（`/`、`/marketplace`、`/site/nav-13c7322f7903`、`/api/health`、`/api/similar?q=cp.baidu.com`）、首页完整页（>500KB 且无降级横幅；180/1293 徽标不作降级判据）与所有 `/_next/static/chunks/*.css` 200，真浏览器验证本次特性与关键功能 0 控制台/水合报错，复核 `df -h /` 与部署目录无遗留临时包；失败自动回滚并建 Issue。
