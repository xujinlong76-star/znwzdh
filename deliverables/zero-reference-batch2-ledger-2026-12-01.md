# 零引用第二批台账（2026-12-01）

> 产出：文档工程师。只读核对 + 写本文件（deliverables/），未改业务代码、未 commit/push。
> 口径：`node scripts/check-dead-modules.mjs` 的 0 引用候选清单（实测 exit 0，基线 43 项），
> 逐个给「文件 | 行数 | 档位 | 证据」。行数取当前工作树 `apps/web-overlay/src/<文件>` 的
> `(Get-Content).Count`（PowerShell，UTF-8）。
>
> ## 两个维度（为何不矛盾，2026-12-01 合成说明）
>
> - **界面可见性（设计师 W212）**：删了**用户看不看得见**——从 UI 渲染与功能缺失判断。
>   证据：[docs/design/w205-visual-review-2026-12-01.md:35-53](../../docs/design/w205-visual-review-2026-12-01.md)。
> - **守卫钉住（本文 W210 / 前端 W192）**：删了**测试红不红**——从 import / 字符串契约 / 守卫测试判断。
>   证据：`node scripts/check-dead-modules.mjs`（exit 0）逐项 BASELINE_NOTES。
> - 两者是**不同维度、可同时成立**：一个组件可以被 `home-quick-dock` 完全替代（界面删后不可见、
>   "可删"），同时仍被守卫测试直接 import（删了测试先红、"钉住"）。所以 W212 的「9 可删 / 1 不可删」
>   与本文的「11 钉住 / 1 真死」并不冲突——前者说"用户不受影响"，后者说"测试会红"。
> - **结论列 = 三档处置**：可直接删（界面不可见 **且** 无守卫）/ 需先拆守卫（界面不可见 **但** 有守卫）/
>   不可删（界面可见或动态加载）。**可直接删的文件数 = 0**（见文末）。
>
> **关于工作单的"12 个/1688 行"**：本次实测候选并集（去掉 2e1827ff 已删的
> `growth/homepage-banner-lazy.tsx` 与 `lib/home-announcement` 外的并集）行数合计 **1577 行**，
> 与本单给的 1688 不符；`grep -rn "1688" docs deliverables scripts` 也未找到该数字的出处。
> 因此不照抄 1688，台账只列实测可复现的 12 个文件与逐行行数，
> 总计见文末 SUM；若 1688 另有权威来源请提供，我再对齐口径。

## 台账三档定义（来自 check-dead-modules.mjs:114-116）

- **真死（delete）**：除基线外无任何引用（含字符串/测试/别名），可安全删除（删时同步 web 镜像与 BASELINE）。
- **守卫钉住（keep）**：A 别名目标 / B 字符串契约 / C 守卫测试 / D 上游占位——删了会让测试或构建变红。
- **动态活**：src 内 0 import，但有动态挂载或运行时按数据渲染（不算真死，属"刻意未接线/待上线"）。

## 台账（文件 | 行数 | 档位 | 守卫证据 | 删后界面可见性 | 结论）

