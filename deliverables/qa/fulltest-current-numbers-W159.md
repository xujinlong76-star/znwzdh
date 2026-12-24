# 全量测试当前数字（W159）

时间：2026-11-30 13:42:55 起跑，Duration 2108.60s（约 35 分钟）。HEAD=d8bf8eaf，工作树约 58 项在途。

## 命令原文 + exit code
```
cd C:\Users\88\Desktop\web\源码镜像
pnpm test > %TEMP%\w159-fulltest.log 2>&1
FULLTEST_EXIT=1
```
（`pnpm test` 实际执行 `vitest run --reporter=default --reporter=./scripts/vitest-github-reporter.mjs`）

## 统计行原文
```
Test Files  2 failed | 1249 passed | 2 skipped (1253)
Tests  1 failed | 15704 passed | 35 skipped | 4 todo (15744)
Start at  13:42:55
Duration  2108.60s (tests 54%, import 42%, transform 2%, worker 1%)
```

## 失败清单（2 个文件 / 1 条测试失败）
1. `scripts/check-pseudo-guards.test.mjs` — `Error: No test suite found in file ...`
   原因：该文件我用 node:test（import from "node:test"）写的，vitest 收集器不认，全量跑判红。
   已修（本工作项内）：改写为 vitest 的 describe/it/expect。复验：
   ```
   npx vitest run scripts/check-pseudo-guards.test.mjs --reporter=default --no-color
   PGTEST_EXIT=0
   Test Files  1 passed (1)
   Tests  13 passed (13)
   ```
2. `scripts/check-bundle-budget.test.ts > check-bundle-budget：--raise --from 吃 CI 的账 > 参数与输入卫生：读不到 / 坏 JSON / 不是报告 / 给 --report / 空值 / 缺 reason，全部退出码 2`
   `Error: Test timed out in 30000ms.`（该用例本次 30884ms，超 30s 上限 884ms）。
   该文件 `git status --porcelain` 为空（未被本工作项改动）。隔离复跑全绿：
   ```
   npx vitest run scripts/check-bundle-budget.test.ts --reporter=default --no-color
   BUNDLE_EXIT=0
   Test Files  1 passed (1)
   Tests  37 passed (37)
   ```
   定性：全量并发下的负载型超时（flaky），非功能回归；但**全量数字当前仍是 2 failed**，放行前须重跑确认或由总管裁决是否按 flaky 处理。禁止 skip 这条用例凑绿。

## 结论
- 全量当前数字：**15704 passed / 1 failed / 35 skipped / 4 todo（15744 总数）**。
- 我引入的 1 条失败已修（node:test → vitest），修复后单文件 13 passed。
- 另 1 条为既有测试在全量负载下的 30s 超时，单跑 37 passed；未 skip、未改断言。
- 放行门禁「全量测试当前数字」项：未全绿，须在全量复跑中确认两条失败均已消除后再放行。
