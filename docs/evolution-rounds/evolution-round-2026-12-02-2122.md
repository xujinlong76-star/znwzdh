# 进化轮 2026-12-02 21:22 — 总笔记

> 轮次：21:22–21:45 CST。主任务：通义千问 href 漂移修复。分支 `fix/qianwen-href-2026-12-02`（基线 origin/main `ca028e8e8`），**未合 main、未开 PR**，合入须 William 一句话。
> 8 路并行：W1 实现、W2 线上复核、W3 main/CI、W4 教资核实、W5 站点抽查+竞品、W6 巡检就绪、W7 阿里云核实、W8 独立复审。各路笔记见同目录 `evolution-round-2026-12-02-2122-wN.md`。

## 结论先行

- **主任务完成并通过独立复审**：通义千问条目 `nav-3a7b360cd001` href 由 `https://qianwen.aliyun.com`（301 到阿里云营销页）迁至 `https://www.qianwen.com`（200、0 跳转、标题「千问-阿里 AI 助手」）。3 个提交已推远端，W8 逐字复核通过，本地 HEAD 与远端 hash 一致。
- **重要前提修正**：任务说的“改 2 个 navigation.json”在 `ca028e8e8` 上不成立——`apps/web/src/navsphere/content/navigation.json` 不在 git 里（根 `.gitignore` 的 `apps/web/*` 排除，属 vendor 生成物）；唯一可提交事实源是 overlay 那一份，W1 已逐字节同步生成镜像。不存在漏改。
- **真 DNS 巡检首轮失败**：12-02 18:54 轮次因 DNS 金丝雀自检超时整轮作废，broken 仍 259（259/259 含 198.18 误判特征），回落尚未开始；下一轮 12-03 18:54 就绪，但金丝雀 5 秒超时且无备用解析器，再失败就再等 24 小时。
- **教资 12-06 16:00 属实**：北京官方公告有原文，六省市日期窗口统一，零反证；时刻缺第二省佐证，入表方案已备好留待下轮。
- **阿里云不建议改 href**：302 到国际站属实，但中文浏览器实际落到中文页，建议保持 href + 改文案提示。
- **线上总体正常**：:3000 目击一次约 5 分钟中断后自恢复；/exam 正常，广东自考 12-04/12-05 死线无滞留；main CI 仍红，真失败只剩 bundle 预算超 3 KB。

## 8 路结果表

| 路 | 结论 | 关键证据 |
|---|---|---|
| W1 实现 | 完成，已推远端 | 3 提交 `d5f83f68` / `fc72c4da` / `2df8f654`；diff 3 文件 +8/−3；定向测试 131/131 全绿；curl 新 href 200、0 跳转 |
| W2 线上复核 | 总体正常，1 次中断 | /api/health 3 次 200；站点 397；:3000 21:26–21:30 连接被拒约 5 分钟后自恢复；广东自考两死线绿点正常 |
| W3 main/CI | main 尖端未变，CI 仍红 | 尖端仍 `ca028e8e8`；真失败仅 bundle 预算 1455 KB > 1452 KB；新增 PR #295/#296/#297 全 OPEN |
| W4 教资核实 | 12-06 16:00 属实，时刻缺第二省佐证 | 北京公告原文；六省市日期窗口统一；入表方案已给（拟议 key `jiaoshi-zige-mianshi-2026-12`） |
| W5 抽查+竞品 | 真死链 0；LeetCode 升级为存活 | 12 站抽查；LeetCode 403 系 Cloudflare 拦 curl，文本抓取见真实首页；slug 系统性命名问题 3 处；侧栏仍渲染 0 站大类 |
| W6 巡检就绪 | 首轮失败，broken 未回落 | 金丝雀超时整轮作废；broken 259 不变；下一轮 12-03 18:54 就绪但有单点失败风险 |
| W7 阿里云核实 | 不改 href，改文案 | 浏览器 UA 稳定 302；中文 Accept-Language 落中文页；中国出口视角未实测 |
| W8 独立复审 | 通过 ✅ | diff 逐字复核；远端 hash 与本地一致；独立重跑 177/177 通过；未发现问题 |

