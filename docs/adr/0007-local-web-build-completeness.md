# ADR-0007 · 本地前端构建的完整性判据与 origin 双路径

- **状态**：proposed（2026-11-28，架构裁定；本 ADR 只记录口径，不改业务源码）
- **问题**：本地 `next build` 在中枢不可达时会中途失败，却留下 `BUILD_ID` 等半成品文件；团队多次把半成品当作完整产物读取 bundle/HTML 数字，并把「本地与 CI 不等价」误归因为 Next 16 缺陷。需要冻结「什么算一次完整构建」与「两套构建为什么可以有不同的 origin 配置」。

## 事实核查（只读取证，2026-11-28）

### 1. 失败路径由 origin 决定，而不是 Next 本身

- `apps/web-overlay/src/app/sitemap.ts:157-158`：`const origin = await siteOrigin(); if (!origin) return []`——无 origin 时直接返回空，六路取数根本不发生。
- `apps/web-overlay/src/app/sitemap.ts:163-170`：有 origin 才并行取 plugins / sites / tags / categories / collections / scenes 六路。
- `apps/web-overlay/src/app/sitemap.ts:174-176`：`sites === null && tags === null && categories === null && collections === null` 时 `throw new Error('sitemap: 中枢四路内容数据全部取数失败，保留上次生成的版本')`。这是**有意的防降级设计**：宁可中断，也不把「只有静态页」的清单缓存成全站地图冒充。
- `apps/web-overlay/src/lib/seo/origin.ts:64-79`：`siteOrigin()` 先读 `process.env.NAVHUB_SITE_URL`，存在且合法直接返回；只有缺失才触碰 `headers()`（:11-13 注释：无条件 `headers()` 会把 sitemap / robots 钉死为动态渲染，令 `revalidate` 失效）。:70-74 配了但格式非法时，生产抛错、开发打日志后回退请求头。
- 本地 `.env:14` 配了 `NAVHUB_SITE_URL`，中枢 8787 未启动 → 走 :174 抛错；CI 的 test-web 构建无该变量 → 走 :158 返回空，不取数、不抛错。

### 2. CI 存在两套语义相反的 build，不能笼统说「CI 没有 NAVHUB_SITE_URL」

| 作业 | 构建步骤 | origin | 中枢 | 用途 |
|---|---|---|---|---|
| `test-web` | `.github/workflows/ci.yml:276` `pnpm --filter navsphere build` | 无（:296 注释明写「CI 构建同样没有 NAVHUB_SITE_URL」） | 未起 | bundle 预算（:280）、HTML 预算（:290）、ISR 路由门禁（:292-304） |
| `check-isr-live` | `ci.yml:413` 同名 build | **有**：:416 `NAVHUB_SITE_URL: http://localhost:3000` | :404-410 先起 | 产物跑起来的行为，:421-426 删掉构建期 sitemap 快照逼首次请求走运行时 |

:411-412 注释明确两者互补：一个证明「构建期不需要 origin 也能预渲染」，一个贴近真实部署。写文档时必须写「预算门禁所在的 test-web 构建无 origin」，否则与 :416 自相矛盾。

### 3. 「不完整产物」与 bundle 数字相同，机制上可解释，但不构成历史可信证明

- 失败构建的 `.next/trace` 只记录到约 6 秒的 generate-buildid / load-custom-routes / is-page-static；`BUILD_ID` 存在但 prerender 阶段产物缺失。一次完整构建后的实测：`BUILD_ID`、`server/preview-props.json`、`export-marker.json`、`required-server-files.json`、`routes-manifest.json` 齐全，BUILD EXIT=0。
- `scripts/check-bundle-budget.mjs:19-29` 的字节口径是 `build-manifest.json` 的 `rootMainFiles` + `server/app/<route>/page_client-reference-manifest.js` − `react-loadable-manifest.json`，**不读** preview-props.json / export-marker.json。这些 manifest 在 prerender 失败前已经落盘，所以残缺与完整产物算出的预算数字相同是可预期的。
- **证据边界**：这解释的是「为什么两次数字一样」，不能反推「过去所有数字都可信」。任何历史结论仍需按新判据重取。

