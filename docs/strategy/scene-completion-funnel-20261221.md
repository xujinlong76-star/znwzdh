# 场景完成漏斗事件字典（2026-12-21）

目的：读出每个场景的完成率与流失位置。此前已有进入（`scene_start`）、
步骤完成（`scene_step_done`）、出站/收藏（`scene_outbound`/`scene_favorite`），
缺「选工具」与「看对比/平替」两步，无法定位用户在选型中段停在哪里。
本切片复用既有事件通道（`POST /api/hub/events` → `events` 表 →
`sceneEventSummary` 聚合 → 管理看板场景漏斗卡），不新建表、不改生成目录。

## 四步定义

| 步 | 事件 | 何时算发生 | 携带字段 |
|---|---|---|---|
| 1 进入场景 | `scene_start` | 场景详情页挂载（同页只记一次） | `sceneId` |
| 2 选工具 | `scene_tool_select` | 在场景某一步内点击工具标题、进入工具详情 | `sceneId`、`stepIndex`、`siteId` |
| 3 看对比/平替 | `scene_compare_view` | 从场景页点击「按工具找平替与替代方案」（`code=similar`）或「平替图谱」（`code=graph`）入口 | `sceneId`、`code` |
| 4 完成发现 | `scene_outbound` / `scene_favorite` | 从场景步点击「打开网站」出站，或收藏场景 | `sceneId`、`stepIndex`、`siteId`（出站） |

完成定义：完成发现 = 有效工具发现 ETD，即出站/收藏按
身份（登录/匿名标识，缺失用会话级 `sessionId`，再缺失逐条计）× 场景 × 站点
去重后的次数；同一人同场景反复点同一工具只算一次。
`scene_step_done` 是工作流进度信号，不进完成率分子。

## 完成率与流失口径

- 完成率 = 完成发现（ETD）/ 进入场景（`scene_start` 次数），按场景与全局各一份；
  分母为 0 时为 `null`，不编造百分比。
- 每步 `rateOfStart` = 该步次数 / 进入次数；`dropFromPrev` = 1 − 该步/上一步，
  定位相邻段相对流失。四步非严格嵌套（可跳过选工具/看平替直接出站），
  `dropFromPrev` 为负表示跳步多于按序，此时以 `rateOfStart` 为主读数。
- 读取窗口默认近 7 天、封顶扫描 5000 条（`SCENE_EVENT_READ_CAP`），
  超限时 `truncated=true`，读数是窗口内样本而非全量。

## 隐私边界

只记录匿名场景、步骤与工具标识（`sceneId`/`stepIndex`/`siteId`/`code`）。
不带查询原文、用户输入、账号资料；身份沿用既有遥测口径：遥测开关关时
不带身份只计匿名数，无身份时用会话级随机 `sessionId`（关标签即失效）供去重。
服务端不落 IP 到事件表（既有通道行为，本切片未改）。

## 部署后如何读

用户验收、合入并部署后，管理看板「场景工作流漏斗」卡即显示四步计数、
四步占进入比、完成率与分场景完成率。部署前没有任何生产漏斗数据，
本文件与 PR 中的数字仅来自本地测试夹具。
