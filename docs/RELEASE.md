# 发布与版本约定（现行）

> 目的：结束「线上跑的是哪一版、出问题回滚到哪一版、这一版改了什么」无锚点的状态。
> 本文件只定**约定与检查**；打 Tag / 建 Release / 部署本身须维护者（用户）拍板后执行，
> 任何自动化不得自行打 Tag 或部署。

## 1. 语义化版本约定

- 版本号单一事实源：根目录 `package.json` 的 `version` 字段；Tag 名为 `v<version>`
  （如 `v0.1.0`），不用日期 Tag，避免与版本号双轨。
- 遵循 SemVer 2.0.0。当前处于 `0.y.z` 阶段：`y` 递增 = 有不兼容或成批功能变化，
  `z` 递增 = 向后兼容的修复；`1.0.0` 留给首次对外承诺兼容性的发布。
- 预发布用后缀：`0.2.0-rc.1`（先跑一轮验证再转正）。预发布 Tag 不得覆盖正式 Tag。
- 每次发布必须能回答三件事并留痕：基线 commit SHA、CHANGELOG 对应节、部署时间与
  操作人。回滚锚点 = 上一个正式 Tag；没有上一个 Tag 时回滚锚点 = 发布前记录的
  main SHA（写进 Release 说明）。

## 2. CHANGELOG 约定

- 格式 Keep a Changelog：顶部恒有 `## [未发布]`（含 新增/变更/修复/移除/安全
  空节占位），其下按版本倒序 `## [x.y.z] - YYYY-MM-DD`。
- 未打 Tag 的版本节标注「待发布（Tag 待维护者拍板）」，不得写成已发布日期。
- 每条须附可复核证据：PR 号 / 文件路径 / 测试文件名。未验证的改动不写进来。
- 合入用户可见变化（功能、修复、安全、移除）时，同一 PR 内把条目加进 `[未发布]`；
  纯内部重构可只记 PR 号一行。

## 3. 发布检查（发布前必跑）

```bash
node scripts/release-check.mjs            # 版本/CHANGELOG/迁移清单/生成物漂移
node scripts/release-check.mjs --json     # 机器可读输出
node scripts/release-check.mjs --build    # 额外跑 pnpm build（慢，发布机上跑）
```

检查项（任一失败退出码 1，不许带病发布）：

1. `package.json` version 是合法 SemVer；
2. `CHANGELOG.md` 含 `[未发布]` 节与当前 version 节；
3. `docs/RELEASE.md` 与 `docs/releases/v<version>-draft.md`（或正式说明）存在；
4. 迁移清单：列出 `packages/store` 迁移文件计数与最新迁移名，提醒核对
   「部署即自动执行的迁移」清单（含删表类迁移必须先有数据处置拍板）；
5. 生成物漂移：`gen-file-index --check`、`gen-docs-index --check`、
   `gen-docs-metrics --check` 三项全过；
6. `--build` 时构建成功。

## 4. 发布步骤（拍板后按序执行）

1. 确认 main CI 全绿，跑 §3 发布检查全过；
2. CHANGELOG：`[未发布]` 内容结转进 `## [<version>] - <发布日>`，重建空的
   `[未发布]` 节；同步 `docs/releases/v<version>-draft.md` 为正式说明；
3. 部署前备份（见 `docs/BACKUP-RUNBOOK.md`），记录备份文件与校验结果；
4. 打附注 Tag `v<version>`（注明基线 SHA 与 CHANGELOG 版本），建 GitHub Release，
   正文 = CHANGELOG 该节 + 部署清单 + 回滚锚点；
5. 部署后验收：`node scripts/health-probe.mjs --url https://www.58q8.com/api/health --expect-build-sha <本次部署的 main SHA>`
   通过（同时确认线上实际构建 SHA 与发布基线一致）+ 首页/搜索/详情抽查；把 Release URL、Tag SHA、部署时间回填进
   `docs/releases/v<version>-draft.md` 的执行记录节；
6. 验收失败：按回滚锚点回滚，先恢复服务再复盘，不在故障中改版本号。

## 5. 当前状态（2026-12-14）

- 版本 `0.1.0`，尚无 Tag / Release；一键材料见
  [`releases/v0.1.0-draft.md`](releases/v0.1.0-draft.md)。
- 部署前置阻塞（不在本文件解决）：`news_items` drop 迁移随部署自动执行，
  须维护者先拍板导出存档或接受删表。
