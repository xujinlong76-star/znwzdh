# G0 preflight 合入 main 最小切片方案（#W957 / W958，2026-12-25）

- 分支/worktree：`docs/dsh-preflight-g0-plan-1225`，`C:\Users\88\Desktop\web\wt-dsh-preflight-g0-plan-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`
- 依据：W941 `deliverables/ops/部署前preflight规范对齐审计-1225.md` 的 G0 发现
- 性质：**只出方案，不实施合入**；未改 `scripts/deploy-preflight.mjs`、`AGENTS.md`、`.github/workflows/*.yml`、生产服务器与任何环境变量，未打印密钥/Token/.env 内容。

## 1. G0 两文件 SHA / 字节 / 行数（实读）

| 文件 | 旧树 `cf4852df8` blob / 字节 / 行数 | `github/main 898b606c4` blob / 字节 / 行数 |
|---|---|---|
| `scripts/deploy-preflight.mjs` | `be8e89266d26ba785a5b2e833d6bb704d3f352a8` / **7166B** / **170 行** | **MISSING**（`git cat-file -e` exit 128） |
| `AGENTS.md` | `2c327b278f4f3d778347349becc5e8cfdb445690` / **12815B** / **69 行** | `94bcd9d6a5e0a1b0b3bcc5dd103a3fa5537fef03` / **3854B** / **22 行** |

命令原文与 exit：
```
git -C 源码镜像 rev-parse cf4852df8:scripts/deploy-preflight.mjs  → be8e89266d26ba785a5b2e833d6bb704d3f352a8
Get-Item ...\scripts\deploy-preflight.mjs                        → 7166B / 170 行
git -C <wt> cat-file -e github/main:scripts/deploy-preflight.mjs  → exit 128 (MISSING)
git -C <wt> cat-file -s github/main:AGENTS.md                     → 3854B / 22 行
git -C <wt> diff --stat cf4852df8 github/main -- scripts/deploy-preflight.mjs AGENTS.md
→  AGENTS.md | 48 +----------- ; scripts/deploy-preflight.mjs | 170 --- ;
   2 files changed, 3 insertions(+), 215 deletions(-)
```

**关键差异解读**：`AGENTS.md` 的 diff 不只是「少了 §生产上传与部署规范（L39-69，31 行）」。main 的工作方式与本地环境还**精简约 12 条**（共享工作树重读、快照不粉饰、选项卡拍板、守卫两树皆过、生成物铁律、生产站点域名口径等），同时改写/精简了 3 条。**因此严禁 `git checkout cf4852df8 -- AGENTS.md` 整文件覆盖**（会回退 main 已落地条款并触发 main 侧一致性漂移）；最小切片必须是「main AGENTS.md 末尾追加一节」，绝不整文件替换。

## 2. 与 main 的冲突预测（双签必读）

