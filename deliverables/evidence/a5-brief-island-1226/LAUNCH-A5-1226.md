# LAUNCH-A5-1226 · 云端收口 A5 今日简报活信息岛

- 日期：2026-12-26（Asia/Shanghai）
- 分支：`feat/brief-island-a5-1226`
- 收口前 head：`055936f995a59335c974c130723b82eed5c121cc`（INCONCLUSIVE、无 PR）
- 合流 main：`b8577b19d5720d99c93e3ab666f72862cb09cc82`（fetch 时最新 main，merge-base `aa1a9bef6702f40c75380eae77505a31f06ad76b`，main 领先 4 笔）
- 合流 merge commit：`4366ed8604cbf5d0137904611f2e22136856f9ae`（ort 策略零冲突；main 侧 6 文件：changelog-page.test.ts、docs 生成物三件套、bookmark-parser 源+测试，与 A5 文件零重叠）
- 状态：**未合并、未部署**，待主聊建 PR。证据日志与本报告同目录入仓。

## 独立实跑（本线亲自执行，非转述原作者自述）

环境：新 worktree `znwzdh-brief-island-a5-1226` 自 `055936f9` 建；node_modules 以 `cp -al` 硬链接拷自已验证树 `znwzdh-a1-fix-1226`（pnpm-lock.yaml 逐字相同）；`node scripts/generate-web-mirror.mjs` 生成 apps/web 镜像（brief-island 镜像文件为 gitignore 生成物，CI 由 vendor 生成）；测试从仓库根跑镜像树 `apps/web/test/brief-island-a5.test.ts`（32 个用例）。

| 检查 | 命令 | 结果 | 日志 |
|---|---|---|---|
| 先红真实复现 | 返修前实现（`eae49041b9` 的 lib+component）+ 现测试，`./node_modules/.bin/vitest run apps/web/test/brief-island-a5.test.ts` | **4 failed \| 28 passed (32)**，exit 1 | `red-repro-vitest.txt` |
| 后绿 | head 实现恢复+重镜像，同命令 | **32 passed (32)**，exit 0，4.99s | `green-vitest-32.txt` |
| 全包 typecheck | `node scripts/typecheck.mjs` | **通过：6 个包**（130.6s，TS 7.1.2 native），exit 0 | `typecheck.txt` |
| 前端 tsc | `node scripts/check-frontend-typecheck.mjs` | **错误 0 个（阈值 0）**，exit 0 | `typecheck.txt` |

先红说明：原 README 记返修当时 RED 为 `3 failed | 29 passed`；本线以返修前提交 `eae49041b9` 实现对现 32 条测试复现为 `4 failed | 28 passed`（含默认收起控制条 `data-testid="brief-island-collapsed"` 缺失等保守默认守卫）。数字差异如实记录，不影响先红成立：旧实现确被现守卫拦下，head 实现 32/32 全绿。

## 附带发现（未顺手改，防扩围）

- `mirror:web` 后 3 个受跟踪文件出现 overlay→web 存量漂移（`apps/web/next.config.js` CSP 加 `https://zz.bdstatic.com`、`apps/web/src/app/page.tsx` sanitizeBrandText、`apps/web/src/lib/storage-adapter.ts`），与 A5 无关、源自 main 侧 overlay 未同步镜像；本线已 `git checkout --` 还原，未入本分支。建议另线处理镜像漂移。
- 本机 `~/.local/bin/pnpm` 为断链符号链接，本线改用 `./node_modules/.bin/vitest` 与 `node scripts/*.mjs` 直跑，未受影响。

## 完成标准核对

- [x] 合流最新 main（`b8577b19`）零冲突
- [x] 独立实跑 32/32 + typecheck，日志入仓（同目录 3 份 .txt，避开 `*.log` 忽略）
- [x] 先红真实复现日志入仓
- [x] 推回分支并 ls-remote 回读 head（见回报）
- [ ] 建 PR：主聊执行
- [ ] 合并/部署/changelog/总表：未做（本单明确不合并；PR 合并后按全端同步定则补）
