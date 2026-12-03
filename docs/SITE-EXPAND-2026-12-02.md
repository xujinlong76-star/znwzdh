# 同行扩站与图标升级（2026-12-02）

William 2026-12-02 15:15 令：「再优化网址，研究同行再添加更多优质的网址跟图标。」本轮在去重线（fix/site-dedupe-1202，5,946 站）落地后执行，证据目录 `~/workspace/verify-logs/site-expand-1202/`。

## 同行研究（11 个，ai-bot.cn 之外）

| 同行 | 规模（实读） | 候选 |
|---|---|---|
| Futurepedia | 分类页合计 4,649 | 26 |
| Future Tools | 工具库 4,671 | 26 |
| Toolify | 约 3.1 万 / 459 分类 | 29 |
| There's An AI For That | 5 万+ / 1.1 万+ 任务 | 29 |
| hao123 | 文本抓取成功 | 24 |
| 360导航 | 文本抓取成功 | 24 |
| 2345 | 官方主站抓取失败，可达同名页判为镜像/仿站，仅借分类结构 | 24 |
| AlternativeTo | 实读 165,611 应用 | 20 |
| SaaSHub | — | 20 |
| Product Hunt | — | 10 |
| G2 / Capterra（G2 Digital Markets） | — | 15 |

候选原始 247 → 候选内去重 233 → 与实况去重键重复 4 → 待核实 229。

## 核实与入选

- 每站直接 HTTP 实测（状态码 + 最终落地 URL + 标题/meta + 停放嫌疑），失败复核（curl --http2 不可用时改 Node fetch / curl 浏览器 UA / 文本抓取多通道）。
- 入选 **203**、剔除 **30**（含候选内重复 14、实况重复 4 的合并口径见证据）。剔除理由：实况已有/变体 16、改名更名 3、作弊与成人向 2、推广站 1、域名售卖 1、多次核实不可达 3、最终落地重复 2、官网暂停 1、页游推广 1。
- 知名度按既有方法论打分（Tranco/CC/Majestic/CrUX/Umbrella 合成）：203 站中 198 站有公开榜单证据，5 站 0 分 + `no_public_rank_evidence`（国家海洋环境预报中心、AgentGPT、Better Analyst、Firecamp、Flowova AI）。
- 简介自写；图标取站点自身 favicon（188 站取到并本地化，15 站取不到保留字母徽标兜底并登记）。

## 落库（阶段二）

- 快照：`data/backups/pre-site-expand-1202.db`（VACUUM INTO，sha256 `cccd50ac7cac8b9386d80a7468343eb6ff1188ac82085845a78a8888b979dc0c`，5,946 站）。回滚：停 API/Web 后 `copy /Y data\backups\pre-site-expand-1202.db data\navhub.db` 再重启。
- 新站经 `POST /api/sites/batch` 入库：203 created、0 duplicates（去重守卫全程生效）；12321 因根类目不可挂站改挂市场监管。
- 站总数 5,946 → 6,149（活跃 6,133）；navSnapshot 2322796 → 2324287+。
- popularity `.5` → `.6`（6,149 条）：回填 `id命中=5732 url命中=417 changed=203 未匹配=0`，回滚快照 `data/popularity-rollback-2026-12-02.6.json`。
- 实况纠正 7 项：Helicone → helicone.ai、微医 → weiyi.com、Microsoft To Do → todo.microsoft.com、SciSpace → scispace.com、Wox → wox.one、Roo Code → Roomote（roomote.dev）、Seko（工业传感器误归 AI 视频）→ 细分行业资讯 + 简介纠正。
- 薄弱分类补强：本地生活服务 1→6（分类页新开放）、通用搜索 2→6、美食与餐饮 2→5、专业设计软件 2→5、独立站建站 4→5、任务待办 3→5、跨境卖家 3→6。
- 健康巡检 job 已入队（limit 300，覆盖新站）。

## 图标升级（存量）

盘点：本地化 1,553、代理根 favicon 4,224、远端自定义 169。升级口径：候选 maxdim ≥64 且优于当前（代理根 favicon 或本地小图），或当前取不到且候选 ≥32，或安全 SVG 而当前 <64。结果：**升级 2,500 站**（代理→本地 2,217、远端自定义→本地 169、低清本地→高清 114；其中 SVG 475、≥128px 1,677），保持 1,518 站（现有已优于候选），未发现可用官方图标 804 站保留兜底，下载/处理失败 19 站保留现有图标。升级后本地图标站 3,594。改址 7 站图标按新址重取（Roomote/Helicone/SciSpace/Microsoft To Do/Seko 已换，Wox 新址不可达改字母兜底，微医保留同品牌图标）。对照清单 `icons/upgrades-final.json`；取不到清单 `icons/no-icon-found.json` + `icons/upgrades-dropped.json`。

## 仓库

分支 `feat/site-expand-1202`：新增 brand-icons 文件（新站 188 + 存量升级，见提交）+ `apps/api/src/popularity-data.json`（.6，6,149 条；与 #289 同路径冲突时取本分支 .6）+ 本报告。