| # | 冲突 | 证据 | 等级 | 处置建议 |
|---|---|---|---|---|
| **C1** | **部署触发链互斥**：旧树 preflight 与规范节要求 `git fetch github live-sync-1204` 且 `HEAD..github/live-sync-1204==0`（L21/L47/L57-67；规范 L44/L46），但 main `.github/workflows/deploy.yml:4-5` 明确「**删除 push live-sync-1204 自动部署**」，真部署仅 `workflow_dispatch` + `dry_run=false` + `environment: production` + `DEPLOY_BASE_SHA`；`docs/CI-CD-PIPELINE.md:99` 同口径 | `git show github/main:.github/workflows/deploy.yml \| Select-Object -First 20` | **致命** | 必须先裁定部署链用哪套：A 案按 main 现行 CD 链改写规范节、不合旧 preflight；B 案若坚持合旧 preflight，须先恢复/确认 `live-sync-1204` 为部署基线，否则合入即误导 |
| **C2** | **SSH 身份互斥**：旧 preflight L20 默认 `root@8.140.52.52`（`NAVHUB_DEPLOY_HOST` 可覆盖）；main `deploy.yml:8-9` 用低权 `navhub-deploy`（拒绝 root）+ `DEPLOY_HOST_KEY` pin | `deploy.yml:4-14` | **高** | 若选 B 案，把 `REMOTE_HOST` 默认值改为 `navhub-deploy@...` 并去 root；或由 preflight 只读检查 `deploy-atomic.sh` 的 host 配置而非自连 SSH |
| **C3** | **镜像/生成物校验口径**：旧 preflight L73-97 调 `check-web-overlay.mjs` 并以正则猜 exit 1；main CI 用 `check-generated-all.mjs` 六链 + `check-generated-consistency.mjs --source-only` | W941 §1.2 / G3；`ci.yml:1610-1624` | 中 | 选 B 案时替换为官方 `--check` 退出码，或在方案 A 下直接引用 main 现有六链 |
| **C4** | **主域口径措辞**：旧规范节 L41 写 `8.140.52.52` / `58q8.com`，main `AGENTS.md` 已更新为「www.58q8.com 主域、apex 301→www、www.shanyanghu.com 首页 200」（系统上下文同口径） | main `AGENTS.md` vs 旧树 L41 | 低 | 追加节时统一措辞为 www 主域，避免同文件两处口径打架 |
| **C5** | **pre-commit 冲突**：从 `898b606c4` 派生的非 main 分支，pre-commit 会跑 `check-generated-consistency.mjs --source-only`，因 main 基线迁移 manifest 漂移必红（W922/W932 实证：`hover-seo-fields.ts` + `hover-seo-copy-1224.json` 两处） | W941/W932；`.git/hooks/pre-commit:67-70` | 中 | 按 `docs/CODE-REVIEW.md:212-228` + W899 统一口径 `NAVHUB_SKIP_PRECOMMIT=1` + 三行 footer；pre-push 全量门禁照常跑通 |

## 3. 最小切片方案（双签二选一）

### 方案 A（推荐 · 真正最小切片，零口径冲突）

**目标**：让 main 的 AGENTS.md 具备「生产上传与部署规范」章节，且与 main 现行 CD 链（deploy.yml / deploy-atomic.sh / deploy-plan / deploy-accept-verdict）一致；**不新增旧树 preflight 脚本**（main 已有更强的基底+增量+验收门禁）。

- 改动量：仅 `AGENTS.md` 末尾追加 1 节（约 30 行），改写旧树 L39-69 的 4 小节以引用 main 现行门禁：
  1. 上传前对齐：`node scripts/deploy-plan.mjs`（base/head 增量 manifest）+ `BASELINE_CONFIRMED=true` / `DEPLOY_BASE_SHA` 基底门禁 + `confirm_live_compare` 现网比对（对应 `deploy.yml` 与 `docs/CI-CD-PIPELINE.md`），**不引用 `live-sync-1204` 与不存在的 `deploy-preflight.mjs`**；
  2. 前端隔离构建与指纹：保留旧节 L49-54 的隔离 `NEXT_DIST_DIR`、tsconfig 清理、产物替换、打包排除、chunks 指纹与 `main.mjs` `--external`/`--banner`/`node --check`（与 main CI 构建一致，无冲突）；
  3. 原子切换 + 零垃圾 + 防 coredump：保留 L56-61（与 `scripts/ops/deploy-atomic.sh:19` `NGINX_CACHE` 口径一致），措辞统一 www 主域；
  4. 清缓存 + 4 项验收：保留 L63-69，并补指向 `deploy-accept-verdict.mjs`（`VERIFIED_VERSION` / `VERSION_BAD` / `INCONCLUSIVE` 三档判据）。
- 优点：0 新脚本、0 部署链冲突、0 门禁改动；C1/C2/C3 全部消解。
- 缺点：与旧树 AGENTS.md 字面不一致（旧树仍要求 `deploy-preflight.mjs`），需在 PR 正文注明「旧树 live-sync-1204 链与 main CD 链并存期间各按本树 AGENTS.md 执行」。

