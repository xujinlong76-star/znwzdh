# AGENTS.md

## 工作方式

- 严格读取 `docs/specs/` 下的立项规格文件开工，遵守目录与文件写权限边界；不动他人在途 hunk 或他人在途文件，确需跨边界变更必须先 @架构师 确认。
- 共享工作树里有并行会话在推进同一批文件：每次开工和每轮继续前都先重读相关文件当前内容，核清这条活是否已被他人做完、契约是否已被改动，采用已落地的实现而不是重复写一遍覆盖，差异写进回执；重复实现会盖掉他人刚落的修复，也会让同一改动两处打架。
- 同步远端 main 到本地分支时，主树有在途改动别在主树直接 merge：用隔离 worktree 做合并，合并后专门核迁移/路由等登记项没被 worktree 版覆盖丢失；提交在途改动时按钩子把依赖闭包一起提，不留引用未入库文件的半成品提交。原因：合并曾弄丢 schema-migrations 注册，pre-push 多次抓到半成品提交。
- 开发闭环：存储/契约确认 → 前后端并行编码 → 测试工程师浏览器实测出证据。
- 回报要贴命令原文、exit code 与原始统计/输出，数字只能来自本次实跑；长输出或门禁排错先把完整输出落文件再读，流式只读一次会吃掉失败门名；覆盖面、文件数或条目数对不上必须核清，不用“收集去重”等说法带过；跑不通或前提不成立就如实说明，不粉饰、不改断言凑绿。
- 外部扫描/报告与自己前几轮的生产实测都是时点快照：结论可能已被并行会话修复、行号会漂移，动手前逐条实读当前代码或重测一遍再下结论，别按报告或旧数字直接改、直接汇报。判断「慢」前同页连打 3 次：首访 8–12s 多为冷启+缓存未预热，热态通常 <300ms，拿首访数字报故障会误判。
- 所有问题自主决定执行，不必逐项请示；但工单字面与共享入口或既有契约冲突时先说明矛盾并求裁定，不照字面硬改；提交/推送只在工单明确授权时做，工单写「不提交不推送」时不碰 commit/push（共享仓库有其他团队在同步，越权推送会互相覆盖）。
- 凡是需要用户拍板的决定（方向选择、方案取舍、口径裁定），一律生成选项卡/按钮让用户点选，不要只用长段文字提问；用户明确要求「以后所有需要我来决定的都给我生成按钮选择」。
- 用户要求全员的工作走自动审批、不逐项等人：派单要发到免审批的群。群权限为 `review` 时，`run_code` 这类非 bash/pwsh 工具会被审批层直接拦成 manual（审批模型一次都不会被调用），成员看起来像卡死在等审批；群权限只有用户能改，`update_group` 没有该参数，遇卡先把工单改发到 `danger-full-access` 的群，别反复换成员模型去试。原因：曾误判为成员模型不稳，把 12 个成员的模型全换一遍，卡点照旧。
- 提交/推送完成后把 sha 台账同步发进「全员发布群」，不能只报在单聊——成员看不到状态图会把已完成的事当待办（已因此让四人重复排活）。
- 只提交自己验证过的文件，绝不 `git add -A` —— 收敛期工作树混着他人的在途改动和调试垃圾，全量提交会把半成品推上去、甚至回退 HEAD 已有修复。
- 改公共 loader（`apps/web-overlay/src/lib/data-loader.ts`）字段集必须同批更新守卫测试，裁剪字段还须在 `types/navigation.ts` 注释写明缺省语义与消费写法；守卫未更新视为未交付。原因：64e682eb 裁剪未配测试直接引出三条 CI 真红（W253 ③，双签）。
- 源码与测试是双份镜像（`apps/web-overlay/` 与 `apps/web/`，测试运行时读的是镜像）：改动两边同批同步、逐字节一致，验证与变异两边都要命中；只改一边会假绿，变异也抓不到。
- 守卫断言要两棵树皆过：提交树（`git worktree` 物化 HEAD）与主工作区（混着他人未提交的重构，源码形态可能不同），逐条各验一次再交；只验工作树形态，推上去 CI 依旧红；解冲突后还要核 import/export 在位，安全闸要覆盖 import、调用点、禁用旧写法三层，别让 `-X theirs` 留下调用点却丢掉 import。
- 写/改守卫与 source-assertion 测试要占语义结构、不钉字面量：断的应是结构关系（父级相对定位、层级、符号/锚点在位），而不是具体类名或串字面量；用 `slice`/`indexOf` 取段前先断言锚点存在（防 -1 得出静默空串），机制化改写只动测试不动业务源码、语义不减弱、变异双向各验一次；原因：业务重构反复打穿钉死的类串/锚点，同族已多次。
- HTML 净化唯一入口：`apps/web-overlay/src/lib/sanitize.ts`（R12/R21，isomorphic-dompurify + CSP meta）。任何地方要把不可信 HTML 变成可渲染/可导出的 HTML，只调这里，不许各自写正则清洗、不许直接 innerHTML / Blob 导出原始 HTML；服务端快照清洗（`apps/api/src/routes/archive.ts` 的 sanitizeSnapshotHtml）是第一层，导出前净化是第二层。
- 生成物（`docs/docs-index.json`、`docs/metrics.json` 等）只能用对应生成器重出，不许手改；手改会与生成器口径对不上，`--check` 门禁必红。原因：手改 docs-index 会漏登记新文档、手改 metrics 会改成磁盘 walk 口径而非 git 跟踪口径，均已因此返工。
- 生产站点已上线：58q8.com，生产实测与部署/优化验收以此域名为准。