## 实施与验证证据

- 分支：`fix/qianwen-href-2026-12-02`，worktree `~/workspace/znwzdh-evolve-1202-2122-round`，基线 `ca028e8e8`。
- 提交（均 `NAVHUB_SKIP_PRECOMMIT=1`，原因写进提交信息）：
  - `d5f83f68a` fix(nav)：overlay navigation.json `nav-3a7b360cd001` href/icon 迁至 `www.qianwen.com`（2 行）
  - `fc72c4daa` fix(pricing)：`packages/core/src/pricing-overrides.json` 新增 `qianwen.com` 键（freemium，旧键保留，+5 行；W8 独立核实必要性：`pricingOverrideKey()` 去 `www.` 前缀，不加新键则迁移后覆盖查不到）
  - `2df8f6541` test(overlay)：`site-favicon-iconbatch2a.test.ts:33` URL 跟随新 href（1 行）
  - 附注提交：本总笔记 + 8 路笔记复制到 `docs/evolution-rounds/` 同分支推送（见提交记录）。
- 测试：W1 定向 131/131 全绿（pricing 15/15、overlay 6 文件 116/116）；navsphere 与 core `tsc --noEmit` 0 错；W8 独立重跑 10 文件 177/177 全绿，`check-web-overlay.mjs` 2315 文件一致。
- curl（Chrome UA）：新 `https://www.qianwen.com` → 200、0 跳转、48,318 B、标题「千问-阿里 AI 助手」；旧址仍 301 → `www.aliyun.com/benefit`。
- 图标：新 href 经 `resolveSiteThumbnail`/`resolveSiteIcon` 解析到本地 `/brand-icons/qwen.svg`（单元级证实）；新旧 favicon.ico 均 404，不依赖远端。
- 测试区分（更新 vs 保留）：仅 2a 图标表跟随新 href；其余断言旧 href 的测试均为解析器兼容用例（旧 URL 作输入）或双断言，合理保留；`LOCAL_LOGO_MAP` 三个 qianwen 键齐全，未误删；`seed-data.json` 未动。

## 已知局限

- 未做真机/浏览器渲染复核（无浏览器；未跑 E2E，:3200 端口对未起开发服务器）；未跑全仓 tsc，只跑了 navsphere 与 core 两包。
- 线上 :3000 生效依赖合入 main 后的既有同步/中枢快照链路，本轮未验证（不碰守护服务）。
- 新 icon URL `https://www.qianwen.com/favicon.ico` 实测 404（旧 icon 同样 404，非回归；运行时走本地 SVG）。
- W2：broken 当前值查不到（健康端点不含统计，首页快照是旧 DNS 结果）；W6：金丝雀 3 次尝试的各自精确时间戳拿不到。
- W7：中国出口/中国 DNS 视角未实测（1.1.1.1、223.5.5.5、114.114.114.114 全部超时），境内是否同样 302 是推断非定论。
- W5：LeetCode 等 4 站（LeetCode、Uiverse、Pixabay、微医）仍需浏览器一次实访确认；空分类壳浏览器视觉确认待补。
- 轮次中途遇整机重启（约 21:25，`/etc` 单元一度全失），守护已恢复，:3000/:8787 均 200。

## 下一轮候选 Top 3

1. **教资面试准考证打印入 PEAK 表**（W4 方案现成）：截止 2026-12-06 16:00，拟议节点 key `jiaoshi-zige-mianshi-2026-12`，实施轮先查表内既有命名核对；备注“12-05 开考者实际最晚 12-04 打印”。另：考研打印要点 12-09 deadline 最紧（W5 C6）。
2. **巡检金丝雀单点失败加固**（W6）：金丝雀 5 秒超时且无备用解析器，失败即整轮作废再等 24 小时；下轮研究加备用解析器/放宽重试的可行方案（只研究，改动须另行评估）。
3. **导航入口过滤 0 站大类**（W5 C1 精化版）：桌面侧栏与移动端快捷轨仍渲染 0 站大类为可点入口，点后无对应区块；主内容区已过滤，只需补入口侧过滤。
