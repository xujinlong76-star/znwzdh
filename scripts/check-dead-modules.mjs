#!/usr/bin/env node
/**
 * 死模块候选扫描（task-2 / 守卫 1）
 *
 * 静态扫 apps/web-overlay/src 下 .ts/.tsx 的 import 关系，找出「0 引用」模块。
 * 这是**候选清单守卫**（棘轮），不是编译器的 tree-shaking 结论：
 *   - 排除 Next.js 框架入口（page/layout/route/loading/error/opengraph-image/
 *     manifest/robots/sitemap/proxy/middleware 等）、index barrel、.d.ts 声明文件；
 *   - 仓库事实：apps/web-overlay 是 NavHub 自研覆盖层，vendor 时与 vendored
 *     底座 apps/web 合并（见 scripts/generate-web-mirror.mjs）。overlay 里
 *     '@/components/ui/card' 这类说明符在 overlay 自身并不存在，但合并后由
 *     apps/web/src 提供。因此解析顺序为「先 overlay 自身、再 web 镜像」，
 *     且只把「指向 overlay 模块」的引用计入引用计数。
 *   - BASELINE 是首次实测登记的历史候选；只有「不在基线里的新候选」才判红。
 *     基线项会如实输出（不隐藏），基线项消失会提示可清理（只降不升）。
 *     2026-11-16 基线清理：移出 3 项已获真实引用的条目（BASELINE 25→22）——
 *     AddCategoryForm.tsx（[id]/categories/page.tsx:32 import）、AddItemForm.tsx
 *     （两处 items 页 import）、toggle.tsx（toggle-group.tsx:8 import toggleVariants）；
 *     stale ≠ 可删：三文件本身保留，只移出基线。13 个 video-* lib 留在基线内
 *     （唯一 src 引用者随快照复活文件清理删除后重新变回候选，仍在基线内，不红）。
 *     2026-11-28 基线清理（U-473）：移出 7 项已获真实引用的条目（BASELINE 43→36）——
 *     home-plugin-spotlight.tsx（app/page.tsx:3 import、:373 JSX 渲染，495c76a1 恢复接线）、
 *     favorites-quickstart.tsx（app/favorites/page.tsx:95-98 import 两导出、:2459/:3064 渲染）、
 *     useFavoritesSyncBridge.ts（favorites/page.tsx:60 import、:621 调用）、
 *     conflict-drawer.tsx（:59 import、:3089 渲染）、favorite-sync-dot.tsx（:57 import、
 *     :2550 favoriteSyncRing 调用、:2555 渲染）、favorites-sync-badge.tsx（:56 import、
 *     :1393 渲染）、favorites-sync-adapter.ts（:62 import createFavoritesPush、:599 调用）；
 *     六项 favorites 接线由 fad1140a「三方合并找回 favorites 页双线功能」恢复。
 *     核实方法：全仓 grep 引用 + check-dead-modules --json 的 stale 列表 + 引用方均为
 *     框架入口 page（非死模块）且 import 均有真实 JSX/调用使用；文件本身保留，只移出基线。
 *
 * 用法：node scripts/check-dead-modules.mjs [--json] [--update]
 * 退出码：0 通过；1 出现新增 0 引用候选；2 形状错误（目录缺失 / 参数非法）。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, dirname, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OVERLAY_SRC = join(ROOT, "apps", "web-overlay", "src");
const WEB_SRC = join(ROOT, "apps", "web", "src");
const NL = String.fromCharCode(10);
const P = "[dead-modules] ";
const argv = process.argv.slice(2);
const JSON_OUT = argv.includes("--json");
const UPDATE = argv.includes("--update");
const UNKNOWN = argv.filter((a) => a !== "--json" && a !== "--update");

/** 首次实测（2026-11-06）登记的 0 引用候选；新增项才判红。 */
let BASELINE = [
  "apps/web-overlay/src/components/quick-access-tray.tsx",
  "apps/web-overlay/src/components/ui/search-input.tsx",
  "apps/web-overlay/src/lib/session.ts",
  "apps/web-overlay/src/lib/video-audio-stem-separator.ts",
  "apps/web-overlay/src/lib/video-breakpoint-debugger.ts",
  "apps/web-overlay/src/lib/video-live-test-runner.ts",
  "apps/web-overlay/src/lib/video-wasm-runtime.ts",
  "apps/web-overlay/src/lib/video-code-sandbox-runtime.ts",
  "apps/web-overlay/src/lib/video-p2p-danmaku-mesh.ts",
  "apps/web-overlay/src/lib/video-neural-denoiser.ts",
  "apps/web-overlay/src/lib/video-spectrum-visualizer.ts",
  "apps/web-overlay/src/lib/video-webgpu-sharpener.ts",
  "apps/web-overlay/src/lib/video-terminal-recorder.ts",
  "apps/web-overlay/src/lib/video-filmstrip-generator.ts",
  "apps/web-overlay/src/lib/video-scrubber-filmstrip.ts",
  "apps/web-overlay/src/lib/video-rescore.ts",
  "apps/web-overlay/src/lib/video-doc-read.ts",
  "apps/web-overlay/src/registry/new-york/ui/chart.tsx",
  "apps/web-overlay/src/registry/new-york/ui/input-otp.tsx",
  // --- 2026-11-21 首屏胶囊行重构后的登记（HomeCapsuleRow 接管渲染位置）---
  // 上游把「工作区胶囊行 + 运营胶囊行」合并成 HomeCapsuleRow 之后，
  // 下列组件失去了 src 内的渲染引用者，但**多数仍被测试直接 import**
  // （属于门禁盲区 C：守卫测试按源码路径 import，删了测试先红）。
  // 它们不是"可随手删的死代码"，而是"等待决策的遗留实现"：
  // 要么把测试迁移到 HomeCapsuleRow 后删除，要么把组件重新接回。
  "apps/web-overlay/src/components/home-hero-deck.tsx",
  "apps/web-overlay/src/components/home-micro-strip.tsx",
  "apps/web-overlay/src/components/home-today-more.tsx",
  "apps/web-overlay/src/components/speed-dial-dock.tsx",
  // home-announcement.ts 是 2026-11-21 我新增的通告条三态 store。
  // 它的消费者 home-micro-strip.tsx 已失去渲染入口，本 store 因此也 0 引用；
  // 若决定彻底移除旧胶囊行，这两项应一并删除（连同 drama-continue-watch-time-meta 测试）。
  "apps/web-overlay/src/lib/home-announcement.ts",
  // --- 2026-11-24 仓库合并（2aa451fe）后的登记（远程 favorites 架构接管渲染位置）---
  // 剩余两项是「已备好、刻意未接线」的组件：守卫测试按源码路径 import/读取，
  // 且负空间断言明确锁住「导航/简报不得引用它们」的未接线状态（删了测试先红）。
  // 同批登记的另六项（favorites-quickstart、useFavoritesSyncBridge、conflict-drawer、
  // favorite-sync-dot、favorites-sync-badge、favorites-sync-adapter）已于 2026-11-28
  // 由 fad1140a 恢复 favorites 页接线，U-473 核实后移出 BASELINE（见文件头注释）。
  "apps/web-overlay/src/components/guangdong-zikao-signup-card.tsx",
  "apps/web-overlay/src/components/guokao-checklist-return-card.tsx",
  // --- 2026-12-10 深扫轮二登记（逐项 recon 结论见 BASELINE_NOTES）---
  // 同轮已删除的真死组件（growth-heatmap / growth-tasks / admin/user-nav，
  // 均被现行实现取代且零引用）不进基线；apps/api/src/vision.ts 同轮删除，
  // api 侧扫描自本轮起纳入本门禁（见文件末尾 API 段）。
  "apps/web-overlay/src/app/api/auth/[...nextauth]/auth.ts",
  "apps/web-overlay/src/app/api/auth/[...nextauth]/config.ts",
  "apps/web-overlay/src/app/components/theme-provider.tsx",
  "apps/web-overlay/src/registry/new-york/ui/toggle.tsx",
  "apps/web-overlay/src/lib/import-pipeline-state.ts",
  "apps/web-overlay/src/components/news/news-stream.tsx",
  "apps/web-overlay/src/components/news/news-tab-strip.tsx",
  // --- 2026-12-12 合并登记（#598 子模块拆分后 barrel 仅测试面引用，结论见 BASELINE_NOTES）---
  "apps/web-overlay/src/lib/navhub-api.ts",
  // --- 2026-12-12 fullscan 登记（生产消费方删除后仅守卫测试面引用，结论见 BASELINE_NOTES）---
  "apps/web-overlay/src/lib/video-opaque-sandbox.ts",
  // --- 2026-11-26 回归登记（理由见 BASELINE_NOTES）---
  // --- 2026-12-12 #637 登记（D-03 删消费链后仅测试面引用，结论见 BASELINE_NOTES）---
  "apps/web-overlay/src/lib/video-opaque-sandbox.ts",
];

