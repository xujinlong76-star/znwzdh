# DIY layout E2E 两分片红 · 修复验证（W244）

## 1. 碰撞预警检查结论（动手前先查，任务硬要求）
主工作区 HEAD=`64e682eb`。4 个 DIY 分支均有 `e2e/diy-layout.spec.ts` 修复提交，但**无一合入 HEAD**：
- `git merge-base --is-ancestor <fix> HEAD` 对 8a83c78c / c2bb9b80 / 832a5bb4 / aeff1310 / 035b1446 / a69827da / d0da5cac / 2e66fc3f 全部返回 1。
- `git diff --stat HEAD..<branch> -- e2e/diy-layout.spec.ts`：fix/diy-e2e-1130 +140/−10、fix/diy-e2e-spec-1130 +130/−10、fix/diy-old-spec-hardening-1130 +129/−10、fix/diy-e2e-rechar-1130 +140/−10。
⇒ 按任务指示改为**验证现成修复能否转绿**，不重写、不撞车、未动任何分支与主工作区文件。

选定验证对象：`fix/diy-e2e-1130` tip `341e87895f6f1e1713317ea0619c4535e3f0ce54`，含最新修复链：
```
341e8789 fix(e2e): e2e-local 端口探测改连接检测
8a83c78c fix(e2e): arrange 先展开子分组再滚回顶部，修 2.3 回归
c2bb9b80 fix(diy): 折叠窗口不再当成容器全量顺序写回，修 1.2/3.3 跨容器丢站
86f2da0a fix(e2e): expand subgroups before counting in 1.2
832a5bb4 fix(e2e): harden arrange helper with resize retry and scroll normalization
aeff1310 fix(e2e): harden DIY spec flakes and pass PLAYWRIGHT_BASE_URL in e2e-local
```

## 2. 定性：测试脆弱 vs 产品真缺陷（两者都有，现成修复已分别覆盖）
W239 诊断（`deliverables/qa/e2e-ci-red-diagnosis-2026-12-01.md`）行号引用：
- `:179` 桌面 4 条同因：`arrangeFirstTwoSideBySide`（:130-132）`data-bento-w<=7` 在 CI 得 12；修复分支 `832a5bb4` 加「等两块外框稳定 + 3 次重试 + 清误触框选 + 重测手柄位置」，断言 `<=7` 一字未放宽 ⇒ **测试脆弱（布局回流/手柄坐标中间态）**。
- `:180` mobile 1.1 拖拽排序未变、`1.4` `diy-btn-trash` 被 `disabled:pointer-events-none` 挡住；修复分支 `86f2da0a`/`8a83c78c` 加「计数前展开全部子分组」，1.4 改「窄屏走 diy-toolbar-more → 回收站菜单，桌面直点按钮」⇒ **1.4 测试脆弱（窄屏入口选错）**。
- `:179` 1.2/3.3 跨容器计数 8→8 / 3.3 期望 10 得 8：根因在**产品侧**——`c2bb9b80` 写明「折叠渲染窗口（7 站子组只剩 4 项）被当作全量写回 siteOrder，窗口外站点被永久挤出」。修复：`navigation-category-section` 挂全量 `fullDisplayedIds`，`use-home-diy`/`workspace-layout-v2` 写回前用纯函数 `mergeSiteOrderWithStored` 合并已存全量顺序，并配套单测（`diy-phase3-upgrade` +2 例）⇒ **产品真缺陷（已由前端在分支修复）**。
结论：7 条里桌面缩放族与 mobile 1.4 是测试脆弱（测试侧可修）；1.2/3.3 的跨容器丢站是产品真缺陷（产品代码归前端，分支已有修复）。本单不改产品代码，只验证现成修复。

## 3. 验证环境（隔离 worktree，未碰主工作区）
```
git worktree add --detach C:\Users\88\Desktop\web-w244-diyfix-verify fix/diy-e2e-1130
WT_HEAD=341e87895f6f1e1713317ea0619c4535e3f0ce54 ; WT_STATUS=0
pnpm install --frozen-lockfile  -> INSTALL_EXIT=0
node scripts/generate-web-mirror.mjs -> MIRROR_EXIT=0（写入 2281 文件）
```
（worktree 保留，位置 `C:\Users\88\Desktop\web-w244-diyfix-verify`，供总管核验后清。）

## 4. 验收命令原文 + exit code + 统计行
```
cd C:\Users\88\Desktop\web-w244-diyfix-verify
node scripts/e2e-local.mjs e2e/diy-layout.spec.ts --reporter=line
E2E_START=2026-12-01T13:23:41+08:00
E2E_EXIT=1
E2E_END=2026-12-01T13:44:33+08:00
结果：34 passed / 1 failed
```
- 7 条目标用例（1.1/1.2/1.4/2.2/2.3/2.5/3.3）在 desktop-chrome、desktop-chromium、mobile-narrow 三 project 下**全部通过**（35 条列表中 1.2/2.2/2.3/2.5/3.3 标 @desktop-only 只在 desktop 跑；1.1/1.4 三 project 均绿）。
- 唯一失败：3.4 插件包导出（`:900`，desktop-chrome）`locator.click` 10s 超时——`card-span-2x2` 被上层 `<div>` 拦截 pointer events。**不在 W239 的 7 条目标内**。隔离复跑：
  ```
  node scripts/e2e-local.mjs e2e/diy-layout.spec.ts -g '3.4 插件包导出' --reporter=line
  RERUN34_EXIT=0
  2 passed (5.3m)
  ```
  ⇒ 3.4 为全量负载下的偶发 pointer 拦截（flake），非本次目标、非产品回归。

分片数校验（主工作区 HEAD=64e682eb）：
```
pnpm exec playwright test --list --shard=1/2 -> Total: 764 tests in 56 files  (S1_EXIT=0)
pnpm exec playwright test --list --shard=2/2 -> Total: 450 tests in 56 files  (S2_EXIT=0)
```
与 W239 `:82-85` 的 764/450 一致，未变。

## 5. W239 尾巴（desktop 1.2 :243 展开错误明细）
本地复现已覆盖 1.2 在两 desktop project 全绿（上面 35 条列表 `[2/35]`、`[16/35]` 均通过，无失败 annotation），故本次未产生 :243 的错误明细（用例通过即无明细可取）。若需 CI 原始明细，须等下一轮 CI annotations；本单不伪造——如实标注「本地全绿、无错误明细可补」。

## 6. 可合入位置与建议
- 测试侧：`fix/diy-e2e-1130` 的 6 个 e2e 提交（aeff1310 / 832a5bb4 / 86f2da0a / c2bb9b80 中的 spec 部分 / 8a83c78c / 341e8789），`e2e/diy-layout.spec.ts` +140/−10，**不含放宽断言/retries/timeout/channel 改动**（diff 原文可见断言 `<=7` 保留、只加 helper 稳健性）。
- 产品侧：`c2bb9b80` 的 3 个源文件 + `diy-phase3-upgrade.test.ts`+2 例（属前端所有权），分支已修、本单未碰。
- 该分支相对 HEAD ahead=6/behind=6（分叉于旧基线），直接合并需 rebase；建议由总管按文件所有权派前端合入产品修复、QA 合入 e2e 修复，不要 cherry-pick 整分支（会带上与今日 HEAD 冲突的其它在途改动）。

边界声明：本单只建隔离 worktree + 跑 e2e + 只读对比分支；未改业务源码/测试/配置、未 commit/push、未动主工作区与其它分支。所有统计来自本次实跑。
