# W225 · CI 真实 run 核验 + W128 收口欠账台账（2026-12-01）

> 产出：运维工程师。**只读核对 + 仅写本 deliverables 台账**；未 push / merge / 改线上配置 / 执行生产发布 / 改源码 / 碰 DS Bot 平台文件。
> 远端：**github**（不是 origin，origin 是本地陈旧镜像）。本地 HEAD 与 github/main 同为 d475ab28。

## 1. CI 真实 run 核验

命令与输出：

```
$ git rev-parse HEAD
d475ab286e51f5a0af58be31f657b0731c092ebb
$ git ls-remote github refs/heads/main
d475ab286e51f5a0af58be31f657b0731c092ebb  refs/heads/main   [EXIT=0]
# 本地 HEAD == github/main，确认。

$ gh --version   /   gh run list --repo xujinlong76-star/znwzdh
NOT FOUND（gh CLI 本机不存在，CommandNotFoundException）
# 降级用 GitHub REST API（web_fetch 匿名可读）取等价数据。

$ web_fetch https://api.github.com/repos/xujinlong76-star/znwzdh/actions/workflows/ci.yml/runs?head_sha=d475ab286e51f5a0af58be31f657b0731c092ebb
HTTP 200 → total_count=1：
  id=46549840330  name=CI  event=push  head_sha=d475ab286e51...  status=completed
  conclusion=**failure**  run_number=2001  created_at=2026-12-01T01:00:28Z  updated_at=2026-12-01T01:30:54Z
  html_url=https://github.com/xujinlong76-star/znwzdh/actions/runs/46549840330
  head_commit.message="perf(tooling): 新增 perf:api 基准探针，补页面级端点全扫结论"
```

**结论：CI 已触发，但未绿（failure）。** run id 46549840330，URL 见上。

jobs 明细取数受限（如实说明，不用推测填空）：

```
$ web_fetch .../actions/runs/46549840330/jobs?per_page=100
HTTP 403 → "API rate limit exceeded for 104.28.166.48"
$ node scripts/ci-status.mjs --json（NAVHUB_GIT_REMOTE 设为完整 URL）
EXIT=2 → ❌ GitHub API 403 rate limit exceeded（未鉴权 60 次/小时）
$ ego_navigate 打开 run 页面
Tool disabled for this Bot by current plugin configuration（浏览器工具被禁）
```

⇒ 逐 job 红名单**本轮拿不到**，卡在匿名 API 限流 + 浏览器工具禁用，无 GITHUB_TOKEN（不贴凭据、不申请）。run 级结论（failure）是真实 run 实测，非推测。

等价「干净检出本地验证」方案（不依赖 GitHub API，团队红线认可的替代）：

```
git worktree add --detach <tmp> HEAD
cd <tmp> && node scripts/typecheck.mjs && node scripts/check-gates-registry.mjs \
  && node scripts/check-ci-gate.mjs && node scripts/gen-docs-index.mjs --check \
  && node scripts/gen-docs-metrics.mjs --check
# 本轮未执行（只读边界），给出命令供总管裁定。
```

## 2. W128 收口欠账台账（两栏）

核对基准：今日实际推送 **7 笔**（总管背景说五段，git log 显示 d475ab28 之前还有 3f782a84/fb2b489b/60769fa9/bf90c41e/467dfa45），全部在 github/main。
`git log -10 --format='%h %ad %s' --date=iso-strict` 实证：d475ab28 / 467dfa45 / bf90c41e / 60769fa9 / fb2b489b / 3f782a84 / 999ecaaf / 49fb999f / 592004a2 / d519ee7e。

### A. 已随提交完成