/**
 * 基线条目的**逐项结论**（2026-11-08 复核）。
 *
 * 为什么需要：基线原先只登记「0 引用」这个事实，不记录**为什么保留**，于是
 * 「基线只防新增、不催收清理」，也没人知道哪些能删、哪些删了会炸。
 * 本门禁的静态分析有四个已知盲区，下列结论正是逐项核对这些盲区得出的：
 *   A. 模块别名目标（package.json 的 imports/别名，构建期解析，静态 import 看不见）
 *   B. 跨文件**字符串契约**（DOM id / data 属性等，不是 import）
 *   C. 守卫测试按**源码路径**读取并断言（readFileSync，文件不存在即失败）
 *   D. vendored 覆盖 / 上游占位（删了会让 vendored 目录重建或 tsc 失败）
 *
 * 结论分两类：
 *   keep   —— 必须保留（命中 A/B/C/D 之一；删除会破坏机制或让守卫测试变红）
 *   delete —— 真死，可安全删除（删除时须同步 apps/web 镜像与 BASELINE 条目）
 *
 * 复核到的铁证（行内已注明）：
 *   - lazy-dnd.tsx          曾属于 A（pangea 别名目标），2026-12-07 §4.2 拖拽收敛到 @dnd-kit 后已删除
 *   - chart.tsx             属于 D：为修 CI tsc 存量错误刻意纳入 overlay 的 vendored 覆盖
 *   - session.ts            属于 D：为上游 vendored 文件保留的空模块（header 已注明）
 *   - speculative-prerender.tsx 曾属于 C（prerender-cleanup-guard.test.ts 读源码断言），
 *     但组件与守卫测试已于 2026-11-13 随 B 组一并删除，基线条目同步移除。
 *   - quick-access-tray.tsx 属于 B+C：quick-jump-bar 用 DOM id 关联 + 效率测试读源码
 *   - search-input.tsx      属于 C：a11y-token-contrast.test.ts 的 CONTROL_FILES 读源码
 *   - input-otp.tsx         属于 C：同上 CONTROL_FILES
 * 可安全删除（仅需同步镜像与基线）：
 *   - VideoIconUpload.tsx / components/notification-badge.tsx
 *     （最后一个注意与**活跃**的 lib/notification-badge.ts 区分：前者是组件、后者是工具）
 */