### 方案 B（按字面切片 · 原样合入两文件，需先裁定 C1/C2）

**目标**：把旧树两文件按最小切片原样带入 main，供总管/架构双签决定是否接受 C1/C2 冲突。

**逐项 diff 预览（unified diff 样式，仅展示切片边界，不实施）**：

1) `scripts/deploy-preflight.mjs`（新增 170 行，blob `be8e8926...`）：
```diff
--- /dev/null
+++ b/scripts/deploy-preflight.mjs
@@ -0,0 +1,170 @@
+#!/usr/bin/env node
+/** 58q8.com 生产上传/部署前置门禁预检脚本（AGENTS.md §生产上传与部署规范） ... */
...
+const REMOTE_HOST = process.env.NAVHUB_DEPLOY_HOST || 'root@8.140.52.52';   // L20（C2）
+const REMOTE_BRANCH = 'live-sync-1204';                                     // L21（C1）
+const skipRemote = process.argv.includes('--skip-remote');                   // L22（W941 G1）
+  // L45-71: fetch github live-sync-1204 + behindCount>0 阻断
+  // L73-97: check-web-overlay.mjs 漂移检查（W941 G3）
+  // L99-114: git status --short 提醒
+  // L116-163: ssh 检查磁盘/ulimit -c/垃圾残留（--skip-remote 跳过，仅 warn）
+  // L165-170: blocked 时 exit 1；否则打印「🚀 全部预检通过」
```
2) `AGENTS.md`（main 22 行末尾追加 31 行，来自旧树 L39-69；**main L1-22 逐字节不动**）：
```diff
--- a/AGENTS.md
+++ b/AGENTS.md
@@ -20,3 +20,34 @@
 - 访问远端仓库要强制 TLSv1.2（`git -c http.version=TLSv1.2 fetch/push`），否则卡在 TLS handshake；根因是握手协议协商，不是凭据。
+
+## 生产上传与部署规范（58q8.com，防覆盖与防垃圾铁律）
+
+任何会话、开发者或自动化脚本向生产服务器（`8.140.52.52` / `/www/wwwroot/www.58q8.com`）构建、上传或重启服务前，**必须逐条执行本节规定，违者视为部署事故**：
+
+1. **上传前必须先对齐远端最新代码与镜像（严禁旧代码覆盖新功能）**
+   - 动手打包前必须先运行 `node scripts/deploy-preflight.mjs`（内部强制 `git -c http.sslVersion=tlsv1.2 fetch github live-sync-1204`，核查 `HEAD..github/live-sync-1204` 提交差必须为 `0`）...
+   ...（旧树 L45-L69 全文，31 行）
```
- 冲突解决前置（双签必选其一）：① 接受 C1/C2 并明确以 `live-sync-1204` 为生产部署主线（与 main `deploy.yml` 冲突，需同步改 `deploy.yml`）；② 或仅按 A 案合入 AGENTS.md 节，不合 preflight 脚本。

## 4. 最小切片步骤与验证命令（供获批后执行，本单不执行）

```powershell
# 在基于 github/main 898b606c4 的独立 worktree（如 docs/dsh-preflight-g0-plan-1225）执行
# 方案 A：只追加 AGENTS.md 节（用 Node fs 字节安全追加，禁 PowerShell 文本往返）
# 方案 B：另加 git checkout cf4852df8 -- scripts/deploy-preflight.mjs（只取这一个文件；AGENTS.md 仍只追加不整文件覆盖）

# 验证 1：main 既有条款零回退
git diff --stat github/main -- AGENTS.md          # 预期仅新增 30-31 行，0 deletions
git diff --stat github/main -- scripts/deploy-preflight.mjs   # 方案 A 应为空；方案 B 为 170 行新增

# 验证 2：preflight 只读实跑（方案 B；--skip-remote 不触达生产服务器）
node scripts/deploy-preflight.mjs --skip-remote
# 注意：在 main 树上因 live-sync-1204 与 main 分叉，预期报 behind/ahead 阻断——正是 C1 的实证

# 验证 3：main 现行门禁不受影响
node scripts/check-generated-not-in-pr.mjs --staged
node scripts/check-generated-consistency.mjs --source-only    # 当前 main 基线 manifest 漂移已知红（W922），非本切片引入
corepack pnpm install --frozen-lockfile --prefer-offline
git commit -m "docs(ops): ..."（方案 A 正常跑 pre-commit；若唯一红灯为 main 基线 manifest 漂移，按 CODE-REVIEW.md:212-228 + W899 三行 footer）
git push -u github docs/dsh-preflight-g0-plan-1225
```

