# 阶段 1 证据包 · 首页单一搜索窗（方案 B）

- 分支：`feat/search-merge-1228`
- 绑定代码 SHA：`0fb7249982d75fd5600298f69868375a5b56c900`（基线 `github/main@fb588b6e`）
- 规格：`docs/specs/SPEC-首页单一搜索窗与重复功能合并-2026-12-28.md`（`7e458a80e`）
- 隔离构建：`NEXT_DIST_DIR=.next-unified-p1` webpack `BUILD_EXIT=0`（452.63s）
- 真栈：API `192.168.1.2:18895` + Web `192.168.1.2:13525` + 自签 TLS 反代 `13526`

## 文件清单
- `01-home-1920.png` — 桌面 1920×1080 默认态：仅顶栏 1 个搜索框，正文 0 搜索框，任务胶囊顶边 `241→91px`
- `02-home-1920-dropdown.png` — 桌面 1920 下拉聚焦态：仅 1 份语法块、1 个 `React vs Vue` 芯片
- `03-home-390.png` — 移动 390×844：顶栏直接可见 1 个紧凑搜索框，0 横向溢出，胶囊顶边 `408→105px`
- `metrics-p1.json` — SSR/1920/1366/390 全部实测 DOM 指标（`visibleSearchInputCount: 1` 全视口一致）

## 校验结果
- TDD 先红后绿：`unified-search-singleton.test.ts` RED `5 failed` → GREEN `5/5 passed`
- 回归测试：10 文件 `122/122 passed`
- `check-web-overlay`：`9895/9895` 一致；`check-frontend-typecheck` 0 错；`typecheck.mjs` 6/6；`eslint` 0 错
- 视觉子代理核验：3/3 **PASS**