let BASELINE_NOTES = {
  "apps/web-overlay/src/lib/video-opaque-sandbox.ts":
    "keep（C 守卫测试面）：fullscan 删除生产消费方后仅 opaque-code-sandbox-guard/video-evolution 等测试 import 与读源码断言；沙盒实现保留待视频代码学习入口恢复，删了守卫先红（2026-12-12 fullscan 登记）",
  "apps/web-overlay/src/lib/navhub-api.ts":
    "keep（C 测试面 barrel）：#598 把 src 引用迁到 navhub-api/* 子模块后，本文件只剩转出口；测试套件仍以 '@/lib/navhub-api' 为导入面（algo-numbers-verify/audit-regressions/enrich-review/export-plugin-modal-validation/home-diy-vault-* 等直接 import 或动态 import），删了测试先红；待测试导入面迁完子模块后可删（2026-12-12 合并登记）",
  "apps/web-overlay/src/lib/lazy-dnd.tsx":
    "keep（A 别名目标）：package.json 把 @hello-pangea/dnd 指向本文件，构建期解析；另有 types/hello-pangea-dnd-deep.d.ts 与 test/lazy-dnd-guard.test.ts 依赖",
  "apps/web-overlay/src/registry/new-york/ui/chart.tsx":
    "keep（D vendored 覆盖）：为修 CI tsc 存量 recharts 类型错误刻意纳入 overlay（docs/UPGRADE-EXECUTION-2026-10-18.md 第五轮更正）；删除会被 vendored 重建覆盖回坏版本",
  "apps/web-overlay/src/lib/session.ts":
    "keep（D 上游占位）：上游 src/lib/session.ts 依赖已移除的 iron-session，本文件是覆盖用的空模块，删了 tsc 会 Cannot find module",
  "apps/web-overlay/src/lib/video-audio-stem-separator.ts":
    "keep（C 守卫测试）：test/video-evolution-v8.test.ts 直接 import；其唯一 src 引用者 video-audio-stem-mixer-dialog.tsx 于 2026-11-16 死模块清理第 1 批删除（2026-11-13 只删了 4 个 pane，该 dialog 当时未删，见 0722 D 线 §4.1），lib 本身仍有测试覆盖，勿当死代码删除",
  "apps/web-overlay/src/lib/video-breakpoint-debugger.ts":
    "keep（C 守卫测试）：video-code-learning-two.test.ts KEPT_LIBS 断言文件存在；v7 不 import 本文件（2026-11-16 复核）；唯一 src 引用者为 video-debugger-stepper-pane.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-live-test-runner.ts":
    "keep（C 守卫测试）：test/video-evolution-v8.test.ts 直接 import，test/opaque-code-sandbox-guard.test.ts 直接 import runLiveCodeTest 并断言 D/E 行为；唯一 src 引用者为 video-live-test-pane.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-wasm-runtime.ts":
    "keep（C 守卫测试）：test/video-evolution-v4.test.ts 直接 import；唯一 src 引用者为 video-wasm-terminal-pane.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-code-sandbox-runtime.ts":
    "keep（C 守卫测试）：test/video-evolution-v10.test.ts 直接 import VirtualFileSystem/SandboxRuntime，test/opaque-code-sandbox-guard.test.ts 直接 import 并按源码路径读取断言；唯一 src 引用者为 video-sandbox-runner-pane.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-opaque-sandbox.ts":
    "keep（C 守卫测试）：test/opaque-code-sandbox-guard.test.ts 与 video-evolution-v8/v10 直接 import OpaqueSession 等；src 消费链（video-code-sandbox-runtime / video-live-test-runner）已于 #637 D-03 删除死消费链后零 src 引用，与同批 video-* lib 同口径保留待决策，勿当死代码随手删",
  "apps/web-overlay/src/lib/video-p2p-danmaku-mesh.ts":
    "keep（C 守卫测试）：test/video-evolution-v7.test.ts 直接 import；其唯一 src 引用者 video-danmaku-mesh-monitor.tsx 于 2026-11-16 死模块清理第 2 批删除（2026-11-13 只删了 4 个 pane，该 dialog 当时未删，见 0722 D 线 §4.1），lib 本身仍有测试覆盖，勿当死代码删除",
  "apps/web-overlay/src/lib/video-neural-denoiser.ts":
    "keep（C 守卫测试）：test/video-evolution-v7.test.ts 直接 import；唯一 src 引用者为 video-neural-audio-controls.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-spectrum-visualizer.ts":
    "keep（C 守卫测试）：test/video-evolution-v6.test.ts 直接 import；唯一 src 引用者为 video-spectrogram-canvas.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-webgpu-sharpener.ts":
    "keep（C 守卫测试）：test/video-evolution-v4.test.ts 直接 import；唯一 src 引用者为 video-shader-filter.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-terminal-recorder.ts":
    "keep（C 守卫测试）：test/video-evolution-v3.test.ts 直接 import；唯一 src 引用者为 video-terminal-player.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-filmstrip-generator.ts":
    "keep（C 守卫测试）：test/video-evolution-v6.test.ts 直接 import，test/chapter-start-sec.test.ts 的 ALLOWLIST 引用；唯一 src 引用者为 video-scrubber-preview.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-scrubber-filmstrip.ts":
    "keep（C 守卫测试）：test/video-evolution-v3.test.ts 直接 import；唯一 src 引用者为 video-scrubber-preview.tsx（2026-11-16 随快照复活文件清理删除，见 delete-48-gate-baseline-2026-11-16.md §8）；lib 本身因测试引用保留",
  "apps/web-overlay/src/lib/video-rescore.ts":
    "keep（C 守卫测试 + 脚本入口）：test/video-rescore.test.ts 直接 import（7 用例）；scripts/video-rescore-backfill.mjs 用 esbuild 把它打包当全量重算回填入口；门禁只扫 src 内 import，看不见 scripts 引用，删除会先让测试与回填脚本变红（2026-11-14 复核）",
  "apps/web-overlay/src/lib/video-doc-read.ts":
    "keep（C 守卫测试）：test/video-doc-read.test.ts 直接 import readDocResilient 并断言新鲜优先/失败降级/错误原文；模块是内容文档可降级读取层（2ac0ccb 随 modular 不可变基线引入），src 内暂无业务 import；删除会先让测试变红，勿当普通死代码删除（2026-11-15 复核）",
  "apps/web-overlay/src/components/ui/search-input.tsx":
    "keep（C 守卫测试）：a11y-token-contrast.test.ts 的 CONTROL_FILES 用 readFileSync 读取并断言 border-border-strong",
  "apps/web-overlay/src/registry/new-york/ui/input-otp.tsx":
    "keep（C 守卫测试）：同上 CONTROL_FILES 清单",
  "apps/web-overlay/src/components/quick-access-tray.tsx":
    "keep（B 字符串契约 + C 守卫测试）：category-quick-jump-bar.tsx 按 DOM id 'quick-access-tray' 关联；navigation-efficiency-enhancements.test.ts 读源码断言",
  "apps/web-overlay/src/components/home-diy-share-dialog.tsx":
    "delete（真死）：除基线外无任何引用（含字符串/测试/别名）；旧版 props 式分享确认框已下线（home-diy-toolbar.tsx:827 原文），现由 src/components/diy/home-diy-share-confirm-dialog.tsx（直接读 useHomeDIY，无 props）取代；删除时须同步 apps/web 镜像与 BASELINE 条目（2026-11-13 复核）",
  "apps/web-overlay/src/app/admin/videos/components/VideoIconUpload.tsx":
    "delete（真死）：除基线与文档索引外无任何引用（含字符串/测试/别名）",
  "apps/web-overlay/src/components/notification-badge.tsx":
    "delete（真死）：组件级死代码；勿与活跃的 lib/notification-badge.ts（unreadBadgeText）混淆",
  "apps/web-overlay/src/components/guangdong-zikao-signup-card.tsx":
    "keep（C 守卫测试 + 刻意未接线）：test/guangdong-zikao-signup-card.test.ts 直接 import 并读源码断言；负空间断言（:447/:450）明确锁住「导航/简报不得引用」的未接线状态，是作者备好待上线的报名卡，删了测试先红",
  "apps/web-overlay/src/components/guokao-checklist-return-card.tsx":
    "keep（C 守卫测试 + 刻意未接线）：test/guokao-checklist-return-card.test.ts 直接 import；负空间断言（:268/:272）锁住 brief/layout 不得引用的未接线状态，国考清单回流卡待作者接线",
  // --- 2026-11-26 回归登记：eafc9c27 懒加载拆分 + 引用方清理后重新变 0 引用 ---
  // 这三文件在 2026-11-16 曾因「已获真实引用」移出 BASELINE（见文件头注释），
  // 但后续提交删掉了那些引用方，于是又变回候选。三者都不是可随手删的死代码：
  // 两个 Form wrapper 有 test/admin-lazy-guard.test.ts 按源码路径读取（盲区 C），
  // toggle.tsx 是 registry vendored 组件（盲区 D，toggleVariants 导出契约）。
  // --- 2026-12-10 深扫轮二逐项结论 ---
  "apps/web-overlay/src/app/api/auth/[...nextauth]/auth.ts":
    "keep（D vendored 影子）：上游 tarball 的 next-auth 实现影子（文件头已注明 ADR-0012 P3）；本站认证走 better-auth + 同目录 route.ts 转发，删影子会让 vendor 重建带回引用已移除 next-auth 的上游文件、生产构建 tsc 失败",
  "apps/web-overlay/src/app/api/auth/[...nextauth]/config.ts":
    "keep（D vendored 影子）：同 auth.ts，上游 next-auth 配置影子，删除会被 vendor 重建覆盖回坏版本",
  "apps/web-overlay/src/app/components/theme-provider.tsx":
    "keep（D vendored 影子）：上游 app/components/theme-provider 的覆盖件（next-themes 0.4.6 类型导出修正，文件头已注明）；现行布局用 @/components/theme-provider，本影子防 vendor 重建带回旧写法致 tsc 假红（2026-11-19 镜像树陈旧实测同类）",
  "apps/web-overlay/src/registry/new-york/ui/toggle.tsx":
    "keep（D vendored registry）：shadcn registry 套件件，toggleVariants 为导出契约；overlay 删除后 vendor 重建会带回上游版，徒增漂移面（2026-11-26 回归登记已述，2026-12-10 深扫轮二补基线条目）",
  "apps/web-overlay/src/lib/import-pipeline-state.ts":
    "keep（C 守卫测试 + 待接线分期件）：/import 四步向导状态机的 commit 1（文件头已注明组件尚未改从这里 import、接线是后续 commit）；test/import-pipeline-state.test.ts 以源码级守卫钉住与 bookmark-importer 步骤机的一致性。接线或删除须连同向导重构一并决策，勿当普通死代码删（2026-12-10 深扫轮二复核）",
  "apps/web-overlay/src/components/news/news-stream.tsx":
    "keep（C 守卫测试 + 试点骨架待接线）：SPEC-NEWS-PILOT-2026-12-04 快讯栏目骨架件，后端 routes/news.ts 与 store repository/news.ts 已备，前端首页 tab 接线（AC-C1/C2）待实现；test/news-column-skeleton.test.ts 直接 import 并断言 AC-C3/C4 空态与降级。接线或下线须按 spec 决策（2026-12-10 深扫轮二复核）",
  "apps/web-overlay/src/components/news/news-tab-strip.tsx":
    "keep（C 守卫测试 + 试点骨架待接线）：同 news-stream.tsx，快讯栏目 tab 条骨架件，AC-C1 首页接线待实现",
};

