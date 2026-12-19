# A 案证据补齐：check-core-mirrors 债务 + W611 verify 终版

取证时点：2026-12-19 23:5x（Asia/Shanghai）；工作目录 C:\Users\88\Desktop\web\源码镜像
取证方式：本次实跑（标注「本次实跑」）与成员回执引用（标注「回执·Wxxx」）分开列示；回执数字非本次实跑，仅作交叉引证。

## 一、W611 verify 副本终版（本次实跑）

命令与输出：
```
git -C "C:\Users\88\Desktop\web\web-consolidate-1219-verify" rev-parse HEAD
  → 1e6bb1ac223e1fa7aa7b03578299ed3e2d8b4b5b
git rev-parse HEAD^{tree}
  → ed1155347c7731dca82f8a3d76095630176fba8c
git branch --show-current
  → consolidate/verify-1219
git status --porcelain
  →  M scripts/check-gates-registry.test.ts
  → ?? .w611-ledger.json
git diff -- scripts/check-gates-registry.test.ts
  → 单点差异：@@ -264 处补一个闭合括号「});」后紧跟新的 describe 块起始
     （即把原 describe 提前闭合，使后续 generate-consistency describe 成为顶层块）
```

结论：verify 副本终版 SHA 与 W611 回执一致（HEAD 1e6bb1ac2 / tree ed1155347），分支 consolidate/verify-1219；工作树仅 2 项未提交（1 处测试文件括号闭合调整 + 1 个 W611 台账 JSON），不影响终版提交内容。

门禁数据（回执·W611，非本次实跑）：typecheck 6 包 EXIT 0（18.7s）；check:generated 6 链全绿 EXIT 0；overlay→apps/web 镜像 9 漂移 + 2 缺失已同步；自 dbb4e7e13 起 16 笔提交。

## 二、check-core-mirrors 债务（本次实跑 + 回执·W619）

### 2.1 本次实跑
```
git -C "C:\Users\88\Desktop\web\源码镜像" rev-parse --short HEAD
  → 965e6f07c
node scripts/check-core-mirrors.mjs --explain
  → ❌ core 镜像闸门跑不起来：ref「HEAD」在这个仓库里不存在（还没 fetch？），继续跑只会把「读不到」当成「都漂移」
  → CHECK_EXIT=2
git status --porcelain -- scripts/core-mirrors.json
  → （空：主树 core-mirrors.json 无在途改动）
scripts/core-mirrors.json external 段（L81-88）：仅 1 项 plugin-manifest
  → { name: plugin-manifest, source: packages/core/src/plugin-manifest.ts,
      target: apps/web-overlay/src/lib/plugins/plugin-manifest.ts, why: 已有独立 parity 守门 }
  → 无 html-text / html-metadata 登记
```

判读：CHECK_EXIT=2 是沙箱内 Node spawnSync 调 git 被 EPERM 拦截导致 refExists() 返回 false 的环境假象（pwsh 直跑 git rev-parse 正常，见 2.1 首行），非真漂移；这与 W615/W617 实测结论一致（worktree pre-push 真依赖缺失另论，但闸门本身在 CI runner 无沙箱限制下正常）。

### 2.2 回执·W619 架构师只读裁定（非本次实跑）
- 根因：历史遗留 + 判定口径错配（非脚本 bug、非真漂移）。66c818104 下沉 stripHtmlTags 时漏登记。
- 两对并非逐字节一致：html-text core=2 行 shim（re-export bookmark-parser）/ overlay=41 行完整状态机；html-metadata overlay 在 lib/server/ 而非 lib/。
- 既有 parity 测试 apps/web-overlay/test/plugin-similar-degrade.test.ts:162-164 字节钉住这对有意分叉（对 html-text 断言 overlay===core.replace('./bookmark-parser.ts','../html-text')）。
- 修法（推荐）：core-mirrors.json external 段登记 2 项——
  - html-text: packages/core/src/html-text.ts → apps/web-overlay/src/lib/html-text.ts
  - html-metadata: packages/core/src/html-metadata.ts → apps/web-overlay/src/lib/server/html-metadata.ts
- 否决删 core：stripHtmlTags 是 CodeQL #190-193 安全修复单一事实源（bookmark-parser.ts），index.ts:45 export * 已发布。
- 否决改脚本：加「import 不同就豁免」会削弱反向发现召回。
- 风险：W611 零碰撞；CI 当前不跑 check-core-mirrors（仅 sync-core-mirrors --check 守 verbatim 腿），pre-push 侧由红转绿；落地须确认 parity 测试 apps/web/test 镜像在位。

## 三、落地状态
- 本次仅补齐证据，未改 core-mirrors.json（公共契约，按文件所有权锁需架构师+总管双签；W619 已裁定修法，待总管和架构师确认后由架构师落地）。
- 主树 core-mirrors.json 无在途改动，落地窗口干净。

## 四、未验证 / 限制
- check-core-mirrors 在沙箱内无法产出真实「疑似漂移副本」列表（EPERM 假象），W619 的 --explain EXIT1 输出来自无沙箱限制的取证路径，本次未能复现。
- verify 副本 2 项未提交差异的归属未逐 hunk 审计（括号闭合调整疑为 gates-recheck cherry-pick 残留），不改动、仅登记。
