# 场景包新 UI 视觉取证（2026-12-04）

- 目标页面：`/scenes` 索引、`/scenes/[id]` 详情
- 渲染来源：`apps/web` 真实组件 + 中枢 `GET /api/scenes`、`GET /api/scenes/:id` 的真实响应（抓取后固定成本地 JSON，避免本机中枢冷启动 20s+ 抖动）
- 视口：1440×900、390×844（DPR 2）
- 浏览器：本机 Chrome 143，Playwright 1.65.1，headless
- 说明：为绕开本机 Tailwind v4 全仓扫描与 Next dev 页面编译卡死，截图副本使用窄源预编译 CSS 与极简 root layout；场景页自身 DOM/组件/数据未改动。

## 截图

| 文件 | 内容 |
| --- | --- |
| 01-index-1440.png | 索引 1440：24 张卡、五类 Tab、搜索、排序 |
| 02-index-filter-ai.png | 点「AI 创作 5」后的分类底纹与 5 张卡 |
| 03-index-search-ppt.png | 搜「PPT」：全部 1 / 职场办公 1，仅「做 PPT」 |
| 04-index-search-free.png | 搜「免费」：19 个含免费方案的场景 |
| 05-index-favorites.png | 收藏「做 PPT」后出现「我的收藏 1」并只显示 1 张卡 |
| 06-index-studio.png | 「一句话生成场景包」面板展开，「生成」按钮单行 |
| 07-detail-write-novel-1440.png | 写小说详情：分类/成本/门槛 chips、3 步 × 4 站、首选推荐、贴士 |
| 08-index-390.png | 手机索引：Tab 两行、单列卡、无横向溢出 |
| 09-index-search-ppt-390.png | 手机搜「PPT」：1 张卡，Tab 计数同步 |
| 10-detail-make-drama-390.png | 做短剧详情手机首屏：6 步 24 站、贴士、首选推荐 |
| 11-favorites-cross-tab.png | A 标签页收藏后，B 标签页自动出现「我的收藏 1」 |
| 12-favorites-reset.png | 收藏 Tab 内取消最后一条，自动回到「全部 24」 |

## 自动检查（report.json）

- 索引卡数 24；Tab 计数 24 / 5 / 7 / 4 / 5 / 3
- AI 分类卡数 5
- 搜「PPT」1 张；搜「免费」19 张
- 收藏 1 张
- 生成按钮 92×36，单行（`height <= 48`）
- 写小说详情标题「写小说：全流程网站与步骤」，12 个站点
- 手机文档宽度 = 视口宽度 390，无横向溢出
- 页面异常 0；控制台仅匿名访问 `/api/me/scene-favorites` 的 401（设计内：未登录退回本机收藏）

## 本轮修复

- `apps/web-overlay/src/components/scenes/scene-actions.tsx`：生成面板输入框加 `min-w-0 flex-1`，按钮加 `shrink-0 whitespace-nowrap`。修复 1440 下输入框 `w-full` 挤压按钮、把「生成」折成「生/成」两行的问题。提交 `234fcdf62`，已推送 github/origin `main`。
