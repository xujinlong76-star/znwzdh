# 部署前 preflight 规范对齐审计（#W941 / W938，2026-12-25）

- 分支/worktree：`chore/dsh-deploy-preflight-audit-1225`，`C:\Users\88\Desktop\web\wt-dsh-deploy-preflight-audit-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`
- 性质：**只读审计**，未改 `scripts/deploy-preflight.mjs`、`.github/workflows/*.yml`、生产服务器与任何环境变量，未触发部署，未打印密钥/Token/.env 内容。

## 0. 关键前置事实（审计对象定位）

| 项 | 实测 | 命令 / exit |
|---|---|---|
| `github/main` 上 `scripts/deploy-preflight.mjs` | **不存在**（`git ls-tree github/main -- scripts/ \| grep preflight` 空） | exit 0（无匹配） |
| `github/main` 上 `AGENTS.md` 生产上传与部署规范节 | **不存在**（grep 无命中） | exit 0（无匹配） |
| 旧树 `cf4852df8` 上两者均存在 | `scripts/deploy-preflight.mjs` 7166B / 170 行；`AGENTS.md:39-69` | `Get-Item` / `read` |
| 引入提交 | `3429af9bf docs(ops): 新增生产上传与部署防覆盖/防垃圾铁律(AGENTS.md)及一键预检门禁脚本` | `git log --all --oneline -- scripts/deploy-preflight.mjs` exit 0 |

**结论**：规范与 preflight 脚本均只存在于旧树（`cf4852df8`），**尚未合入 main `898b606c4`**。本报告以旧树实物为审计对象（两文件同源同日引入：§1.1 明确互指），此「未进 main」本身列为最高优先 GAP（G0）。main 上现有部署链脚本为 `deploy-plan.mjs` / `deploy-pack.mjs` / `deploy-accept-verdict.mjs`（只出计划、打包与验收判据，不替代 preflight 的远端对齐与预检）。

## 1. 逐条对齐清单（AGENTS.md:39-69 → preflight 现状）

统计：**PASS 3 / PARTIAL 3 / GAP 14**（共 20 项；另加 G0 前置缺口）。

### §1 上传前必须先对齐远端最新代码与镜像（AGENTS.md L43-46）

| # | 规范项（行号） | preflight 现状（行号） | 结论 | 建议 |
|---|---|---|---|---|
| 1.1 | L44 动手打包前运行 preflight；内部 `git -c http.sslVersion=tlsv1.2 fetch github live-sync-1204`，核查 `HEAD..github/live-sync-1204` 差必须为 0，否则严禁构建上传 | L47 强制 fetch（`-c http.sslVersion=tlsv1.2`）；L48-50 `behindCount`；L57-67 `behindCount>0` 即 `blocked=true` 并 exit 1 | **PASS** | 实测 `--skip-remote` 下仍正确阻断（897 behind，exit 1）。注意 `--skip-remote` 只跳服务器 SSH 检查，不跳 Git 对齐（L22/L117） |
| 1.2 | L45 禁止历史归档目录/旧分支快照/未同步副本；确认 `apps/web-overlay/` 与 `apps/web/` 0 漂移后编译 | L73-97 调 `check-web-overlay.mjs`；L83 正则 `/漂移\s*[1-9]\|缺失\s*[1-9]/i` 判阻断 | **PARTIAL** | ① L76 `existsSync` 缺失时静默跳过；② L89-95 把反向候选告警 exit 1 当正常，仅 warn；③ **完全不检测构建源是否来自历史归档/旧分支快照/未同步副本**——建议加 `git rev-parse --show-toplevel` 与 `PWD` 比对 + 禁止 `.next-deploy-*` 历史目录复用 |
| 1.3 | L41 生产服务器 `8.140.52.52` / `/www/wwwroot/www.58q8.com` | L20 `REMOTE_HOST` 默认 `root@8.140.52.52`（env 可覆盖）；L125 硬编码部署路径 | **PASS** | 保持；建议对 `NAVHUB_DEPLOY_HOST` 做白名单校验，避免误指它机 |
| 1.4 | L46 每次部署上线前或验收通过后立即 `git commit && git push` 到 `github/live-sync-1204` | 无对应检查；L99-114 仅 warn 工作区 dirty（不校验是否已 push） | **GAP** | 增加「本地 HEAD 与 `github/live-sync-1204` 逐字节一致且无未推提交」（`aheadCount == 0` 时提示，或验收后单独核查） |

### §2 前端隔离构建 + 双端产物指纹校验（AGENTS.md L48-54）