| # | 文件（apps/web-overlay/src/ 下） | 行数 | 档位 | 守卫证据（file:line / check-dead-modules 输出） | 删后界面可见性（W212） | 结论（三档处置） |
|---|---|---:|---|---|---|---|
| 1 | `components/guangdong-zikao-signup-card.tsx` | 158 | 守卫钉住(C) | `apps/web-overlay/test/guangdong-zikao-signup-card.test.ts:57` 直接 import；`:447/:450` 负空间断言锁住"导航/简报不得引用"的未接线状态 | 不可见（W212:46，无 import） | **需先拆守卫** |
| 2 | `components/guokao-checklist-return-card.tsx` | 99 | 守卫钉住(C) | `apps/web-overlay/test/guokao-checklist-return-card.test.ts:36` 直接 import；`:268/:272` 负空间断言锁住 brief/layout 不得引用 | 不可见（W212:47，无 import） | **需先拆守卫** |
| 3 | `components/home-frequent-visits.tsx` | 89 | 守卫钉住(C) | `apps/web-overlay/test/home-frequent-visits.test.ts:30` import、`:154-186` 读源码断言 | 不可见（W212:41，home-quick-dock 合并常用） | **需先拆守卫** |
| 4 | `components/home-hero-deck.tsx` | 319 | 守卫钉住(C) | `apps/web-overlay/test/home-diy-store.test.ts:520`；`keyboard-activation.test.ts:116`；`mobile-touch-targets.test.ts:328-329` | **可见（功能缺失）**（W212:43，diy-presets.ts:867-870 动态加载） | **不可删** |
| 5 | `components/home-micro-strip.tsx` | 220 | 守卫钉住(C)+动态活 | `apps/web-overlay/test/drama-continue-watch-time-meta.test.ts:22` import；`header-layout-guard.test.ts:123,151`；`home-small-windows.test.ts:125` 注明"保留不再挂载" | 不可见（W212:44，仅注释引用） | **需先拆守卫** |
| 6 | `components/home-plugin-spotlight.tsx` | 54 | 守卫钉住(C) | `apps/web-overlay/test/plugin-market-categories.test.ts:194-209` overlayFile + data-testid 断言 | **W212 未覆盖**（她的 10 项清单无此项） | **需先拆守卫**（界面未定，保守） |
| 7 | `components/home-recent-visits.tsx` | 86 | 守卫钉住(C) | `apps/web-overlay/test/home-recent-visits.test.ts:29` import、`:180-192` 读源码断言 | 不可见（W212:42，home-quick-dock 合并最近访问） | **需先拆守卫** |
| 8 | `components/home-today-more.tsx` | 61 | 守卫钉住(C) | `apps/web-overlay/test/home-today-zone.test.ts:90-104` 折叠区源码守卫（aria-controls/id） | 不可见（W212:45，无 import） | **需先拆守卫** |
| 9 | `components/speed-dial-dock.tsx` | 221 | 守卫钉住(B+C) | `navigation-efficiency-enhancements.test.ts:30`；`module-resize-handles-lazy-guard.test.ts:35,70`；`number-dial-badge.test.ts:51,103`；`mobile-touch-targets.test.ts:338-339`；check-dead-modules keep(B+C) | 不可见（W212:39，home-quick-dock 替代） | **已删**（2026-12-01，fix/dup-id-quick-access-tray-2026-12-01；守卫已拆，id 由 home-quick-dock:211 接管） |
| 10 | `components/quick-access-tray.tsx` | 229 | 守卫钉住(B+C) | `navigation-efficiency-enhancements.test.ts:30` `loadSource('src/components/quick-access-tray.tsx')`；check-dead-modules keep（DOM id 'quick-access-tray' + 测试） | 不可见（W212:40，home-quick-dock:211 接管 id） | **已删**（2026-12-01，fix/dup-id-quick-access-tray-2026-12-01；守卫已拆，id 由 home-quick-dock:211 接管） |
| 11 | `components/ui/search-input.tsx` | 41 | 守卫钉住(C) | `apps/web-overlay/test/a11y-token-contrast.test.ts:273-285` CONTROL_FILES 含本文件 | 不可见（W212:48，search-palette:1962 用 data-search-input 属性非组件引用） | **需先拆守卫** |
| 12 | `lib/home-announcement.ts` | 42 | 真死(待复核) | check-dead-modules 列"无结论"，BASELINE_NOTES 未登记；src 内 0 import、无测试 import | **W212 未覆盖**（她是组件维度，本文件是 lib） | **需先定档**（真死待复核，界面维度未见判定） |

**SUM = 1619 行**（158+99+89+319+220+54+86+61+221+229+41+42）。
说明：若把 2e1827ff 已删的 `growth/homepage-banner-lazy.tsx` 计入（当时 24 行删除），接近但不等 1688；
仍以实测为准，不臆造。

