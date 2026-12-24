# 移动端触屏交互规范（site-card 三态冻结）

> 设计师交付 · 2026-12-02 · 规范冻结，前端按此实施
> 适用：`apps/web-overlay/src/components/site-card.tsx` 卡片操作区 + 其余 hover-reveal 组件

## 一、实态（开工前核清，12/12 可 grep 复验）

| 项 | 现状 | 证据 |
|---|---|---|
| 操作显形三态 | **已落地** | site-card.tsx:299 `opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto any-pointer-coarse:opacity-100 any-pointer-coarse:pointer-events-auto` |
| globals.css 兜底 | **已有** | globals.css:994-995 `@media (hover: none), (any-pointer: coarse) { .nav-card-actionbar { opacity: 1; pointer-events: auto; } }` |
| 守卫锁住触屏 token | **已有** | site-card.test.ts:329-352（pointer-coarse + any-pointer-coarse 成对精确分词断言） |
| 守卫锁住 hover/focus 配对 | **已有** | keyboard-activation.test.ts:351-354（hover 显形处必有 focus-within） |
| 守卫锁住 44px 触达 | **已有** | touch-target-baseline.test.ts:153-203 + mobile-touch-targets.test.ts:328/339/392 |

**site-card.tsx 的 5 处 group-hover 实态**（grep 复验）：
- :67 `group-hover:scale-105`（图标缩放，纯视觉反馈）
- :73 `group-hover:text-link`（标题变色，纯视觉反馈）
- :74/:75 `group-hover:text-primary`（标题变色，纯视觉反馈）
- :299 `sm:group-hover:opacity-100`（操作显形，已有三态覆盖）
- :285 注释（「触屏常显操作按钮 vs 点按展开」——已裁定常显）

**结论：操作显形已落地，5 处 group-hover 中 4 处是纯视觉反馈（触屏消失不影响功能），1 处操作显形已有三态。无需新增触屏替代方案，规范冻结此口径。**

## 二、三态状态表（冻结）

| 态 | 触发条件 | UI 表现 | 出口 |
|---|---|---|---|
| **default** | 初始/触屏无 hover | 操作区 `opacity-80`（可见可点），图标/标题无 hover 变色 | — |
| **hover（桌面）** | `sm:` 以上 + `group-hover` | 操作区 `opacity-100`，图标 `scale-105`，标题变色 | 移出 → default |
| **focus（键盘）** | `:focus-within` | 操作区 `opacity-100`（与 hover 同表现） | Tab 离开 → default |
| **触屏（pointer: coarse）** | 无 hover 能力 | 操作区 `opacity-100` + `pointer-events-auto`（常显可点） | 点按操作 → 执行 |
| **触屏本（any-pointer: coarse）** | 主输入鼠标但另有触屏 | 同触屏（`any-pointer-coarse:` 覆盖） | 同触屏 |

**触屏常显 vs 点按展开**：已裁定**常显**（site-card.tsx:285 注释）。理由：导航卡操作（收藏/置顶/隐藏）是高频动作，常显降低认知负荷；点按展开多一步操作，触屏用户「找不到收藏」的痛点正是 hover-reveal 造成的。

## 三、44px 触控目标不降级（冻结）

- 操作按钮 `min-h-11 min-w-11`（44px）——touch-target-baseline.test.ts:153-203 锁住
- 触屏常显不降级操作区可见性——opacity=1 + pointer-events=auto（site-card.test.ts:345-349 锁住）
- 相邻按钮间距 ≥8px 防重叠误触——现有 gap-1（4px）在 44px 按钮下需复核，若按钮密集区（紧凑行）间距 <8px，补 `gap-1.5`（6px）或 `gap-2`（8px）

## 四、其余 hover-reveal 组件扩展口径

对 site-card 之外的 hover-reveal 组件（spotlight-modal.tsx:1682/1696、collection-detail-view.tsx:840 等），按 site-card.tsx:299 同款三态补齐：
- 补 `pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto`（纯触屏）
- 补 `any-pointer-coarse:opacity-100 any-pointer-coarse:pointer-events-auto`（触屏本）
- hover 显形处必配 `focus-within:opacity-100`（keyboard-activation.test.ts:351-354 口径）

## 五、验收判据

```bash
# 守卫全绿（不新增断言，现有守卫锁住三态）
npx vitest run apps/web/test/site-card.test.ts apps/web/test/touch-target-baseline.test.ts apps/web/test/keyboard-activation.test.ts
# 触屏实测（≥640px + hasTouch + hover:none）
# 操作区 opacity==='1' && pointerEvents!=='none'
```

## 六、证据清单

- site-card.tsx:67/73/74/75/299（5 处 group-hover 实态）、:285（常显裁定注释）
- globals.css:994-995（.nav-card-actionbar 兜底）
- site-card.test.ts:329-352（触屏 token 守卫）、:308-326（actionsAlwaysVisible 守卫）
- touch-target-baseline.test.ts:153-203（44px + 触屏可见守卫）
- keyboard-activation.test.ts:351-354（hover/focus 配对守卫）
- mobile-touch-targets.test.ts:328/339/392（pointer-coarse:min-h-11 守卫）