| # | 规范项（行号） | preflight 现状 | 结论 | 建议 |
|---|---|---|---|---|
| 2.1 | L49 前端使用独立临时 `NEXT_DIST_DIR`（如 `.next-deploy-<MMDD>`），禁止污染主工作区 `.next` | 无任何检查 | **GAP** | 前置检查不应有残留 `.next-deploy-*` 指向主树；建议与 §3.2 联动 |
| 2.2 | L50 构建成功后立即清除 `apps/web/tsconfig.json` 临时 `NEXT_DIST_DIR` 行 | 无检查 | **GAP** | 增加 `tsconfig.json` 不含 `NEXT_DIST_DIR` 的校验（注意生成物不能手改，应通过构建脚本清理） |
| 2.3 | L51 产物文本（跳过 cache/types/dev）中临时 `NEXT_DIST_DIR` 全部替换为 `.next` | 无检查 | **GAP** | 打包前校验产物文本无临时目录字面量 |
| 2.4 | L52 打包排除 `--exclude=cache --exclude=types --exclude=dev --exclude=lock` | 无检查 | **GAP** | 在打包入口或 preflight 读打包参数断言 |
| 2.5 | L53 上传前指纹自检：`_nhp=`、`marketplace-manager-trigger`、`site-hero-decision-card`、`similar-algo-lab-toggle` 等 | 无检查 | **GAP** | 增加 `static/chunks/` 文本指纹断言（硬性阻断缺标志的半成品包） |
| 2.6 | L54 后端 `main.mjs` `--external` 仅 4 个原生模块、其余内联、带 `--banner:js` 且过 `node --check` | 无检查 | **GAP** | 增加 `node --check` 与 `--external`/`--banner:js` 参数断言 |

### §3 原子切换 + 零垃圾残留 + 容器防 coredump（AGENTS.md L56-61）

| # | 规范项（行号） | preflight 现状（行号） | 结论 | 建议 |
|---|---|---|---|---|
| 3.1 | L57 前端 `.next` 原子切换（`/tmp/*.tar.gz` → `.next-stage` → `mv` → 当场删 `.next-bak*` 与 `/tmp/*.tar.gz`） | 无流程检查；L125 仅列 `.next.prev-*` / `.next-bak-*` 残留 | **GAP** | 部署执行侧固化原子切换命令并在验收后校验 `.next-bak*` 与 `/tmp/*.tar.gz` 清零 |
| 3.2 | L58 本地临时产物（`.tar.gz`/`dist/main-*.mjs`）与 `NEXT_DIST_DIR` 部署后立即删除 | 无检查 | **GAP** | 部署后清理步骤 + 回读检查 |
| 3.3 | L59 严禁服务器保留多份 `.next.bak-*`/`.next.prev-*`/`web.failed-*`、`next-*.tgz`、>1 份 `main.mjs.bak-*`/`navhub.db.bak-*`、一次性迁移 `.mjs`/导出凭据 `.json`、`prod.env.bak-*`、`docker-compose.yml.bak-*`、`/tmp/fetch-cache-bak-*` | L125 仅 8 类 glob（`.bak-*`、`web.failed-*`、`api/core.*`、`api/*.bak-*`、`data/*.bak-*`、`data/*.tgz`、`.next.prev-*`、`.next-bak-*`）；L155-156 只 **warn 不阻断** | **GAP** | 补齐缺失的 `next-*.tgz`、`main.mjs.bak-*`、`prod.env.bak-*`、`docker-compose.yml.bak-*`、`/tmp/fetch-cache-bak-*`、一次性迁移 `.mjs`/凭据 `.json`，并把「多份/违禁残留」升级为阻断 |
| 3.4 | L60 禁止删除 `docker-compose.yml` 中 `api` 与 `web` 的 `ulimits: core: 0` | L123 查 `docker exec navhub-api sh -c "ulimit -c"`；L150-151 仅 **warn**，且未查 `web` 服务与 compose 文件本身 | **PARTIAL** | 增加 `grep -A2 'ulimits:' docker-compose.yml` 核对 api/web 两处 `core: 0`，并升级为阻断 |
| 3.5 | L61 破坏性改库前必须 `better-sqlite3 .backup()` 在线备份；`data/backups/` 仅保留最新 1–2 份 | 无任何检查 | **GAP** | 加备份存在性与份数上限只读检查 |

### §4 清缓存 + 上传后 4 项强制验收（AGENTS.md L63-69）

| # | 规范项（行号） | preflight 现状（行号） | 结论 | 建议 |
|---|---|---|---|---|
| 4.1 | L64 `docker compose up -d --force-recreate --no-deps web`（或 api）+ 清 Nginx `proxy_cache/navhub/*` | 无检查（preflight 是部署前脚本，此项属部署后） | **GAP** | 明确 preflight 职责边界：只做部署前门禁，部署后 4 项由 `deploy-accept-verdict.mjs` / 验收脚本承担并在文档中互相引用 |
| 4.2 | L66 核心路由与接口 5 项 200（`/`、`/marketplace`、`/site/nav-13c7322f7903`、`/api/health`、`/api/similar?q=cp.baidu.com`） | 无检查 | **GAP** | 同上，归部署后验收脚本 |
| 4.3 | L67 首页/市场/详情页所有 `/_next/static/chunks/*.css` 200 | 无检查 | **GAP** | 同上 |
| 4.4 | L68 真浏览器验证上线特性 + 0 控制台/水合报错 | 无检查 | **GAP** | 同上 |
| 4.5 | L69 复核 `df -h /` 盘容安全 + 部署目录无遗留临时包/垃圾 | L120-122 `df` 采样；L143-149 `pct>=88` 即阻断；L125 + L155-156 查垃圾仅 warn | **PARTIAL** | 盘容阻断 PASS；垃圾检查需补 glob 并升级为阻断（同 3.3） |

