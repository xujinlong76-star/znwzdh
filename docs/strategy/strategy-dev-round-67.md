# 战略轮次67（2026-12-19 03:28 CST）#872 origin 守卫解锁 + 门禁接线红根因修复

## 实测状态（03:28–03:40 CST）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 194、issue 4（#844/#752/#720/#202）。
- CI：queued run 171、in_progress 6；3 台 Linux runner offline、仅 Windows online。queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813913B/TTFB 1.56s，/api/health ok，/api/hub/sites 200。流量无数据源，标无。
- 认领评论 7851178481（#844）。

## 切片与价值门
接 fixall 03:17 仲裁（#830 vs #872：保留 #872 为生产 origin 守卫唯一载体，定型后关 #830 等用户拍板）。本轮不新叠功能 PR，把 #872 分支 `fix/origin-guard-rework-20261217` 同步当前 main 解 dirty，并查其门禁接线红根因。价值：origin 守卫是 canonical/sitemap/OG 规范域名（www.58q8.com）不被内网/localhost 配置污染的收录回路前置件；#872 守卫完整度（WHATWG 规范化 + IANA 特殊用途段 + fail-closed）明显高于 #830 窄版。

## 门禁接线红根因（事实，本地实测）
- #872 改了 `.github/workflows/ci.yml`（+4 行，high 路径），而 ci.yml 是迁移源码闭包 manifest 的 guardFiles 之一；manifest 中 ci.yml 哈希未同步，`check-generated-consistency.mjs` 报 manifest 漂移——门禁接线红由此而来，非生成物三件套问题。
- 对照：干净 main worktree 一致性检查 exit 0（24 依赖文件 / 38 条迁移）；#872 分支合并 main 后 exit 1，仅 manifest 一项漂移。
- 修复：按脚本指引 `--write-migration-manifest` 重生成，diff 仅 ci.yml 一行哈希；重跑一致性 exit 0。
- E2E 分片 4/4 红未在本轮复现判定，待 runner 恢复后 CI 复核，不冒充通过。

## 本轮改动（随 #872 原分支推送，force=false，未合并等用户逐单验收）
- 合并 main df7c95e4：冲突仅生成物三件套，真重生成后三 --check 全过、一致性 exit 0。
- `packages/store/migration-source-manifest.json` ci.yml guard 哈希同步。
- 本报告 docs/strategy/strategy-dev-round-67.md + 生成物三件套随报告重生成。
- 验证：origin-headers 定向测试本地实跑 180/180 通过（exit 0，临时同步 apps/web 镜像后还原、镜像未入提交）。

## 同行深研（采集 2026-12-19 03:30 CST，只学方法不抄内容）
- 同行：AI工具网（aigongjuwang.cn）。国内直连簇有独立主页面 /cn（口径定义 + 核实记录 + 分组截断导流分类页，境内服务器真实探测、明示「连通≠能用」与快照保质期）；免费簇 /free 独立页但商用只是提示语、无免费额度商用主页面；平替簇无独立页，对比靠博客长文，场景靠分类页兼任。流量无官方数据、第三方估算亦缺失，标缺失，不宣称超越。robots/sitemap/canonical 原文未取到，标缺失不推断。
- 启示：我方 P0 五簇独立承接页 + tool-facts 核验日期口径与同行 /cn 方法同向且覆盖更全（平替/对比/场景独立页同行缺席）；词簇主页面短语义路径 + 口径/核实日期前置可借鉴。
- Google 官方口径（Search Central canonical 指南）：信号强度重定向 > rel=canonical > sitemap 收录，不要用 robots.txt 做 canonical 化，内链一致指向自认 canonical。我方 www 四信号同向（apex 301、canonical 自指 www、sitemap 只列 www、内链全 www）与之一致，origin 守卫正是防配置层把 canonical 指错域名的前置件。

## 八态
研究/方案/开发/测试完成（本地定向）；独立复核未完成；PR #872 更新待 CI 定型与用户验收；部署/收录读数未完成。#830 关闭等用户拍板，本轮不关单、不合并。

## 用户项（不变）
1. open PR 逐单验收（clean 全绿 #989/#987 先行；#872 定型后验收、#830 关闭拍板）。
2. 3 台 Linux runner 恢复（CI 队列 queued 171 的主瓶颈之一）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；NAVHUB_SITE_URL 改 https://www.58q8.com；站长验证 + sitemap 提交、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：先读 #844 最新认领防重复；复核 #872 新 head checks 与 runner 状态，定型则更新验收清单，未定型则继续重复单仲裁或储备解锁（#925→#924→#883→#901，动手前先认领）。
