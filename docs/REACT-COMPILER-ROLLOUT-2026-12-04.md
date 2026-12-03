# React Compiler 分批开启路线（2026-12-04）

> 来源：全站深度研究前端线 P1-1（`verify-logs/deep-research-1203/frontend-perf.md` §2.3/§4）。
> 本文件是分批推进的路线表与门禁口径；每批落地后在此登记结果（批次、目录、量测、门禁证据、回滚记录）。

## 机制选型（第一批定案）

- **形态**：Next 16.4.6 顶层 `reactCompiler`（v16.0 起稳定，非 experimental）+ `babel-plugin-react-compiler@1.0.0`（devDependency）。Next 以 SWC 预筛只对含 JSX/Hooks 的文件跑 Babel 插件，构建成本局部化。官方口径见 Next.js `reactCompiler` 配置文档（2026-10-02 版）。
- **分批粒度**：`compilationMode: 'annotation'`——只编译带 `"use memo"` 指令的组件/hook。目录级推进 = 给该目录的组件逐个加指令；未标注文件零影响，可逐批回滚（删指令或关配置）。
- **既有 memo 语义**：`environment.enablePreserveExistingMemoizationGuarantees: true` 显式设置（官方建议显式写明，避免不同实现/版本默认值漂移）。含义：保留在代码里的手写 `useMemo/useCallback/memo` 语义保证被 Compiler 尊重；被删的手写 memo 必须是 Compiler 能自动等价的（见每批登记）。
- **健康检查**：开启前对试点目录跑 React Compiler 诊断规则（eslint `react-hooks/purity|refs|immutability|preserve-manual-memoization` 为 error 级，`set-state-in-effect|exhaustive-deps|incompatible-library` 为 warn 级）。仓库 eslint.config 现将该规则族整体降级（存量约 136 处，见 eslint.config.mjs 注释）；分批推进时以「试点目录 error 级 0 条」为进批条件，存量目录逐批清零后另行收紧全局配置（不在本路线内顺手改全局配置）。

## 每批门禁口径（任一红则回滚该批并登记原因，不硬推）

1. 试点目录 Compiler 诊断 error 级 0 条（warn 逐条登记处置）。
2. 试点相关 vitest 全绿（仓库根跑，`--configLoader native`）。
3. 前端 tsc 官方脚本 0 错；`pnpm typecheck` 5/5。
4. 构建产物量测：试点路由 JS 字节（`scripts/check-bundle-budget.mjs --report`）不回退超预算；构建时间变化登记。
5. 本地栈 CDP 探针：试点页面点击/筛选/滚动交互无回归（截图落盘）。
6. 编译生效证据：构建产物 chunk 中试点组件含 Compiler memo cache 标记（`react/compiler-runtime` 的 `c()` 调用），抽查登记——标注了但 bailout 的组件逐个登记原因（bailout 安全但无收益，不许假报已优化）。

## 批次表

| 批 | 目录/文件族 | 选择理由 | 状态 |
|---|---|---|---|
| 1 | `src/components/ui/` 全目录（19 文件）+ 卡片族：`navigation-card.tsx`、`navigation-card-variants.tsx`、`public-nav-preview-card.tsx`、`nav-icon.tsx` | 纯展示/低风险：ui 为 Radix 薄包装；卡片族是首页渲染热点（873+ 卡）且已有定向测试覆盖（thumbnail/health/keyboard/render-budget），收益与可验证性兼备 | 见下登记 |
| 2 | `src/components/navigation-category-section.tsx`（27 处手写 memo）、`navigation-toolbar.tsx`、`site-favicon.tsx` | 卡片父级：编译后可评估移除 NavigationCard 的 `memo()` 外层包装（父级 JSX memo 化后 props bailout 由 Compiler 接管）；site-favicon 近 2,000 行多路兜底，先做诊断清零再进批 | 待派 |
| 3 | `src/components/search/`（28 处）+ `search-palette.tsx` | 搜索浮层是高频交互面；palette 3,711 行巨型组件，须先过诊断（refs/purity 存量）再标注 | 待派 |
| 4 | `src/components/plugins/`（36 处）、`components/ai/`（19 处）、`components/workspace/`（10 处）、`components/graph/`（8 处）、`components/growth/`（6 处） | 中等复杂度展示与面板族 | 待派 |
| 5 | `app/me`（61 处）、`components/user-center/`（54 处）、`app/favorites`（38 处）、`app/marketplace`（24 处）、`app/hot`（11 处）、`app/collections`（8 处）、`app/brief`（5 处）、`app/pack`（7 处） | 用户面页面族；与 U-4/U-7/U-8 产品升级同批时注意改动面隔离 | 待派 |
| 6 | `app/admin`（73 处）、`components/admin/`（12 处）、`components/algorithm-lab/`（35 处） | 管理面低频、存量诊断最密（set-state-in-effect 大头），最后推进 | 待派 |
| 7 | `components/modular/`（40 处）、`components/diy/`（25 处）、`navigation-content.tsx` | 复杂状态区（DIY 拖拽/布局），诊断清零成本最高，压轴；完成后评估 `compilationMode` 切回 `infer`（全量编译）并删除全部 `"use memo"` 指令 | 待派 |

