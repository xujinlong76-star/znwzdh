# PR #1828 Round 4 收口复核证据包（unified-search-r4-0101）

- **状态**：**待独立复核合并 · 未合并 · 未部署**
- **PR**：[#1828](https://github.com/xujinlong76-star/znwzdh/pull/1828)（分支 `feat/search-merge-1228`）
- **基线**：`github/main@4c5dff7663c49340046406995b10e3bcc6296c4f`（0 behind，最新 `main` 零冲突）
- **绑定代码 SHA**：`67c97e39a975328ad6405836ac3c2c9f3e8a96f1`（对账 `fix/home-dual-search-closeout-1231@0d140d7ee`，彻底删除死代码 `task-intel-bar.tsx` 及 `navigation-content-lazy.tsx` 死导出并补四视口守卫；后续证据与台账提交对业务源码零改动）
- **采集方式（真实生产全栈）**：
  - 隔离构建：`NEXT_DIST_DIR=.next-1828-r4` 运行 `next build --webpack`（`BUILD_EXIT=0`，`394.6s`），构建后即时还原 `apps/web/tsconfig.json` 并于采集完成后删除临时产物；
  - 真实后端：Fastify API (`http://192.168.1.2:18938`) 挂隔离拷贝的真实 SQLite 库（179.1 MB，6,150 条目录，`/api/health` 200）；
  - 真实前端：Next.js 16.5.3 `next start` (`http://192.168.1.2:13938`，`NAVHUB_E2E_PROD=1`，首页 HTML `835,928 B`）前置本机自签 HTTPS 反代 (`https://192.168.1.2:13939`)，使生产 `HSTS` + `CSP upgrade-insecure-requests` 下全部 CSS/JS/图标 200 加载；
  - 真实浏览器：系统 Chrome + Playwright Chromium（`ignoreHTTPSErrors: true`，显式 `window.scrollTo({ top: 0, behavior: 'instant' })` 消除 `globals.css` `scroll-smooth` 假象），双端 `1920×1080` 与 `390×844` 各拍首屏（`fold`）与整页（`full`）共 4 图。

---

## 1. 独立 DOM 计数与盲审视觉 QA 双签（`metrics-r4-0101.json` + 只读视觉子代理 `f3c781bb`）

| 视口 | 图件 | DOM 可见搜索框 / 表单 / 正文框 | 盲审视觉搜索框 | 控制台 / 页错 / 同源失败 | 降级横幅 / 破图 | 遮挡 / 横向溢出 | 结论 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `1920×1080` 首屏 | `desktop-1920-fold.png` | `1 / 1 / 0`（顶栏 `x=317, y=18, w=834`） | **1**（顶栏） | `0 / 0 / 0` | `0 / 0` | `false / -10` | **PASS** |
| `1920×1080` 整页 | `desktop-1920-full.png` | `1 / 1 / 0`（页脚仅 `type="email"` 订阅框） | **1**（顶栏） | `0 / 0 / 0` | `0 / 0` | `false / -10` | **PASS** |
| `390×844` 首屏 | `mobile-390-fold.png` | `1 / 1 / 0`（顶栏 `x=114, y=15, w=245, h=44`） | **1**（顶栏） | `0 / 0 / 0` | `0 / 0` | `false (101<118) / -10` | **PASS** |
| `390×844` 整页 | `mobile-390-full.png` | `1 / 1 / 0`（品牌 `58q8导航` `59/59px` 零截断） | **1**（顶栏） | `0 / 0 / 0` | `0 / 0` | `false (101<118) / -10` | **PASS** |

- **真实交互验证（桌面 1920）**：点击 `[data-search-input]` 挂载 `SearchPalette` 后，可见搜索框仍为 `1`（`name="q"`），4 页签（全站 / `任务` / `AI 找站` / `找相似`）全部到位，`React vs Vue` 恰 `1` 处；按 `Ctrl+Shift+K` 正常唤起统一居中弹窗（`modalOpened=true`）。

---

## 2. 同屏重复入口清单（诚实审计）

### A. 搜索 / 发现 / 重复窗口类入口（全部清零）

| 检查项 | 1920 实测 | 390 实测 | 归宿 |
| :--- | :---: | :---: | :--- |
| 正文 `<TaskIntelBar />` 独立搜索卡（含源码/死导出） | `0`（已删文件） | `0`（已删文件） | 收口至顶栏统一面板 `任务` Tab + `?taskq=` 转发 |
| `HomeTaskCapsuleHub` 独立 `<form action="/search">` 搜索框 | `0` | `0` | 收口至顶栏原生 SSR `<form action="/search">` |
| `HomeTaskCapsuleHub` 常驻 5 枚外搜条（百度/必应/Google/搜狗/知乎） | `0` | `0` | 仅零结果区按需出现 |
| `HomeTaskCapsuleHub` 重复「命令面板」触发钮（`hero-spotlight-trigger`） | `0` | `0` | `Ctrl+Shift+K` / `/` 统一唤起同一面板 |
| 移动端「打开搜索」折叠图标钮（`aria-label="打开搜索"`） | `0` | `0` | 390 顶栏直显 `44px` 唯一紧凑搜索框 |
| 首页 `AiFinderDialog` 双挂载 | `0` | `0` | 统一走 `openUnifiedSearch` |
| 下拉空态双语法块 / 重复 `React vs Vue` | `1 / 1` | — | 唯一语法块、`React vs Vue` 仅 1 处 |
| 同屏重复按钮标签（`duplicateButtonCount`） | **`0`** | **`0`** | 无重复操作钮 |

### B. 跨区导航链接重叠（基线信息架构，非搜索重复，如实留档）

- **1920×1080（`duplicateHrefCount=10`）**：正文「精选频道条 / 站内目录」与页脚 SEO 栏共用目的地链接：`/sites`（3：精选入口「浏览站点总览」/ 站内目录「全部站点」/ 页脚「站点目录」），以及 `/`, `/scenes`, `/drama`, `/videos`, `/cn-direct`, `/similar`, `/marketplace`, `/category`, `/tags`（各 2：主区 vs 页脚）。
- **390×844（`duplicateHrefCount=11`）**：同上 10 项外加移动端固定底栏与顶栏/主区共用 `/drama`（3）、`/category`（3）、`/me`（2：顶栏人像 vs 底栏「我的」）。
- **视觉 QA 留档非阻断观察（均属基线既有样式/文案，非 `#1828` 引入）**：① 精选卡右上「热门场景包」与同卡底行「场景包」入口相近；② 正文写「15 个大类」与底部站内目录实列 14 项（及左侧栏 `AI 工具 1293` vs 底部 `1233`）存量口径差；③ 390 整页长截图中 `position: fixed` 底部主导航按浏览器长截图机制停在首屏底边高度（`mobile-390-fold.png` 正常无压字）；④ 390 折叠快捷坞左侧出现小字品牌 `58q8导航`。

---

## 3. 守卫先红后绿证伪记录

1. **旧双搜索代码证伪（`github/main@4c5dff766` 隔离物化树）**：运行 `home-single-search-4vp.test.ts` + `unified-search-singleton.test.ts` → **`RED_ON_MAIN_EXIT=1`**（`Test Files 2 failed (2) | Tests 9 failed | 1 passed (10)`；`home-single-search-4vp` 4/4 全红，`unified-search-singleton` 5/6 红，精准击中 `<TaskIntelBar` 挂载、`HomeTaskCapsuleHub` `<form`/`<input`、移动端折叠搜索钮、双挂 `AiFinderDialog` 及双语法块）。
2. **清理前死代码证伪（`feat/search-merge-1228@8b4055c5b` 清理前）**：运行 `home-single-search-4vp.test.ts` → **`RED_ON_8B40_EXIT=1`**（`1 failed | 3 passed (4)`，精准捕获 `navigation-content-lazy.tsx` 死导出 `TaskIntelBar` 与滞留死文件 `task-intel-bar.tsx`）。
3. **清理后双镜像转绿（`CODE_SHA=67c97e39a`）**：删除 `apps/web-overlay/src/components/task-intel-bar.tsx` 与镜像 `apps/web/src/components/task-intel-bar.tsx`，移除死导出并更新 `task-intel-a1.test.ts` → 4 套核心守卫 **`GREEN_EXIT=0`（`24/24 passed`）**；19 套定向 Vitest（18 前端 `231/231` + API `search-suggestions-degraded` `5/5`）合计 **`236/236 passed`**（`fullscan-a8` 违例由 `main` 7 条 / `8b4055c5b` 6 条再降至 **`5` 条**）。

## 文件清单
- `desktop-1920-fold.png` / `desktop-1920-full.png` — 真实生产全栈 1920×1080 首屏与整页
- `mobile-390-fold.png` / `mobile-390-full.png` — 真实生产全栈 390×844 首屏与整页
- `metrics-r4-0101.json` — 完整 DOM 计数、交互核验与同屏重复入口审计 JSON
- `CI-ATTRIBUTION-R4.md` — 32 项 CI（19 红 / 12 绿 / 1 跳过）逐项存量 vs 新增 `delta=0` 归因表
- `MERGE-CHECKLIST.md` — R4 独立复核合并前清单（未合并未部署）
