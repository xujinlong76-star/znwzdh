# W290 · displayed-counts-truth 守卫 retarget（W287 双口径）

> 只改 `apps/web-overlay/test/displayed-counts-truth.test.ts` + 镜像；未动 W287 的 src、未动 site-description.test.ts、未碰他人在途、未 commit/push。
> 定性（总管裁定）：原 `:74` 钉的是被淘汰的单口径旧字面量「收录 ${totalSites} 个精选网站」，属「钉实现字面量而非不变量」的测试设计缺陷被合法变更暴露——不是真回归，不是放宽守卫。

## 1. retarget 前后断言原文对照
| 位置 | 前（钉旧字面量） | 后（钉机制 + 不变量，更强） |
|---|---|---|
| 首页 description | `expect(home).toMatch(/收录 \$\{totalSites\} 个精选网站/)` | `homeMetaDescription\(\{` 调用存在 + `totalCollected = navItems.length` + `navigationData?.navigationItems…flatMap` + `curatedNavigable = counts…roots.reduce` + `totalCollected,…curatedNavigable` 两实参都在 |
| site-description | 无 | `目录收录口径` / `分类索引可达口径` 两标注 + `totalCollected <= 0 \|\| curatedNavigable <= 0\) return rawDescription` 兜底 + `收录 \$\{totalCollected\}` / `精选 \$\{curatedNavigable\}` 插值 + `not.toMatch(/收录 \d{2,} 个网站/)` 等反向禁硬编码 |
| 既有语义 | `descendantSiteCounts(categories, rawCounts)`、`totalActiveSites.toLocaleString('zh-CN')` | 原样保留（(d)） |
| TODO 注释 | `it.todo(...待 W286 对齐...)` ×2 | `it.todo('README 站点数带快照日期与取数命令（待 README 双口径对齐；内容运营师在途）')` ×2 + 设计警示：静态文档数字天然漂移，激活时禁止做成「与实算恒等」断言（恒红伪守卫），应断言结构纪律（数字带快照日期+取数命令） |
| overlayRoot | 候选先命中 `apps/web` 镜像（伪守卫隐患） | 先过滤路径真含 `web-overlay` 的候选再选——W290 实测：镜像侧 `resolve(HERE,'..')` 也有 navigation.json，不过滤会读镜像而非事实源 |

## 2. 验收证据
```
node scripts/generate-web-mirror.mjs -> MIRROR_EXIT=0
npx vitest run apps/web/test/site-description.test.ts apps/web/test/displayed-counts-truth.test.ts --reporter=verbose --no-color
EXIT=0 ; Test Files 2 passed (2) ; Tests 18 passed | 2 todo (20)
node scripts/typecheck.mjs -> TYPECHECK_EXIT=0（通过：5 个包，14.9s）
node scripts/check-pseudo-guards.mjs -> PSEUDO_EXIT=0（扫描 513，C1 34/C2 0/C3 0）
node scripts/check-web-overlay.mjs -> OVERLAY_EXIT=0（3456 文件一致）
```

## 3. 变异自检（双向必红，sha 三方）
- **A：删 `page.tsx` 的 `description = homeMetaDescription({`** → `RED_EXIT=1`，`Tests 1 failed | 1 passed | 2 todo`，失败断言 `page.tsx 必须调用 homeMetaDescription（W287 双口径入口）: expected '…' to match /homeMetaDescription\(\{/`；sha `5716004d… → 93bd7f6b… → 5716004d…`，`IDENTICAL=true`。
- **B：把 `site-description.ts` 模板 `收录 ${totalCollected}` 写死成 `收录 6312`** → `RED_EXIT=1`，`Tests 1 failed | 1 passed | 2 todo`，失败用例「首页 description 走 W287 双口径机制…」；sha `4563cf16… → 64ad4f9d… → 4563cf16…`，`IDENTICAL=true`。
- 两次变异后均复跑全绿（18 passed | 2 todo），并 mirror + check-web-overlay EXIT=0。

过程中踩并修正的三个自建 bug（均在本文件内，未碰他人源码）：①生成器模板字面量吞转义导致正则 `homeMetaDescription({` 语法错 → 改回 `homeMetaDescription\(\{`；②`filter(includes('/web-overlay/'))` 把结尾是 `web-overlay` 的候选全滤掉 → 加 `endsWith` 分支；③变异 A 的 mutant 在注释里保留 `homeMetaDescription({` 导致假绿 → 改为整句删除。三处均在 finally 中逐字节还原，最终全绿。

## 4. 边界
未改 W287 实现、未改 site-description.test.ts、未动他人在途、未放宽既有断言、未 commit/push；临时脚本已清。