手写 memo 存量分布为 2026-12-04 第一批动手前实测（`grep -rn useMemo|useCallback` 按目录计数，合计 913 处量级）。

## 第一批登记（2026-12-04）

- **标注范围**：ui/ 19 文件全部组件/hook（forwardRef 表达式体转块体加指令）+ 卡片族 4 文件共 17 个组件/hook（NavigationCard、CardThumbnailVisual、CardHealthBadge、FailingOnlyToggle、NavigationCardVariant + 8 个 ItemView、LaunchpadSquircleIcon、PublicNavPreviewCard、NavIcon）。
- **手写 memo 清理（3 处，逐处等价论证）**：
  1. `ui/tooltip.tsx` `handleOpenChange`：原 `useCallback(fn, [isControlled, onOpenChange])`；Compiler 按相同依赖自动 memo 化函数身份，等价。
  2. `ui/tooltip.tsx` `forceClose`：原 `useCallback(fn, [handleOpenChange])`；Compiler 以 handleOpenChange 身份为依赖自动 memo 化，等价。注意它经 Context 下发给 Trigger，身份稳定性由 Compiler 保证（handleOpenChange 不变则 forceClose 不变）。
  3. `ui/overlay.tsx` `handleClose`：原 `useCallback(() => closeRef.current(), [])`；closeRef 为稳定 ref，Compiler 自动 memo 化为恒定身份，等价。ESLint exhaustive-deps 对引用它的 effect 报 warn（静态分析不感知 Compiler memo 化），仓库该规则为 off；登记不处理，待批次 7 切 infer 后复核。
- **保留不删（1 处）**：`NavigationCard` 的 `memo()` 外层包装。Compiler 的 props bailout 来自父级对 JSX 元素的 memo 化；父级 `NavigationCategorySection` 未编译前删包装会丢 bailout，故保留，批次 2 编译父级后评估移除。
- **编译器启用改写（2 处，行为等价）**：`CardThumbnailVisual` 与 `LaunchpadSquircleIcon` 的「换源复位」原用渲染期写 ref（`prevSrcRef.current = src`），Compiler 对渲染期 ref 访问 bailout；改 React 官方「渲染期调整 state」模式（`useState` 存 prevSrc + 渲染期 setState）。差异点：原代码仅 `imgFailed` 为 true 时才 `setImgFailed(false)`，新代码无条件 set（false→false 为无操作 bailout），渲染结果等价。改写前 ESLint refs 规则在两处报 error（实测），改写后 0 error。
- **诊断结果**：试点目录 error 级 0 条；warn 3 条（nav-icon 的 set-state-in-effect 为存量模式、Compiler 可编译，登记待批次 5 顺带重构；overlay exhaustive-deps 见上；variants 未用 useRef 导入已删）。
- **量测与门禁证据**：见本批终报（构建 A/B 字节对照、vitest、tsc、typecheck、CDP 截图），证据目录 `verify-logs/react-compiler-1203/`。
