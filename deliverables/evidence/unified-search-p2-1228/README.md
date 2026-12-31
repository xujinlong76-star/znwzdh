# 阶段 2 证据包 · 搜索窗/弹窗/任务直达/找站彻底合一

- 分支：`feat/search-merge-1228`
- 绑定代码 SHA：`fc6c789fd537a28792487c8a54f149e10988b882`（基于阶段 1 `0fb724998`）
- 隔离构建：`NEXT_DIST_DIR=.next-unified-p2` webpack `BUILD_EXIT=0`（587.77s）
- 真栈：API `192.168.1.2:18896` + Web `192.168.1.2:13527` + 自签 TLS 反代 `13528`

## 文件清单
- `01-p2-1920-dropdown-4tabs.png` — 桌面 1920 下拉：4 Tab（`全站检索/任务/AI 找站/找相似`）、挂载态 `name="q"`、仅 1 个快捷键钮（无 `Ctrl+K /` 撞车）、1 份语法块、1 个 `React vs Vue`
- `02-p2-1920-modal-task.png` — 桌面 1920 居中统一弹窗：5 Tab（`全站/任务/AI 找站/找相似/命令`），`任务` Tab 真实槽位识别 + 4 张核验卡 + 追问收窄
- `03-p2-390-home.png` — 移动 390×844：顶栏仅 1 个紧凑搜索框，0 横向溢出，0 正文搜索框
- `metrics-p2.json` — 全部实测 DOM 指标（`mountedInputNames: ["q"]`、`headerShortcutBtns: 1`、`ctrlKHintCount: 0`、`hasTaskResults: true`、`overflowX: 0`）

## 校验结果
- TDD：`unified-search-p2.test.ts` **6/6 passed**；14 文件回归 **164/164 passed**
- `check-web-overlay`：`9899/9899` 一致；`check-frontend-typecheck` 0 错；`typecheck.mjs` 6/6；`eslint` 0 错
- 行数棘轮（违规 `21→20`）：`similar-hub-client.tsx` 降至 `990`（移出 >1000），`search-palette-presentation.tsx` `2091→2050`，`spotlight-presentation.tsx` `1043→1029`，`navigation-content.tsx` `2694→2678`
- 视觉子代理核验：3/3 **PASS**