## 2. 额外结构性 GAP

| # | 问题 | 证据行号 | 建议 |
|---|---|---|---|
| G0 | **规范节与 preflight 脚本均未合入 main `898b606c4`**，只存在于旧树 `3429af9bf` | `git ls-tree github/main -- scripts/ \| grep preflight` 空；main `AGENTS.md` grep 空 | 总管裁定后单独 PR 合入 main，或明确以 main 的 `deploy-plan/pack/accept` 链替代并同步修订 AGENTS.md，消除「文档要求运行一个 main 上不存在的脚本」 |
| G1 | `--skip-remote`（L22/L117）跳过全部服务器侧检查后，L170 仍打印「🚀 全部预检通过，可以执行隔离构建与原子上传！」 | L22、L117、L170 | skip 模式下输出必须显式标注「仅本地预检通过，服务器侧四项未验」，禁止给出完整放行文案 |
| G2 | SSH 失败只 warn 不阻断（L160-162），超时 15s / ConnectTimeout=8 | L128-135、L160-162 | 正式部署门禁应 fail-closed（除非显式 `--skip-remote` 且留痕） |
| G3 | L89-95 对 `check-web-overlay` exit 1 的宽容依赖正则猜测，不是官方 `--check` 语义 | L83、L89-95 | 改用 `node scripts/check-web-overlay.mjs --check` 的官方退出码，避免漏判 |

## 3. 实测只读命令与输出

```
# 1) 文件与规范定位
$p='C:\Users\88\Desktop\web\源码镜像\scripts\deploy-preflight.mjs'
Get-Item $p → BYTES=7166  LINES=170
git -C <wt> ls-tree --name-only github/main -- scripts/ | Select-String 'preflight|deploy'
→ deploy-plan.mjs / deploy-pack.mjs / deploy-accept-verdict.mjs 等；无 deploy-preflight.mjs
git -C <wt> show github/main:AGENTS.md | Select-String '生产上传与部署规范|deploy-preflight' → 空
git -C <wt> log --all --oneline -- scripts/deploy-preflight.mjs
→ 3429af9bf docs(ops): 新增生产上传与部署防覆盖/防垃圾铁律(AGENTS.md)及一键预检门禁脚本

# 2) 只读实跑（旧树 --skip-remote，不连生产服务器）
Push-Location 'C:\Users\88\Desktop\web\源码镜像'
node scripts/deploy-preflight.mjs --skip-remote
→ PREFLIGHT_EXIT=1
  [deploy-preflight] ❌ 本地 HEAD(cf4852df8) 落后于 github/live-sync-1204(52b5e0697) 共 897 个提交！严禁直接打包上传…
  [deploy-preflight] ✅ OK：9729 个覆盖层文件与 apps/web 一致（反向候选 459 个，仅告警）
  [deploy-preflight] ⚠️ 工作区当前有 342 条未提交/未跟踪变更…
  [deploy-preflight] ⛔ 预检未通过，已阻断上传！
```
**实测证实**：§1.1 的 Git 对齐阻断有效（897 behind 正确 exit 1）；覆盖层检查在旧树工作区通过；远程服务器侧检查因 `--skip-remote` 未执行（符合只读边界，未触达生产服务器）。

## 4. 结论与优先级建议

1. **P0（G0）**：先裁定 main 上是否合入 `deploy-preflight.mjs` + AGENTS.md§生产上传节；当前 main 的 AGENTS.md 不要求 preflight，而旧树要求却对齐的是 `live-sync-1204` 旧部署链，两套口径并存。
2. **P1（补齐 §2 全部 6 项 + §1.4 + G1/G2/G3）**：preflight 定位为「部署前只读门禁」，把前端隔离构建参数、产物指纹、后端 `main.mjs` 参数、skip 模式文案、SSH fail-closed 纳入硬阻断。
3. **P2（§3/§4 职责切分）**：preflight 只保留部署前可判项（磁盘、compose `ulimits.core`、垃圾 glob 扩全并升级阻断、备份份数）；§4 的 4 项强制验收归部署后脚本并显式引用，避免把「部署前脚本」强塞部署后检查导致永远 GAP。

**红线确认**：只读审计；未改 `scripts/deploy-preflight.mjs`、`.github/workflows/*.yml`、生产服务器与环境变量；未触发部署、未打印密钥/Token/.env 内容；仅新增本报告文件；未调用 compress/acp_status。
