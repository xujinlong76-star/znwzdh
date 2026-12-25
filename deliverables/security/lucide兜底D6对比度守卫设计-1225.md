# W1047 · lucide 兜底 D6 图形对比度自动化守卫设计（只读方案，2026-12-25）

**结论：PASS（守卫设计定稿；本单只出方案，不改任何组件/CSS/测试/CI 门禁，不部署）**

- 分支：`docs/dsh-d6-contrast-guard-1225`（基 `github/main` `898b606c44315106f16eafa3007243bb60aba5d5`）
- 依据：W978 `docs/dsh-lucide-fallback-spec-1225 @ 834cf76645eca38d417abb5057ed5dfb7642b531`（137 行）、W966 `fix/dsh-icon-visual-1225 @ f55f4933`（PR #1618）、`deliverables/chief/V1字母图标兜底口径裁定-1225.md`（2269 B）
- 适用对象：前端另单落地 `apps/web-overlay/src/components/site-favicon.tsx` 后的自动化守卫测试（建议落 `apps/web-overlay/test/` 与 `apps/web/test/` 双镜像配对）

---

## 一、冻结事实与原始证据

| 事实 | 数值 / 锚点 | 原始证据路径 |
|---|---|---|
| V1 裁定（用户红线） | 真实 favicon 优先 → 无则 lucide 图标，**不用字母/首字母色块兜底**；采纳 W778 §3 选项 B（卡片 `Globe` / 详情大号 `Compass` / Hover `ExternalLink`） | `deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`；`docs/design/design-rationale.md:35` |
| W978 浅/深对比度实算 | 浅最差 **5.51:1**（`bg-muted/100`）、深最差 **5.81:1**（`bg-muted/100`）；hero `bg-muted/60` 浅 5.72:1 / 深 6.71:1；全部 ≥3:1（WCAG 2.1 §1.4.11 图形对象） | W978 `deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md` §3（`node %TEMP%\w978-contrast.mjs` → EXIT=0） |
| 算法口径 | HSL→sRGB→alpha 合成到 `bg-card`（浅 `#FFFFFF` / 深 `#09090B`）→ sRGB 线性化相对亮度 `0.2126R+0.7152G+0.0722B` → `(L1+0.05)/(L2+0.05)` | W978 §3 原文 |
| token 与底色 | `text-muted-foreground` = `--muted-foreground`（浅 `240 4% 40%` `#62626A` / 深 `240 5% 64.9%` `#A1A1AA`），底色 `bg-muted/40,60,80,100`；14 套 `data-accent` 只改 `--primary/--ring/--link`，不改 `--muted-foreground`/`--muted` | `apps/web-overlay/src/styles/globals.css:320,323,457,458,890-979`；W978 §2.2 |
| 图标属性 | `stroke="currentColor"`（lucide 默认）、`fill="none"`、`strokeWidth={1.5}`、`aria-hidden="true"`、盒与 SVG `border-radius:0` | W978 §2.1；`lucide-react@1.94.0` `defaultAttributes` |
| 待替换的字母层 | `extractFaviconMonogram`（`:113`）、`getDeterministicGradient`（`:61`）、`monogram`/`gradient`（`:1935-1936`）、字母徽标 JSX（`:1965-1975`） | `apps/web-overlay/src/components/site-favicon.tsx:61,113,1935-1936,1962,1965-1975` |
| W966 直角规则 | `.icon-wrap` / `SiteFavicon` 根 / 详情大号盒 / 导航图标盒 `border-radius:0`，盒尺寸不变 | W966 `globals.css:1152-1161` |
| 对比度门禁现状 | `WIP_HOT_EXEMPT: string[] = []`（零豁免，禁止通配） | `apps/web-overlay/test/a11y-token-contrast.test.ts:137-138` |

---

## 二、守卫断言设计（语义结构 + token，不钉无关字面量）

### G1 · 三图标映射与 token 在位（源码结构断言）
1. **锚点先行**：在 `site-favicon.tsx` 中先定位语义锚点 `SiteFavicon` 根容器（`aria-label` 含「图标」，`site-favicon.tsx:1962`）与 `(!shouldRenderImg || !imgLoaded)` 兜底分支（`:1965`），锚点不存在即断言失败（防 `slice`/`indexOf` 取到 -1 静默空串）。
2. **槽位语义关系**（按「所在分支」断言，不钉具体类名或行号）：
   - 卡片/通用兜底分支使用 `Globe`（lucide 导出 `Globe`）；
   - 详情大号位（hero / `w-16 h-16` 大号盒）使用 `Compass`；
   - hover / focus-visible 分支切换 `ExternalLink`。
3. **属性与 token 关系**：三图标均 `strokeWidth={1.5}`、`stroke` 未被覆写为裸色（继承 `currentColor`）、`fill="none"`、`aria-hidden="true"`；兜底图标容器 class 含 `text-muted-foreground` token（而非 `text-white`/`text-amber-500` 等裸色）。
4. **盒尺寸与直角不变量**：保持 W966 盒尺寸（40/34/46/24/36/64px 依槽位）与 `border-radius:0` 规则在位，不回退 W966。