// ---------- 形状校验（退出码 2） ----------
function shapeError(msg) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, exitCode: 2, error: "shape", message: msg }, null, 2));
  else console.error(P + "❌ 形状错误：" + msg);
  process.exit(2);
}
if (UNKNOWN.length) shapeError("未知参数：" + UNKNOWN.join(" "));
if (!existsSync(OVERLAY_SRC)) shapeError("找不到 apps/web-overlay/src");
if (!Array.isArray(BASELINE) || BASELINE.some((x) => typeof x !== "string")) shapeError("BASELINE 形状非法");

// ---------- 收集文件 ----------
const EXTS = [".ts", ".tsx"];
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "coverage", ".vercel", ".turbo"]);
// 递归收集目录下的源码文件（绝对路径），读目录失败返回已收集部分
function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, out); }
    else if (EXTS.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const overlayFiles = walk(OVERLAY_SRC);
const webFiles = existsSync(WEB_SRC) ? walk(WEB_SRC) : [];
if (!overlayFiles.length) shapeError("apps/web-overlay/src 下没有 .ts/.tsx 文件");

// 相对 src 根的正斜杠小写键 → 绝对路径（overlay 优先）
const fwd = (p) => p.replaceAll("\\", "/").toLowerCase();
const byRel = new Map();
for (const f of [...overlayFiles, ...webFiles]) {
  const under = f.startsWith(OVERLAY_SRC) ? relative(OVERLAY_SRC, f) : relative(WEB_SRC, f);
  const k = fwd(under);
  if (!byRel.has(k)) byRel.set(k, f);
}

/** 框架入口 / barrel / 声明文件：由框架按约定加载，不算「0 引用死模块」。 */
const FRAMEWORK_ENTRY = /(?:^|[/\\])(?:page|layout|route|loading|error|global-error|not-found|template|default|middleware|instrumentation|providers|manifest|robots|sitemap|opengraph-image|twitter-image|icon|apple-icon|proxy)\.(?:ts|tsx)$/;
const BARREL = /(?:^|[/\\])index\.(?:ts|tsx)$/;
const DECLARATION = /\.d\.ts$/;
// 判断文件是否为框架入口、桶文件或声明文件（这类不判死模块）
const isExcluded = (f) => FRAMEWORK_ENTRY.test(f) || BARREL.test(f) || DECLARATION.test(f);

/** 解析局部说明符：@/ → src 根；./ ../ → 相对当前文件。返回绝对路径或 null。 */
const CAND_SUFFIX = ["", ".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"];
// 解析局部 import 说明符：@/ 指 src 根，相对路径按当前文件解析；裸包名返回 null
function resolveLocal(fromFile, spec) {
  let rel;
  if (spec.startsWith("@/")) rel = spec.slice(2);
  else if (spec.startsWith(".")) {
    const base = resolve(dirname(fromFile), spec);
    if (base.startsWith(OVERLAY_SRC)) rel = relative(OVERLAY_SRC, base);
    else if (base.startsWith(WEB_SRC)) rel = relative(WEB_SRC, base);
    else return null;
  } else return null; // 裸包名（react / lucide-react / next 等）不参与本地引用图
  rel = fwd(rel);
  for (const s of CAND_SUFFIX) {
    const hit = byRel.get(rel + s);
    if (hit) return hit;
  }
  return null;
}

/** 抽取 import/export from、动态 import()、require() 的说明符。 */
const SPEC_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// 从源码文本里提取全部 import 说明符
function extractSpecs(text) {
  const out = [];
  let m;
  SPEC_RE.lastIndex = 0;
  while ((m = SPEC_RE.exec(text))) {
    const s = m[1] ?? m[2] ?? m[3];
    if (s) out.push(s);
  }
  return out;
}

// 引用计数：只统计「指向 overlay 自身模块」的引用
const overlayKey = new Set(overlayFiles.map(fwd));
const refs = new Map(overlayFiles.map((f) => [fwd(f), 0]));
const unresolved = [];
for (const f of [...overlayFiles, ...webFiles]) {
  let text;
  try { text = readFileSync(f, "utf8"); } catch { continue; }
  for (const spec of extractSpecs(text)) {
    if (!spec.startsWith(".") && !spec.startsWith("@/")) continue;
    const target = resolveLocal(f, spec);
    if (!target) { unresolved.push({ file: relative(ROOT, f).replaceAll("\\", "/"), spec }); continue; }
    const k = fwd(target);
    if (overlayKey.has(k)) refs.set(k, (refs.get(k) ?? 0) + 1);
  }
}

const candidates = overlayFiles
  .filter((f) => !isExcluded(f) && (refs.get(fwd(f)) ?? 0) === 0)
  .map((f) => relative(ROOT, f).replaceAll("\\", "/"))
  .sort();

const known = new Set(BASELINE);
const brandNew = candidates.filter((c) => !known.has(c));
const stale = BASELINE.filter((c) => !candidates.includes(c));

if (UPDATE) {
  // --update 只打印「把下面这些登记进 BASELINE」，不改动任何已存在文件：
  // 本脚本自身是唯一允许写入的文件，但为了并行会话安全，这里刻意只输出结果。
  console.log(P + "当前候选（复制进 BASELINE 即完成登记，" + candidates.length + " 项）：");
  console.log(JSON.stringify(candidates, null, 2));
  process.exit(0);
}

// ---------- apps/api/src 死模块扫描（2026-12-10 深扫轮二扩展） ----------
// 此前本门禁只扫 web-overlay，api 侧的 vision.ts（179 行、与 screenshot-capture.ts
// 同名函数的旧实现）因此长期零引用无人发现（同轮已删除）。api 侧引用图口径：
// 候选只取 apps/api/src；引用方含 src 自身、apps/api/test（盲区 C）与 scripts
// （脚本入口）；进程入口（main / *-main / migrate / admin-seed）按约定加载不判死。
const API_SRC = join(ROOT, "apps", "api", "src");
const API_TEST = join(ROOT, "apps", "api", "test");
const API_BASELINE = [];
const API_ENTRY = /(?:^|[/\\])(?:main|seed-main|migrate|admin-seed|[^/\\]*-main)\.ts$/;
let apiCandidates = [];
let apiScanned = 0;
if (existsSync(API_SRC)) {
  const apiFiles = walk(API_SRC);
  apiScanned = apiFiles.length;
  const apiReferrers = [
    ...apiFiles,
    ...(existsSync(API_TEST) ? walk(API_TEST) : []),
    ...walk(join(ROOT, "scripts")),
  ];
  const apiByRel = new Map(apiFiles.map((f) => [fwd(relative(API_SRC, f)), f]));
  const apiRefs = new Map(apiFiles.map((f) => [fwd(f), 0]));
  for (const f of apiReferrers) {
    let text;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const spec of extractSpecs(text)) {
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(f), spec);
      if (!base.startsWith(API_SRC)) continue;
      const rel = fwd(relative(API_SRC, base));
      for (const s of CAND_SUFFIX) {
        const hit = apiByRel.get(rel + s);
        if (hit) { apiRefs.set(fwd(hit), (apiRefs.get(fwd(hit)) ?? 0) + 1); break; }
      }
    }
  }
  apiCandidates = apiFiles
    .filter((f) => !API_ENTRY.test(f) && !BARREL.test(f) && !DECLARATION.test(f) && (apiRefs.get(fwd(f)) ?? 0) === 0)
    .map((f) => relative(ROOT, f).replaceAll("\\", "/"))
    .sort();
}
const apiKnown = new Set(API_BASELINE);
const apiBrandNew = apiCandidates.filter((c) => !apiKnown.has(c));