| 项 | 证据（命令 + exit + commit） | 状态 |
|---|---|---|
| schema-migrations.ts 与 events-null-site-idempotency.ts 强制同提交（W128 依赖闭包） | `git show --stat fb2b489b` 同批含 `packages/store/src/migrations/schema-migrations.ts` \|11、`events-null-site-idempotency.ts` \|84、`event-null-site-idempotency.test.ts` \|122、`pg-null-site-idempotency.e2e.test.ts` \|86、`scripts/run-pg-suite.mjs` \|1；`node scripts/check-commit-closure.mjs -- schema-migrations.ts events-replay.ts events-null-site-idempotency.ts` → EXIT 0「✓ 闭包完整：3 文件，未发现缺口」 | 已完成@fb2b489b |
| events-replay.ts 入库 | `git ls-files packages/store/src/migrations/` 含 events-replay.ts；最近提交 `git log -1` → c1e370a6（wip 快照） | 已完成@c1e370a6 |
| 伪守卫 / 注释常量门禁通电 + palette 基线收紧 | 60769fa9（chore(gates)）；本轮 `node scripts/check-gates-registry.mjs` EXIT 0（16/2+10/15 作业）、`node scripts/check-ci-gate.mjs` EXIT 0 | 已完成@60769fa9 |
| 搜索卡一键收藏 + 首访埋点 + 触达 2 处修复 | 3f782a84（feat(ux)）；bf90c41e（test(e2e) 3 用例 × 3 project） | 已完成@3f782a84 / bf90c41e |
| 早会交付（契约回写 + 元规则 + 站点补厚 + 零引用台账） | 467dfa45（docs） | 已完成@467dfa45 |
| perf:api 基准探针 + 页面级端点全扫 | d475ab28：`git show --stat` 4 files 291+/1−（scripts/perf/api-bench.mjs .test.mjs、package.json +perf:api、性能报告） | 已完成@d475ab28 |
| 标签云 / 搜索相关推荐查询形状重写 + 真机 A/B 口径 | 49fb999f + 999ecaaf（W210 台账已登记段 A/B） | 已完成@49fb999f / 999ecaaf |
| docs 索引重出（docs 新增 .md 登记） | `node scripts/gen-docs-index.mjs --check` EXIT 0「docs 下 146 份 .md 全部已登记；scripts 55 个 check-*.mjs」 | 已完成@d519ee7e + 后续随段 |
| W128 八段测试期望 35→37 同步 | 60769fa9（含 W220 的 4 文件期望同步）；`npx vitest run` 四组 130 passed（W220 实测） | 已完成@60769fa9 |

### B. 仍欠

| 项 | 证据 | 原因 / 归属 |
|---|---|---|
| **CI 真绿** | run 46549840330 conclusion=failure（web_fetch HTTP 200 实测）；逐 job 红名单本轮拿不到（API 403 限流 + 浏览器工具禁用） | 欠：发布门禁未绿；需 GITHUB_TOKEN 或等限流恢复后 `gh run view 46549840330` 定位失败作业；本次不申请凭据 |
| metrics 基线新鲜度 | `gen-docs-metrics --check` EXIT 0 但提示规模增长：testFiles 2013→2023、docsMd 129→146、scripts.files 265→272、lines 63138→64139 等 8 项；`generatedAt` 仍 2026-11-29T14:56Z | 欠：基线落后 2 天（只提示不判红）；按 W210 方案随下一批 docs 提交重出，刷新前确认工作树干净 |
| 主工作树他人在途（只登记不碰） | `git status --short`：M `apps/web/src/components/navigation-content.tsx`（md→lg×3）、M `package.json`（+ui:sim）、?? `deliverables/ui-sim-2026-12-01/`、?? `deliverables/ui-simulation-2026-12-01.md`、?? `scripts/ui-sim.mjs`、?? `undefined/` | 欠：不属于本单，归属并行会话；方向=UI 模拟器相关，不碰 |
| 逐 job 红名单 | `web_fetch .../jobs` HTTP 403 rate limit；`ci-status.mjs --json` EXIT=2 同因；浏览器工具 disabled | 欠：待凭据/限流恢复；本轮如实报「拿不到」 |

## 3. 边界声明

- 未 push / 未 merge / 未改线上环境变量 / 未执行生产发布；
- 未改任何源码，未碰 DS Bot 平台文件（state.json 等）；
- 主工作树 6 项他人在途只登记归属与方向（§2-B），未触碰；
- 仅写入本 deliverables 台账。
