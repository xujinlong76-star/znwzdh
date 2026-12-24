# W254 · loader 裁剪契约双签实施（§8 顺序⑤④③→②→①→⑥→⑦）

> 依据：`loader-trim-contract-review-2026-12-01.md`（408 行，架构师第一签 + 总管第二签「七条全部接受，双签成立」）。
> 实施顺序按评审 §8；两个阻断项均先满足。只改评审点名文件，未改实现逻辑、未放宽断言、未 commit/push、未碰 weather/growth 他人在途。

## 逐项落地（每项 diff + 隔离单跑统计行 + 变异证据）

### ⑤ video probe（`apps/web-overlay/test/video-player-url-params.test.ts`）
- diff：`:264` URL 跟随 `fetch('/api/videos/harvest?probe=1'`；`:265` 从 `return res.ok` 改为 `body?.admin === true` + `not.toContain("return res.ok")` 防回退；新增一条 it「probe 分支早返回且 body 只有 admin 布尔」——源码级**辅助**断言 `if (probe)` 在 `await getFileContentWithStatus<` 之前、`admin: authCheck.ok === true`。
- 实测踩坑并修正：初次把 `getFileContentWithStatus` 当锚点，`probeIdx(1159) < overviewIdx(100)` 假红——该字符串先出现在 :3 import。改为锚 `await getFileContentWithStatus<`（:43 调用点）后绿。评审 §5 已提醒此类 indexOf 断言的局限，故注释写明是辅助、运行时证明交给 handler/e2e。
- 隔离：`Test Files 1 passed (1) / Tests 23 passed (23)`，EXIT=0。
- 变异（URL 改回旧字面量，overlay+mirror 两侧）：`RED_EXIT=1`，`Tests 1 failed | 22 passed`，sha 两侧 `db521551…` 前后 `BYTE_IDENTICAL=true`。

### ④ header-layout（`apps/web-overlay/test/header-layout-guard.test.ts`）
- diff：`:38` 改正则锚两档 `/min-w-\[200px\]\s+sm:min-w-\[260px\]/`，并**保留**承重语义断言 `flex-1` / `max-w-[880px]` / `not.toContain('max-w-md sm:max-w-xl')`；`:46` 改 `/gap-y-0\.5\s+py-0\.5\s+sm:gap-y-1/`，`:47 lg:flex-nowrap`（可换行载体）与 `:88-91`（不顶出）一字未动。符合评审条件 4-1/4-2。
- 隔离：`Tests 14 passed (14)`，EXIT=0。
- 变异（档位改 999px）：`RED_EXIT=1`，`Tests 1 failed | 13 passed`，sha 两侧 `003e82a4…` 还原一致。

### ② health（`apps/web-overlay/test/dead-link.test.ts`）
- diff：新增 `processNavigationSubItem` import；`:189` 字面量锁改为**行为断言**——有 `lastCheckedAt` 的 health 原样透传、无 `lastCheckedAt` 的 health `toBeUndefined()`；保留 source 级存在性兜底 `expect(loader).toMatch(/health/)` 与 `:191` 类型断言（评审 §2 要求）。
- 隔离：`Tests 16 passed (16)`，EXIT=0。

### 阻断 A + ① hubId（`apps/web-overlay/src/types/navigation.ts` 先改，再 `apps/web-overlay/test/data-loader-hub-id.test.ts`）
- 阻断 A：类型注释从「原样透传」改为「缺省即等于 id……所有消费方必须按 `item.hubId ?? item.id` 取……本约定当前无消费方，首个消费方必须用 `?? id`」，抄 enabled 范式。sha `2d332ad5… → eeef61d6…`。**先改注释后改测试**，满足评审条件 1-1/1-2。
- ① diff：文件头注释对齐新契约；`:24/:34/:59` 三处期望从 `toBe(id)` 改为 `toBeUndefined()` + `?? id` 回退语义断言（评审 ③ 明确是 3 处不是 2 处）；新增「hubId!==id 时透传」正例，双向钉住 `!==` 分支。
- 隔离（与 dead-link 合跑）：`Test Files 2 passed (2) / Tests 20 passed (20)`，EXIT=0。
- 变异（正例期望改 WRONG）：`RED_EXIT=1`，`Tests 1 failed | 3 passed`，sha 两侧 `cd004ae3…` 还原一致。