### G2 · `no-letter` 红线（源码 + 浏览器双层）
- 源码层：在 `site-favicon.tsx` 中 `extractFaviconMonogram`、`getDeterministicGradient` 及字母徽标分支 **0 引用**（保留导出函数定义但组件内零调用亦可，若批量清除则全文件 0 命中）。
- 浏览器层（落地后 Playwright）：图标盒内 `svg.lucide` 存在且 `textContent.trim() === ''`；`backgroundImage === 'none'`；根 `aria-label` 保留、SVG `aria-hidden="true"`；`scrollWidth <= clientWidth`。
- 双镜像层：`apps/web-overlay` 与 `apps/web` 同批同步并逐字节一致（`node scripts/generate-web-mirror.mjs` + `check-web-overlay`）。

### G3 · 深浅对比度计算口径（纯函数 + 浏览器实测）
1. 从 `globals.css` 读取浅/深 `--muted-foreground`、`--muted`、`--background`/`--card` 的 HSL（不把具体 rgb 值写死在断言里，避免主题微调即假红）；解析 `bg-muted/{40,60,80,100}` 透明度并合成到 `bg-card`。
2. 用 W978 §3 公式算 `contrast(text-muted-foreground, composite(bg-muted/N, bg-card))`，断言浅/深四档均 **≥3.0**（实算最差 5.51 / 5.81）。
3. 浏览器实测口径：`getComputedStyle(svg).color` 与 `getComputedStyle(iconBox).backgroundColor` 合成 `bg-card` 后套同公式，断言 ≥3.0；14 套 `data-accent` 皮肤下 `--muted-foreground`/`--muted` 不变。
4. **禁止**拿 `--border` 当图形色（1.27:1 浅 / 1.34:1 深，不满足 1.4.11）；**禁止**向 `WIP_HOT_EXEMPT` 加豁免（`a11y-token-contrast.test.ts:137` 仍 `[]`）。

---

## 三、变异验证方法（正/负例，自包含脚本）

按团队变异纪律：**复制临时副本、记 sha256、spawnSync + finally 还原、复验 sha256 一致、跑完删除临时目录**；不直接改仓内源码后手改回来。

| 用例 | 操作（在 `%TEMP%` 副本或隔离 worktree 内单行变异） | 期望结果 |
|---|---|---|
| **正例 P1**（应 GREEN） | 对落地 lucide 兜底的 `site-favicon.tsx` 副本不改动 | 守卫全绿；浅 ≥5.51:1、深 ≥5.81:1 |
| **负例 M1** 槽位映射错 | 卡片兜底分支 `Globe` → `Compass` | G1 槽位语义断言 **RED** |
| **负例 M2** 字母兜底复辟 | 恢复 `extractFaviconMonogram(displayTitle, url)` 渲染层 | G2 `no-letter` **RED** |
| **负例 M3** 裸色替换 token | `text-muted-foreground` → `text-amber-500` | G1 token 断言 + `check-no-raw-palette` **RED**；对比度重算 <3:1 |
| **负例 M4** 描边/对比度退化 | `strokeWidth={1.5}` → 移除或改透明色 `text-muted-foreground/30` | G1 属性 + G3 对比度 **RED** |
| **负例 M5** Vary/直角回退 | `globals.css:1152-1161` 直角规则整段删除 | G1 直角不变量 **RED** |

每例记录 `BEFORE_SHA256` / `MUTATED_SHA256` / `RESTORED_SHA256`，要求 `BEFORE === RESTORED`，`TMP_REMOVED=true`；正例 GREEN、5 负例全 RED 方证明守卫非伪、语义不减弱。

---

## 四、可执行验收命令（前端落地后）

```powershell
# 1) 镜像同步（overlay → web）
node scripts/generate-web-mirror.mjs                       # exit 0
# 2) 定向守卫（落点建议；随前端落地新增 no-letter / 三图标 / 对比度断言）
node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts
# 3) 裸色与对比度零豁免门禁
node scripts/check-no-raw-palette.mjs
node node_modules/vitest/vitest.mjs run apps/web/test/a11y-token-contrast.test.ts   # WIP_HOT_EXEMPT 仍 []
# 4) 前端类型检查
node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json
# 5) 镜像与覆盖层一致性
node scripts/check-web-overlay.mjs
# 6) 对比度实算（W978 §3 公式复算 ≥5.51 浅 / ≥5.81 深）
node <对比度实算脚本>
# 7) Playwright 390/1280 + 1440×2400 浅/深双风格 6 屏断言（W978 §4.2 + 浏览器对比度公式）
# 8) 变异自检脚本（spawnSync + finally 还原 + 删除临时目录）
node <D6-guard-mutation-script>
```

---

## 五、回滚与边界

- **本单无实施回滚**：只新增本方案文件；未改 `site-favicon.tsx`、`globals.css`、任何测试与 CI 门禁；未碰 W966/W978 已推分支；未合 main、未部署。
- **前端落地后的回滚**：若守卫因主题 token 合法调整而红，先核对 W978 对比度公式与 `globals.css` 实际计算值，修 token/组件而非放宽断言；绝不向 `WIP_HOT_EXEMPT` 加豁免。若需紧急回退，revert 前端 lucide 落地 commit 并重跑 `generate-web-mirror.mjs` + 守卫，D6 视觉验收将回到 W889/W966 的 ISSUES(P1) 阻断态。
- **未完事项**：前端另单落地 `site-favicon.tsx:1935-1975` 三图标映射；测试/设计师按 W978 §4/§5 实测 6 屏并签收 D6，解除 W889 P1 阻断。