**档位汇总**：守卫钉住 11 项（1–11）、真死待复核 1 项（12）、动态活 1 项（5，与守卫钉住重叠）。

**三档处置汇总（合成结论）**：
- **不可删 1 项**：#4 `home-hero-deck.tsx`（界面可见：diy-presets.ts:867-870 动态加载，删后 hybrid 首页首屏空白）。
- **需先拆守卫 10 项**：#1/#2/#3/#5/#7/#8/#9/#10/#11（界面不可见但守卫钉住）+ #6 `home-plugin-spotlight`（W212 未覆盖，保守归入此档）。这 10 项即使界面删后不可见，也必须先移除/改写对应守卫测试（file:line 见上表）与 BASELINE_NOTES 条目，否则 CI 先红。
- **需先定档 1 项**：#12 `lib/home-announcement.ts`（真死待复核，W212 界面维度未覆盖）。

## 可直接删的文件数 = **0**

第二批 12 个候选里没有一个同时满足「界面不可见 + 无守卫」：9 个界面不可见的全被守卫钉住，
1 个界面不可见但定档待复核，1 个界面可见不可删，1 个 W212 未覆盖。所以当前**没有任何一个文件可以
不加处理直接删**。这与前端 W192「12 全钉住」、本文 W210「11 钉住 + 1 真死」在测试维度一致，
也与设计师 W212「9 可删 + 1 不可删」在界面维度一致——两维度合成后得到可执行结论：
删这批文件的正确顺序是「先拆守卫 + 复核定档」，不是「直接删」。这正是
`check-dead-modules.mjs` 设 BASELINE_NOTES 的意义。

## 命令原文与 exit code

```
$ node scripts/check-dead-modules.mjs
[dead-modules] 扫描 overlay 1162 个模块（web 镜像 1265 个），0 引用候选 31 个
...（逐项 BASELINE_NOTES 见上文证据列）...
[dead-modules] ✅ 无新增死模块候选（基线 43 项）
dead_exit=0

$ node deliverables/evidence/zero-ref-v2-2026-12-01.mjs
totalFiles=1162
components=373
zeroReference=0
scan_exit=0
（v2 脚本扫 components 得 0，与 check-dead-modules 的 31 候选口径不同：v2 用 exportedName 正则全匹配，
 把守卫测试里的引用也算作"活"，因此结果偏保守；台账以 check-dead-modules 基线为准。）

$ node deliverables/evidence/zero-ref-components-2026-12-01.mjs
components=353
zeroReference=10
v1_exit=0
（v1 的 10 个零引用与 check-dead-modules 中 components 类候选吻合，均已被守卫钉住。）
```

## metrics 基线刷新协调（积压 2 天）

- 当前基线 `docs/metrics.json:3` generatedAt=`2026-11-29T14:56:45.061Z`；
  `node scripts/gen-docs-metrics.mjs --check` → **exit 0（绿，非红）**，
  提示 `testFiles 2013→2019、docsMd 129→142、apps/web-overlay/src.lines 286471→287241、
  packages/core/src.lines 25768→25777、packages/store/src.lines 29426→29460、
  scripts.files 265→269、scripts.lines 63138→63728`（规模增长，容差内）。
  结构性 bffRoutes=58 / pages=95 / tables=55 / ci.jobs=13 未变。
- 执行时刻与命令（本工作单只读，**未执行**；由总管在下一批代码提交时执行）：
  下一批提交**同批**跑 `node scripts/gen-docs-metrics.mjs`，随后
  `node scripts/gen-docs-metrics.mjs --check` 须 exit 0；禁止手改 `docs/metrics.json` 数字。
  刷新后 generatedAt 更新为执行当日，增长提示消失（或仅剩执行后新增长）。
- 与零引用清理的关系：若下一批真删了上述任一文件（当前结论是 0 项可直接删），
  overlay 行数会回退；但只要回退 <10% 仍判绿，metrics 重出会把基线一起下调，不会误报。