## 本地环境

- 读写 UTF-8 源码/文档时不要用 PowerShell 默认文本往返；用 Node fs 或字节安全的编辑方式，或用 `Get-Content -Encoding utf8`，避免 GBK 解码造成乱码、吞行或结构损坏。
- 改代码或跑实验不要用 PowerShell 的 `.Replace()`、`node -e`（引号会被吞、改动可能静默不生效），用 Node fs 字节安全地改；构建、变异等临时实验只在仓库外临时目录或 `git worktree` 副本里做，绝不碰主工作区的已跟踪文件，也不要在共享树用 `git stash` 造干净树（stash 不收未跟踪文件，会让依赖错配并破坏并行会话）；误改了按实验前哈希/备份还原到实验前状态，别直接 `git checkout HEAD -- <file>` 覆盖他人改动。
- 字符串里的 `$'` 序列经编辑传递会被吞（连续多次静默截断成空），含此序列的改动改用变量拼接或换写法，落盘后按字节核验。
- `git worktree` 副本没有 `node_modules`，pre-push 门禁会因依赖解析不到而拒推；装好依赖重推，绝不跳钩子绕过。原因：W224 起同一坑反复出现，跳钩子等于交付未过门禁的代码。
- 临时起的服务/实验进程只终止自己 spawn 的 PID，禁按端口或进程名匹配去杀（有过自匹配误杀宿主的教训）；被 Windows 文件锁顶住的临时目录不强制清理，`git worktree prune` 摘掉注册即可。
- Web 本地开发若 `next dev` 编译卡死：先清 Turbopack 缓存（Windows 下旧 `.sst` 缓存损坏会永久卡在 Compiling），或用独立 `NEXT_DIST_DIR` 与备用端口启动；权限不足进程不强杀，避免误伤共享树。
- 访问远端仓库要强制 TLSv1.2（`git -c http.version=TLSv1.2 fetch/push`），否则卡在 TLS handshake；根因是握手协议协商，不是凭据。

## 生产上传与部署规范（58q8.com，防覆盖与防垃圾铁律）

任何会话、开发者或自动化脚本向生产服务器（`8.140.52.52` / `/www/wwwroot/www.58q8.com`）构建、上传或重启服务前，**必须逐条执行本节规定，违者视为部署事故**：

1. **上传前必须先对齐远端最新代码与镜像（严禁旧代码覆盖新功能）**
   - 动手打包前必须先运行 `node scripts/deploy-preflight.mjs`（内部强制 `git -c http.sslVersion=tlsv1.2 fetch github live-sync-1204`，核查 `HEAD..github/live-sync-1204` 提交差必须为 `0`）；**若远端有未合并提交，严禁构建上传**，必须先按 `AGENTS.md` 合入最新代码后再构建。
   - **禁止使用历史归档目录、旧分支快照或未同步的副本构建上传**；确认 `apps/web-overlay/` 与 `apps/web/` 0 漂移后再编译。
   - 每次部署上线前或验收通过后，**必须立即 `git commit && git push` 到 `github/live-sync-1204`**，确保后续会话一 `fetch` 即拿到与线上一致的源码。

