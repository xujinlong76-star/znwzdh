# 上线排期 · 目标 2026-12-19

> 拍板：用户 2026-12-05 选择「12-19 上线（推荐）」。
> 口径：每批独立提测、独立门禁；任何一批不达标只允许顺延该批，不允许整体带病上线。
> 基线：远端 main `785a16e11`（CI run 47495328535 = success）；本地 `live-sync-1204` 4 提交经 git cherry 判定与 main 等价。

## 0. 放行总闸（缺一不放行）
1. `pnpm typecheck` exit 0（5 包）
2. 本批相关测试全绿，新增测试可被变异咬红
3. `node scripts/check-generated-all.mjs` 四链绿
4. 安全门禁无回归（P0 阻断）
5. 本批触达的 API/Schema 文档已同步
6. CI 只认干净检出或真实 run id

## 1. 批次与责任

### 批 A · 快讯栏目端到端（12-05 → 12-08）
- 内容：首批 10 条入库（pending → admin approve），N7/N8 如实标注 0 条。
- 前端：首页 tab + 条目卡 + 空态；沿用「加层不替换」，主结构选择器计数不变。
- 后端：`GET /api/news` ISR 口径已落（max-age 60 / SWR 300），补 304 与身份降级断言（已在 W355 完成）。
- 存储：派生上限 500 + 90 天 TTL 已接线（W359）；重复派生按 site_id+derived_from 幂等。
- 出口：news 域测试全绿 + 首页 SSR 产物含快讯 tab + 截图。

### 批 B · 暗色独立体系（12-06 → 12-10）
- 设计：先落地 5 个组件/token（surface-layer-1/2、卡片、浮层、按钮、输入），出浅/暗双态截图。
- 前端：按清单改 `globals.css` + 组件类名，保持对比度测试绿。
- 出口：16 组对比度全 PASS + 双态截图 + 首屏预算不回退。

### 批 C · 场景导航 + 首页 IA（12-09 → 12-12）
- 场景入口已落（W352，14 断言）；补 e2e 点击到 /scenes。
- 首页 IA：运营位薄条 + 内容栏目 tab 以「加层不替换」实现，主结构选择器计数断言。
- 预算：C3 收紧 /vm 回 1,486,848 B（实测 1,485,557）。
- 出口：场景/首页断言绿 + 预算实测贴数。

### 批 D · IndexNow 与 SEO（12-10 → 12-15）
- 前置（用户）：确认站点正式地址（www/https），修 `video-harvest` 的 HTTP 301。
- 运维：修好后手工 dispatch 一次，拿到 200 与 harvest 摘要。
- 内容：IndexNow key 生成与 Secrets 配置由用户完成，我们验证 `/indexnow-key.txt` 可访问。
- 出口：video-harvest 绿 + IndexNow 提交有真实回执。

### 批 E · 全链路回归与冻结（12-15 → 12-17）
- 测试：E2E 全量 + 响应式 PR 档 + DIY E2E（当前红，需取证）。
- 性能安全：首屏预算、SSRF/注入复查、公开 API 限流。
- 文档：Release Checklist（入口/回滚/监控/SEO 提交）+ CHANGELOG。
- 12-18 冻结候选，12-19 由用户人工审批上线。

## 2. 当前挂账
- `video-harvest` HTTP 301（等站点地址）。
- `DIY Layout Playwright E2E` run 47495328802 红，匿名 API 403 待取证。
- 快讯 10 条仍 pending，需要 admin 审核通道。
- 本地分支落后 main 181 提交，后续代码工作应在 clean worktree 上基于 main 开展。

## 3. 风险
- 模型路由不稳（numes 400 / amd 301 / DeepSeek 402）：已把 Bot 钉到具体模型，仍有抖动，关键单件准备人工兜底。
- 双机并行：main 有他人会话提交，动手前先 fetch 比对。