const result = {
  ok: brandNew.length === 0 && apiBrandNew.length === 0,
  exitCode: brandNew.length || apiBrandNew.length ? 1 : 0,
  scanned: { overlayFiles: overlayFiles.length, webMirrorFiles: webFiles.length, localSpecsUnresolved: unresolved.length, apiFiles: apiScanned },
  totalCandidates: candidates.length,
  baseline: BASELINE,
  baselineNotes: BASELINE_NOTES,
  brandNew,
  apiCandidates,
  apiBrandNew,
  staleBaselineEntries: stale,
  candidates,
  unresolvedSample: unresolved.slice(0, 20),
};
if (JSON_OUT) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(P + "扫描 overlay " + overlayFiles.length + " 个模块（web 镜像 " + webFiles.length + " 个），0 引用候选 " + candidates.length + " 个");
  for (const c of candidates) {
    const note = BASELINE_NOTES[c];
    console.log(P + (known.has(c) ? "· 基线 " : "❌ 新增 ") + c + (note ? "  ⟶ " + note : ""));
  }
  // 新登记的候选若还没做取舍，提醒补结论 —— 避免基线退化成「只防新增、不催收」
  const unclassified = BASELINE.filter((b) => !BASELINE_NOTES[b]);
  if (unclassified.length) console.log(P + "ℹ 以下基线项尚无结论（请在 BASELINE_NOTES 补 keep/delete 与理由）：" + unclassified.join("、"));
  if (stale.length) console.log(P + "ℹ 以下基线项已不再命中，可移出 BASELINE：" + stale.join("、"));
  console.log(P + "扫描 apps/api/src " + apiScanned + " 个模块，0 引用候选 " + apiCandidates.length + " 个");
  for (const c of apiCandidates) {
    console.log(P + (apiKnown.has(c) ? "· 基线 " : "❌ 新增 ") + c);
  }
  if (brandNew.length) console.error(P + "❌ 出现 " + brandNew.length + " 个新增 0 引用候选（见上），请确认是死代码还是漏了引用");
  if (apiBrandNew.length) console.error(P + "❌ api 侧出现 " + apiBrandNew.length + " 个新增 0 引用候选（见上），请确认是死代码还是漏了引用");
  if (!brandNew.length && !apiBrandNew.length) console.log(P + "✅ 无新增死模块候选（基线 " + BASELINE.length + " 项）");
}
process.exit(brandNew.length || apiBrandNew.length ? 1 : 0);
