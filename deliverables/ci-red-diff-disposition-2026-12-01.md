# 2026-12-01 CI 红名单差集与处置台账

> 产出：文档工程师。只读核对 + 写本文件（deliverables/），未改任何源码/门禁/测试，未 commit/push。
> **数据来源**：总管实测，取自 GitHub API 两轮 jobs 对比：
> run `46549840330`（后）vs `46541862604`（前）。本文件不新造数字，只按总管给定实测值归类。
> 六段已推提交：`3f782a84 / fb2b489b / 60769fa9 / bf90c41e / 467dfa45 / d475ab28`（github/main）。

## 一、红名单差集（两轮 jobs 对比）

| 类别 | 项 | 根因 / 背景（总管实测） | 处置工单 | 怎么算收口 |
|---|---|---|---|---|
| 同红旧债（6） | 镜像冒烟·迁移 | 已定位根因：`docker-smoke` 漏 `NAVHUB_IDENTITY_SECRET`（W228 根因，见 [runbook](../docs/CI-DOCKER-SMOKE-RUNBOOK.md)） | W231（修复中） | 工作树 `scripts/docker-smoke.mjs` 给 api/web 两侧都注 `NAVHUB_IDENTITY_SECRET`（已见 diff，待 CI `docker-smoke` job 转绿） |
| 同红旧债（6） | 跨方言 PG | 长期红 | 待总管派单 | `test-postgres` job 转绿；有 `NAVHUB_TEST_DATABASE_URL` 真跑非 skip |
| 同红旧债（6） | Playwright E2E ×2 | 两分片均红（具体归因待 QA） | 待总管派单 | 两个 E2E 分片 job 转绿，annotation 无失败用例 |
| 同红旧债（6） | 覆盖率门禁 | 长期红 | 待总管派单 | `coverage` job 转绿，`check-coverage --max-age 60` exit 0；禁止同 PR 下调阈值 |
| 同红旧债（6） | 运行时线上检查 | `seo-audit-prod`（workflow_dispatch + `vars.NAVHUB_SITE_URL`） | 待总管派单 | 配置线上 URL 后 dispatch 跑通；或明确定为非 PR 门禁、不计入放行 |
| 被修绿（3） | SQLite 分片 1-3 的 `lint:backend` | W219 删孤儿符号效果 | W219（已完成） | 三分片 `lint:backend` 步骤 exit 0，两轮 diff 确认由红转绿 |
| 新增红（1） | 前端门禁 `check-pseudo-guards` | `p3-13` 测试 C1 断言，`3f782a84` 带入 | W227（修复中） | `check-pseudo-guards` job 转绿；工作树已有 `apps/web-overlay/test/p3-13-search-result-row.test.ts` 在途修复（他人在改，本文件不碰） |
| 解掩蔽（1） | SQLite 分片 1/3 单测 + 红灯台账 | `lint:backend` 修好后露出的存量红，等 W224 纯净准数定位 | W224（进行中） | 拿到纯净基线准数后逐条定位；红灯台账 `docs/ci-red-ledger.json` 无新增未登记红项 |

## 二、口径说明

- **同红旧债**：两轮 jobs 里均红的项，非本次六段提交引入。
- **被修绿**：后轮转绿，归因 W219（lint:backend 三分片）。
- **新增红**：前轮绿、后轮红，归因 `3f782a84` 带入的 `check-pseudo-guards`（C1 断言）。
- **解掩蔽**：上游 `lint:backend` 由红转绿后，原本被跳过的后续步骤首次执行而暴露的红，不是新引入缺陷。

> 注：本台账只记录总管给定的实测差集与处置线，不补跑 GitHub API、不新造 job 名以外的数字。
> 具体每个 job 的 annotation 明细以两轮 run 页面为准。

## 三、放行关联

放行七项门禁里与本台账相关的：`typecheck`、`check:generated`、安全无回归、文档同步。
CI 红名单全清（6 旧债 + 1 新增红 + 1 解掩蔽均收口）是上线前的联合门禁条件之一，
由运维工程师在「全员发布群」核验，文档侧只负责台账与 runbook 的同步。