2. **前端隔离构建 + 双端产物指纹校验（防缺模块、防旧路径污染）**
   - 前端禁止直接写死或污染主工作区 `.next`：构建时使用独立临时 `NEXT_DIST_DIR`（如 `.next-deploy-<MMDD>`），构建成功（`BUILD_EXIT:0`、TS 0 错误）后：
     - 立即清除 `apps/web/tsconfig.json` 中被 Next 自动插入的临时 `NEXT_DIST_DIR` 行；
     - 将产物文本（跳过 `cache` / `types` / `dev`）中的临时 `NEXT_DIST_DIR` 全部替换为 `.next`；
     - 打包排除 `--exclude=cache --exclude=types --exclude=dev --exclude=lock`；
     - **上传前指纹自检**：校验 `static/chunks/` 确实包含本次修改及全站关键已有能力标志（如 `_nhp=` 测速探针、`marketplace-manager-trigger`、`site-hero-decision-card`、`similar-algo-lab-toggle` 等），防半成品或老分支错包。
   - 后端 `apps/api` 打包 `main.mjs` 时，`--external` 仅保留服务器 `api/node_modules` 实存原生模块（`better-sqlite3`、`sqlite-vec`、`onnxruntime-node`、`@huggingface/transformers`），其余（`nodemailer`、`pg`、`@libsql/client`、`@navhub/core` 等）必须内联，且带 `--banner:js="import { createRequire as __navhubCreateRequire } from 'node:module'; const require = __navhubCreateRequire(import.meta.url);"`，上传前必过 `node --check`。

3. **原子切换 + 零垃圾残留 + 容器防 coredump 铁律**
   - 上传前端 `.next` 必须采用「上传 `.tar.gz` 到 `/tmp/` → 解压至 `.next-stage` → 原子 `mv` 替换 `.next` → 验证通过后**当场删除** `.next-bak*` 与 `/tmp/*.tar.gz`」。
   - 同样，上传本地临时产物（`.tar.gz` / `dist/main-*.mjs`）与 `NEXT_DIST_DIR` 必须在部署后立即删除。
   - **严禁**在服务器保留：多份 `.next.bak-*` / `.next.prev-*` / `web.failed-*`、`next-*.tgz`、超过 1 份历史 `main.mjs.bak-*`、`navhub.db.bak-*`、一次性迁移 `.mjs` / 导出凭据 `.json`、`prod.env.bak-*`、`docker-compose.yml.bak-*`、`/tmp/fetch-cache-bak-*` 等调试垃圾。
   - 禁止删除 `/www/wwwroot/www.58q8.com/docker-compose.yml` 中 `api` 与 `web` 服务的 `ulimits: core: 0` 配置，防止异常崩溃写出数百 MB~GB 级 `core.*` 撑爆 40G 磁盘。
   - 禁止未在数据库在线备份（`better-sqlite3` `.backup()`）前直接执行破坏性改库；`data/backups/` 仅保留最新 1–2 份每日全量自动备份。

4. **清缓存 + 上传后 4 项强制验收（缺一不可）**
   - 容器更新统一用 `cd /www/wwwroot/www.58q8.com && docker compose up -d --force-recreate --no-deps web`（或 `api`），随后立刻清理 Nginx 代理缓存 `rm -rf /www/server/nginx/proxy_cache/navhub/*`。
   - 验收必须全部确认：
     1. 核心路由与接口（`/`、`/marketplace`、`/site/nav-13c7322f7903`、`/api/health`、`/api/similar?q=cp.baidu.com`）全部返回 `HTTP 200`；
     2. 首页/市场/详情页 HTML 引用的所有 `/_next/static/chunks/*.css` 全部返回 `HTTP 200`；
     3. 真浏览器验证本次上线特性与既有关键功能均在线生效且 **0 控制台/水合报错**；
     4. 复核 `df -h /`（盘容安全）及 `/www/wwwroot/www.58q8.com/` 无遗留临时包/垃圾文件。