## 5. 回滚

| 方案 | 回滚命令 | 影响 |
|---|---|---|
| A | `git revert <追加 AGENTS.md 节的 commit>` | 仅移除新增章节，main 其余 22 行不变 |
| B | `git revert <切片 commit>`（同时移除 AGENTS.md 追加节与 `scripts/deploy-preflight.mjs`） | 恢复 main 无 preflight 状态；不动 `deploy.yml` / `deploy-atomic.sh` |
| 已合 main 后发现问题 | 在 main 上 `git revert <merge/commit>`，**禁止 force push / reset** | 回到 `898b606c4` 的部署链口径 |

## 6. 证据清单

| 命令 | exit | 关键输出 |
|---|---|---|
| `git -C 源码镜像 rev-parse cf4852df8:scripts/deploy-preflight.mjs` / `...:AGENTS.md` | 0 | `be8e89266d...` / `2c327b278f...` |
| `Get-Item ...\scripts\deploy-preflight.mjs` / AGENTS.md | 0 | 7166B / 170 行；12815B / 69 行 |
| `git -C <wt> cat-file -e github/main:scripts/deploy-preflight.mjs` | 128 | MISSING |
| `git -C <wt> cat-file -s github/main:AGENTS.md` | 0 | 3854B / 22 行（blob `94bcd9d6a5...`） |
| `git -C <wt> diff --stat cf4852df8 github/main -- scripts/deploy-preflight.mjs AGENTS.md` | 0 | 2 files changed, 3 insertions(+), 215 deletions(-) |
| `git -C <wt> diff cf4852df8 github/main -- AGENTS.md` | 0 | 工作方式/本地环境 12 条精简 + §生产上传与部署规范整节删除 |
| `git -C <wt> show github/main:.github/workflows/deploy.yml \| Select-Object -First 20` | 0 | L4-5「删除 push live-sync-1204 自动部署」；L8-9 低权 `navhub-deploy` |
| `git -C <wt> show github/main:docs/CI-CD-PIPELINE.md` `[89..114]` | 0 | 「安全启用」：workflow_dispatch + environment: production + BASELINE_CONFIRMED/DEPLOY_BASE_SHA |
| `git -C <wt> grep -n 'live-sync-1204\|8\.140\.52\.52\|proxy_cache/navhub' github/main -- .github/workflows scripts docs/CI-CD-PIPELINE.md` | 0 | `deploy.yml:4-5`、`CI-CD-PIPELINE.md:99`、`scripts/ops/deploy-atomic.sh:19` |

**红线确认**：只读方案；未改 `scripts/deploy-preflight.mjs`、`AGENTS.md`、`.github/workflows/*.yml`、生产服务器与环境变量；未触发部署/改 main；未打印密钥/Token/.env 内容；未调用 compress/acp_status。

## 7. 需双签裁定项

1. **选 A 还是 B**（推荐 A：main AGENTS.md 节与 main CD 链对齐、不合旧 preflight；B 需先解决 C1/C2）。
2. 若选 B：`REMOTE_BRANCH` 是否从 `live-sync-1204` 改为 `main` 或参数化、`REMOTE_HOST` 是否改低权 `navhub-deploy`，以及是否同步修订 `deploy.yml`（超出最小切片，应另单）。
