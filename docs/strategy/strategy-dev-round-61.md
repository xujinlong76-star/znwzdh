# 战略轮次61：解锁剩余 P0 dirty SEO 单 4 单（2026-12-18 21:28 CST）

## 实测状态（2026-12-18 21:28 CST）
- main `e99045dcb63f8a2aa6be0af4bac8f40a790278c0`（#956 合入后未前进）；open PR 170、issue 4（#844/#752/#720/#202）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www，www 首页 200，`/api/health` ok，`/api/hub/sites` 200。流量无数据源，标无。
- 并发避让：维护轮 21:28 做 /hot 空态切片；fixall 21:17 #993 已回链；20:23 批量解锁 28 单、轮次60 解锁 #884/#903 已完成。本轮文件/分支与上述零重叠。

## 深研证据（采集 2026-12-18 21:3x CST）
- 搜选 sxuan.com「国内可直连的 AI 工具清单：253 款（2026 年 11 月版）」月更，门槛=国内可用性≥4 且中文支持≥4（https://www.sxuan.com/90379.html）。
- Toolifai /cn-tools 称 31,071 款逐条实测大陆可达性、24,744 款可直连，并明示「实测可达≠功能完全不受限」（https://www.toolifai.com/cn-tools）。
- 判断（事实/推测分开）：事实=「国内直连/国内可用」簇已有同行主承接页且以数量与月更取胜；推测=我方拼数量无胜算，差异化在 #854 的少量已核验 direct + 证据范围 + 过期降级（可信度路线，与战略「核查与发现层」一致）。不宣称超越同行，流量数字无数据源不编造。

## 价值门结论
过。#854 国内直连承接页、#866 静态页 canonical、#856 内链锚文本、#915 场景导航入口均为已建成 P0 切片，仅因 main 前进 dirty 阻断用户逐单验收；解锁不新叠功能、不改代码面，收益=4 单恢复可验收状态。

## 落地切片（认领评论 7841823577）
方法：本地克隆真合并 main→各原分支，冲突仅生成物三件套，以真实生成器（gen-docs-index→gen-docs-metrics→gen-file-index 顺序）重生成且三 --check exit=0，merge commit（parents=[原 head, main]）经 Git Data API 推回原分支，force=false；推送 tree 与本地合并 tree 逐一核对一致。未合并、未关单、未强推、未直推 main。

| PR | 原 head | 新 head | mergeable | 相对 main 文件 |
|---|---|---|---|---|
| #854 /cn-direct 国内直连承接页 | `bd66895f3354` | `7bff68aec85199a4e56db9af3ccba91dd42cddc4` | True/blocked | 13 |
| #866 静态页 canonical/og:url | `983be0854247` | `5be0d54e9a24e4527c7b5e3588b63bfc79e0432d` | True/blocked | 8 |
| #856 内链锚文本与孤儿页 | `016e3c253d79` | `85f18dc6dce9585576657e1d8555ccad329d079f` | True/blocked | 11 |
| #915 /scenes 导航入口 | `d8c3ef1879ad` | `aa74345b3e6b32bdd4a29e3e2cd3f4a91e39307e` | True/blocked | 6 |

CI 初查以各 PR checks 定型为准，queued 不算通过。

## 未碰项
- #871/#864 tool-facts 双线各扩 30 条待仲裁（整合方向维持 30 条上限），本轮不解锁以免双合误导；#885 验证 meta 真冲突面待核；#861 已 mergeable。
- 已判不做项未重开。

## 八态
研究✅ 方案✅ 独立复核（tree 核对+生成器 --check）✅ 批准实施（用户 20:23 批量解锁拍板+SEO 第一优先）✅ 开发（解锁）✅ 测试（生成器三件套 --check exit=0；CI 待定型）⏳ 已创建 PR（原 4 单恢复+本报告 PR）✅ 用户验收⏳。

## 阻塞与用户项
- 逐单验收合并（含本轮 4 单）；生产基线裁决+P0-CD-0 取证回传+重部署；NAVHUB_SITE_URL 改 https://www.58q8.com；站长验证/sitemap 提交/IndexNow/GA；#752 密钥对齐；AUTH_SECRET 轮换。

## 下一轮计划
复查本轮 4 单 CI 定型与独有红；核 #885 真冲突面并解锁或登记；tool-facts 仲裁结论落地后解锁胜出单。