## 候选方案

- **A（采用）四件齐全 + 时序新鲜**：以 `BUILD_ID` + `server/preview-props.json` + `export-marker.json` + `required-server-files.json` 为完整构建判据，并要求四者 mtime 不早于最新 `apps/web-overlay/src/**` 源文件；本地再补中枢可达性预检，失败即明确报错退出。
- **B（否决）只看 `BUILD_ID`**：现成的半成品恰好有 `BUILD_ID`，等于把误判固化；已被 2026-11-28 的实测否证。
- **C（暂不）让本地构建与 test-web 完全等价**：即删掉本地 `.env` 的 `NAVHUB_SITE_URL`，让 sitemap 走 `return []`。代价是本地再也拿不到真实 sitemap 内容，`next start` 的 ISR 抽查与线上行为分叉，且掩盖「中枢不可达」这一真实故障。收益仅是让 build 不红，不采用。
- **D（后续）CI 产物加完整性标记上传**：让预算门禁读 CI 真实 run 的 artifact，而非本地目录。需要运维配合改 CI，另开工单。

## 决策

1. **完整性判据**：报任何 bundle / HTML / 构建数字前，必须确认四件齐全且时序新鲜；缺一件或产物比源码旧，一律标「残骸 / 过期」，数字无效。
2. **本地构建入口**：新增 `scripts/build-web-local.mjs` 与根 `package.json` 的 `build:web:local`，构建前探活中枢（默认 `http://127.0.0.1:8787`），不可达时打印「先起中枢：node apps/api/src/main.ts」并非 0 退出，不得让 sitemap 堆栈外泄；构建后执行判据 1。不改既有 `build` / `vendor:web` / `check:generated`。
3. **数字纪律**：体积类优化只认「干净树 + 完整构建」数字，或 CI 真实 run id；每次报数附 `git status --porcelain --untracked-files=all -- apps/web-overlay/src` 的脏文件数。
4. **文档落点**：本地构建说明新建 `docs/LOCAL-WEB-BUILD.md`，不回写已冻结的 `docs/specs/SPEC-资源体积门禁与cnki处置-2026-11-28.md`。
5. **sitemap 的 `throw` 保留**：它是防降级设计，不是待修缺陷；本地构建必须满足它的前置条件，而不是移除它。

## 代价

- 本地开发多一步「先起中枢」，或用新的 `build:web:local`；直接跑旧 `build` 仍可能得到残骸。
- 时序校验需要遍历源文件 mtime，构建入口略复杂；收益是杜绝「四件齐全但是上一轮产物」。
- 拒绝方案 C 意味着本地与 test-web 的 origin 差异长期存在，文档必须写清，否则会反复被当成 bug。

## 回滚方案

本 ADR 不改业务源码；若 `build:web:local` 上线后引发问题，删除该脚本与 `package.json` 中对应条目即可，既有 `build` 完全不受影响。文档新增文件可直接删除。

## 影响面

- 运维：实现 `scripts/build-web-local.mjs`、根 `package.json` 一条脚本、`docs/LOCAL-WEB-BUILD.md`，三处跨 `/scripts/`（CODEOWNERS :38-40）、`/package.json`（:50）、`/docs/`（:60），须架构师 + 总管仲裁后放行（2026-11-28 已放行，条件见群裁决）。
- 前端 / 测试：报构建数字的执行前置条件变更。
- 全体：`bundle-budget.json` 的上调必须基于 CI 干净树产物，不能用本地脏树数字。

## 证据

只读核查；未修改任何业务源码。关键文件行号见「事实核查」各段。命令：`git status --porcelain -- apps/web-overlay/src`（脏文件计数）、读取 `.next` 四件产物 mtime、`git grep -n NAVHUB_SITE_URL .github/workflows/ci.yml`。