### 阻断 B + ⑥ 删墙钟（`packages/core/src/query-correction.ts` 变异 → `packages/store/test/search-correction.test.ts`）
**阻断 B 变异证明（dpCalls 数字原文）**：
```
正常态（剪枝完整）         DPCALLS=1551   ← 与评审 ~1551 吻合
变异：主循环长度门控 if (Math.abs(keyLen - normCore.length) > max) continue → if (false) continue
                          DPCALLS=5551   → 测试 RED_EXIT=1
AssertionError: expected 5551 to be less than or equal to 3000   (test:221)
SHA 45f0a345… → 3e94b6c1… → 45f0a345… BYTE_IDENTICAL=true
```
如实说明：评审预期「~24994」是删掉**全部**剪枝的理想上界；我只禁用主循环一道门控得到 5551，已越过 3000 预算并使 `:221` 变红，满足评审硬条件「dpCalls 飙升且 :221 变红 → 主防线有效」。其余门控（CJK 分支等）未逐一打爆，不冒称 24994。
- ⑥ diff：删 `:218 expect(took).toBeLessThan(10)`（辅助墙钟、插桩敏感），`took` 计算保留供调试；`:221 stats.dpCalls <= 3000`（确定性主防线）一字未动，并补注释记录变异数字。注释里的「墙钟 < 10ms」是历史叙述，保留不改历史。
- 隔离：`Tests 11 passed (11)`，EXIT=0。

### ⑦ a11y 定点 timeout（`apps/web-overlay/test/a11y-token-contrast.test.ts`）
- diff：只给「冷区源码不再用 border-input」这一个 it 加 `120_000` 第三参数（:295 `it(..., () => {...}, 120_000)`），判据仍 `toEqual([])` 零容忍、全树扫描面一字未缩；注释写明为什么（O(全树) + 全量并行撞 30s，隔离 8.57s）。未动全局 testTimeout。
- 隔离：`Tests 89 passed (89)`，EXIT=0。

## 汇总门禁（命令原文 + exit code + 统计行）
```
vitest run <7 files: data-loader-hub-id / data-loader-tags / data-loader-health /
            header-layout-guard / video-player-url-params / search-correction /
            a11y-token-contrast> --reporter=dot --no-color
EXIT=0 ; Test Files 7 passed (7) ; Tests 148 passed (148) ; Duration 32.20s（最终收尾复跑）
（中途一次同命令 Duration 7.56s / 148 passed，亦 EXIT=0，差异为机器负载）

node scripts/generate-web-mirror.mjs      -> MIRROR_EXIT=0
node scripts/check-web-overlay.mjs        -> OVERLAY_EXIT=0
node scripts/check-pseudo-guards.mjs      -> PSEUDO_EXIT=0
[pseudo-guard] 扫描 510 个文件：C1 候选 34（高危 18 / DOM顺序 10 / 待判 6），C2 0，C3 0
```
七文件 diff stat：`7 files changed, 75 insertions(+), 14 deletions(-)`（评审点名的 7 个文件，无越界）。

## 边界与遗留
- 流程条款（评审 §3：AGENTS.md + docs/specs）在 AGENTS.md 已见「改公共 loader 字段集必须同批更新守卫测试……守卫未更新视为未交付」——属总管定稿落地，本单未重复改。
- 未改实现逻辑（data-loader 条件透传/health 裁剪/probe 均为既有有意契约）；未 skip、未降全局 timeout、未放宽任何断言或例外清单；weather/growth 他人在途未碰；未 commit/push。
- 变异均在 finally 中字节还原、sha 三方对拍（见各项）；临时脚本已清。
