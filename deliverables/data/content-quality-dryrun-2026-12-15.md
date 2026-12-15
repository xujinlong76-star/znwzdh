# 内容质量治理 · 阶段3d 清理/合并 dry-run 清单（2026-12-15）

> 只读产出，未写库、未提交。数据源：data/navhub.db（SQLite 只读，在线站点 6677）。
> 合并判据（可复算）：source 权重 curated-2026=6 / navsphere=5 / seed=4 / import=3 / plugin:*=1；health_ok=1 +3；status=active +2；apex 域 +2、www 子域 +1；根路径 +1。总分最高者建议保留，其余标 alias。
> 跨注册域同名（apex 不同）一律标「需人工核」，不自动合并——防把仿冒域/同名异站并到一起。

## ① 同名重复合并候选：29 组 / 58 条

归一化规则：trim + 小写 + 多空格压一。其中「同名(含空白差异)」25 组、「大小写/空格归一化」4 组，与产品 W430 分级 29 组/58 条一致。

| # | 归一化键 | 类型 | title | url | source | 建议 | 分数 | 判据摘要 |
|---|---|---|---|---|---|---|---|---|
| 1 | 360智脑 | 同名(含空白差异) | 360智脑 | https://ai.360.com/ | navsphere | **保留** | 11 | 最高分；健康；source=navsphere；子域 |
| 1 | 360智脑 | 同名(含空白差异) | 360智脑 | https://ai.360.cn | 同行扩站三轮（优设AI导航） | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 2 | 沪江网校 | 同名(含空白差异) | 沪江网校 | https://www.hujiang.com/ | plugin:edu-learning | **保留** | 8 | 最高分；健康；source=plugin:edu-learning；子域 |
| 2 | 沪江网校 | 同名(含空白差异) | 沪江网校 | https://class.hujiang.com | 同行扩站三轮（360导航） | alias 合并 | 8 | 同站异域/子域，降为 alias |
| 3 | 雷速体育 | 同名(含空白差异) | 雷速体育 | https://www.leisu.com/ | plugin:media-entertainment | **保留** | 8 | 最高分；健康；source=plugin:media-entertainment；子域 |
| 3 | 雷速体育 | 同名(含空白差异) | 雷速体育 | https://live.leisu.com | 同行扩站三轮（114啦） | alias 合并 | 5 | 同站异域/子域，降为 alias |
| 4 | 书生大模型 | 同名(含空白差异) | 书生大模型 | https://intern-ai.org.cn/ | navsphere | **保留** | 8 | 最高分；未健康；source=navsphere；子域 |
| 4 | 书生大模型 | 同名(含空白差异) | 书生大模型 | https://internlm.intern-ai.org.cn/ | navsphere | alias 合并 | 8 | 同站异域/子域，降为 alias |
| 5 | 伊对 | 同名(含空白差异) | 伊对 | https://www.yidui.net | navsphere | **保留** | 9 | 最高分；未健康；source=navsphere；子域 |
| 5 | 伊对 | 同名(含空白差异) | 伊对 | https://www.yidui.com/ | plugin:cn-daily-navigation | 需人工核 | 5 | 跨注册域，需人工核真身 |
| 6 | 中国银联 | 同名(含空白差异) | 中国银联 | https://www.unionpay.com/ | plugin:cn-daily-navigation | **保留** | 8 | 最高分；健康；source=plugin:cn-daily-navigation；子域 |
| 6 | 中国银联 | 同名(含空白差异) | 中国银联 | https://cn.unionpay.com | 同行扩站三轮（2345网址导航） | alias 合并 | 5 | 同站异域/子域，降为 alias |
| 7 | 中央气象台 | 同名(含空白差异) | 中央气象台 | https://www.nmc.cn/ | plugin:cn-daily-navigation | **保留** | 8 | 最高分；健康；source=plugin:cn-daily-navigation；子域 |
| 7 | 中央气象台 | 同名(含空白差异) | 中央气象台 | https://www.nmc.gov.cn | 同行扩站三轮（2345网址导航） | 需人工核 | 5 | 跨注册域，需人工核真身 |
| 8 | anishort | 同名(含空白差异) | AniShort | https://anishort.com/ | navsphere | **保留** | 10 | 最高分；未健康；source=navsphere；apex 域 |
| 8 | anishort | 同名(含空白差异) | AniShort | https://app.anishort.cn | 同行扩站三轮（AIGC导航） | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 9 | bloom | 大小写/空格归一化 | BLOOM | https://huggingface.co/bigscience/bloom | navsphere | **保留** | 12 | 最高分；健康；source=navsphere；apex 域 |
| 9 | bloom | 大小写/空格归一化 | Bloom | https://getbloom.cloud/ | navsphere | 需人工核 | 10 | 跨注册域，需人工核真身 |
| 10 | coze | 同名(含空白差异) | Coze | https://www.coze.cn | navsphere | **保留** | 12 | 最高分；健康；source=navsphere；子域 |
| 10 | coze | 同名(含空白差异) | Coze | https://www.coze.com/ | plugin:ai-tools-arsenal | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 11 | draw.io | 大小写/空格归一化 | draw.io | https://www.drawio.com | import | **保留** | 10 | 最高分；健康；source=import；子域 |
| 11 | draw.io | 大小写/空格归一化 | Draw.io | https://app.diagrams.net | navsphere | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 12 | fastgpt | 同名(含空白差异) | FastGPT | https://fastgpt.io/ | navsphere | **保留** | 13 | 最高分；健康；source=navsphere；apex 域 |
| 12 | fastgpt | 同名(含空白差异) | FastGPT | https://cloud.fastgpt.cn | 同行扩站三轮（HaiAi123） | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 13 | helm | 大小写/空格归一化 | Helm | https://helm.sh/ | plugin:backend-cloud-arsenal | **保留** | 9 | 最高分；健康；source=plugin:backend-cloud-arsenal；apex 域 |
| 13 | helm | 大小写/空格归一化 | HELM | https://crfm.stanford.edu/helm/ | plugin:ai-tools-arsenal | 需人工核 | 6 | 跨注册域，需人工核真身 |
| 14 | ltx studio | 同名(含空白差异) | LTX Studio | https://ltx.studio | 同行扩站三轮（TAAFT） | **保留** | 7 | 最高分；未健康；source=同行扩站三轮（TAAFT）；apex 域 |
| 14 | ltx studio | 同名(含空白差异) | LTX Studio | https://ltx.io/studio | navsphere | 需人工核 | 7 | 跨注册域，需人工核真身 |
| 15 | motion | 同名(含空白差异) | Motion | https://www.usemotion.com | import | **保留** | 10 | 最高分；健康；source=import；子域 |
| 15 | motion | 同名(含空白差异) | Motion | https://motion.dev/ | plugin:front-end-arsenal | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 16 | naturalreader | 同名(含空白差异) | NaturalReader | https://www.naturalreaders.com | navsphere | **保留** | 9 | 最高分；未健康；source=navsphere；子域 |
| 16 | naturalreader | 同名(含空白差异) | NaturalReader | https://www.naturalreader.com | 同行扩站三轮（Toolify） | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 17 | neon | 同名(含空白差异) | Neon | https://neon.tech/ | plugin:seed-dev-efficiency | **保留** | 9 | 最高分；健康；source=plugin:seed-dev-efficiency；apex 域 |
| 17 | neon | 同名(含空白差异) | Neon | https://neon.com | 同行扩站三轮（free-for.dev） | 需人工核 | 7 | 跨注册域，需人工核真身 |
| 18 | nightcafe | 同名(含空白差异) | NightCafe | https://nightcafe.studio/ | navsphere | **保留** | 10 | 最高分；未健康；source=navsphere；apex 域 |
| 18 | nightcafe | 同名(含空白差异) | NightCafe | https://creator.nightcafe.studio | 同行扩站三轮（优设AI导航） | alias 合并 | 5 | 同站异域/子域，降为 alias |
| 19 | pixtv | 同名(含空白差异) | PixTV | https://www.pixtv.ai/ | navsphere | **保留** | 9 | 最高分；未健康；source=navsphere；子域 |
| 19 | pixtv | 同名(含空白差异) | PixTV | https://www.pixtv.art | 同行扩站三轮（AIGC导航） | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 20 | playground ai | 同名(含空白差异) | Playground AI | https://playground.com | 同行扩站三轮（Futurepedia） | **保留** | 10 | 最高分；健康；source=同行扩站三轮（Futurepedia）；apex 域 |
| 20 | playground ai | 同名(含空白差异) | Playground AI | https://playgroundai.com/ | navsphere | 需人工核 | 8 | 跨注册域，需人工核真身 |
| 21 | prodigy | 同名(含空白差异) | Prodigy | https://prodi.gy/ | plugin:ai-tools-arsenal | **保留** | 9 | 最高分；健康；source=plugin:ai-tools-arsenal；apex 域 |
| 21 | prodigy | 同名(含空白差异) | Prodigy | https://www.prodigygame.com | 同行扩站三轮（Symbaloo） | 需人工核 | 6 | 跨注册域，需人工核真身 |
| 22 | railway | 同名(含空白差异) | Railway | https://railway.com | 同行扩站三轮（free-for.dev） | **保留** | 10 | 最高分；健康；source=同行扩站三轮（free-for.dev）；apex 域 |
| 22 | railway | 同名(含空白差异) | Railway | https://railway.app/ | plugin:backend-cloud-arsenal | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 23 | shortcut | 同名(含空白差异) | Shortcut | https://shortcut.ai/ | navsphere | **保留** | 10 | 最高分；未健康；source=navsphere；apex 域 |
| 23 | shortcut | 同名(含空白差异) | Shortcut | https://shortcut.com/ | plugin:office-collaboration | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 24 | trae | 同名(含空白差异) | Trae | https://www.trae.ai/ | plugin:ai-agentic-coding | **保留** | 8 | 最高分；健康；source=plugin:ai-agentic-coding；子域 |
| 24 | trae | 同名(含空白差异) | Trae | https://www.trae.cn | navsphere | 需人工核 | 7 | 跨注册域，需人工核真身 |
| 25 | typora | 同名(含空白差异) | Typora | https://typora.io/ | plugin:seed-dev-efficiency | **保留** | 9 | 最高分；健康；source=plugin:seed-dev-efficiency；apex 域 |
| 25 | typora | 同名(含空白差异) | Typora | https://typoraio.cn/ | plugin:creator-ops-arsenal | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 26 | updream | 同名(含空白差异) | updream | https://www.updream.cn | 同行扩站三轮（HaiAi123） | **保留** | 9 | 最高分；健康；source=同行扩站三轮（HaiAi123）；子域 |
| 26 | updream | 同名(含空白差异) | updream | https://www.updream.ai/ | navsphere | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 27 | vidu | 同名(含空白差异) | Vidu | https://www.vidu.com | 同行扩站三轮（TAAFT） | **保留** | 9 | 最高分；健康；source=同行扩站三轮（TAAFT）；子域 |
| 27 | vidu | 同名(含空白差异) | Vidu | https://www.vidu.cn | navsphere | 需人工核 | 9 | 跨注册域，需人工核真身 |
| 28 | visily | 同名(含空白差异) | Visily | https://www.visily.ai | 同行扩站三轮（优设AI导航） | **保留** | 9 | 最高分；健康；source=同行扩站三轮（优设AI导航）；子域 |
| 28 | visily | 同名(含空白差异) | Visily | https://app.visily.ai | import | alias 合并 | 6 | 同站异域/子域，降为 alias |
| 29 | xmind | 大小写/空格归一化 | Xmind | https://xmind.com | import | **保留** | 11 | 最高分；健康；source=import；apex 域 |
| 29 | xmind | 大小写/空格归一化 | XMind | https://www.xmind.cn/ | plugin:learn-growth-arsenal | 需人工核 | 8 | 跨注册域，需人工核真身 |

跨注册域需人工核的组（23）：360智脑、伊对、中央气象台、anishort、bloom、coze、draw.io、fastgpt、helm、ltx studio、motion、naturalreader、neon、pixtv、playground ai、prodigy、railway、shortcut、trae、typora、updream、vidu、xmind。
典型：Typora(typora.io / typoraio.cn)、draw.io(app.diagrams.net / drawio.com)、BLOOM(huggingface / getbloom.cloud)、Helm(helm.sh / crfm.stanford.edu) —— 主域/镜像/同名异站需人工确认，禁止自动 alias。

## ② 真失效处置（不直接删）

- broken 状态 128 条，consecutive_failures 全为 2（本轮实跑确认，无 cf>=3）；处置：不删，复测一轮，仍失败再走 site_self_healing 提案 + 人工确认。
- cf>=3 共 56 条，全部 status=active + health_ok=0（TLS 握手断开/超时类），非 404 强证据；处置：观察，先修巡检 DNS/超时口径（阶段3a patch），复测后再降级。

broken 样本（前 20）：

| title | url | health_error |
|---|---|---|
| 2027年国家公务员考试专题 | http://bm.scs.gov.cn/kl2027 | bm.scs.gov.cn 解析到受保护地址 198.18.65.142 |
| APIMart | https://apimart.ai/zh | apimart.ai 解析到受保护地址 198.18.3.221 |
| Amazon Luna | https://luna.amazon.com/ | - |
| Anakin.ai | https://anakin.ai/ | 抓取失败 https://anakin.ai/: 请求超时（10000ms） |
| Booltool | https://booltool.com/ | booltool.com 解析到受保护地址 198.18.6.55 |
| Boomy | https://boomy.com | 抓取失败 https://boomy.com/: 请求超时（10000ms） |
| ChatPPT | https://www.chat-ppt.com/ | www.chat-ppt.com 解析到受保护地址 198.18.3.217 |
| Clacky AI | https://clacky.ai/ | 抓取失败 https://clacky.ai/: 请求超时（10000ms） |
| Cliclic AI | https://cliclic.ai/ | cliclic.ai 解析到受保护地址 198.18.1.100 |
| CodeFlicker | https://www.codeflicker.ai/ | www.codeflicker.ai 解析到受保护地址 198.18.4.71 |
| Codeup | https://codeup.aliyun.com | codeup.aliyun.com 解析到受保护地址 198.18.1.172 |
| Colourlab.ai | https://colourlab.ai/ | colourlab.ai 解析到受保护地址 198.18.3.198 |
| Content at Scale | https://contentatscale.ai/ | contentatscale.ai 解析到受保护地址 198.18.4.84 |
| Craiyon | https://www.craiyon.com/ | 抓取失败 https://www.craiyon.com/: 请求超时（10000ms） |
| DALL-E 3 | https://openai.com/index/dall-e-3/ | openai.com 解析到受保护地址 198.18.2.156 |
| DMXAPI | https://dmxapi.com/ | dmxapi.com 解析到受保护地址 198.18.3.185 |
| Deco | https://www.decocms.com/ | www.decocms.com 解析到受保护地址 198.18.1.88 |
| DeepSwapper | https://www.deepswapper.com/ | www.deepswapper.com 解析到受保护地址 198.18.3.171 |
| Fable Prism | https://www.fable.app/prism | www.fable.app 解析到受保护地址 198.18.4.23 |
| Fast3D | https://fast3d.io/zh | 抓取失败 https://fast3d.io/zh: 请求超时（10000ms） |

cf>=3 active 样本（前 20）：

| title | url | http_status | health_error |
|---|---|---|---|
| OneDrive | https://www.microsoft.com/zh-cn/microsoft-365/onedrive/online-cloud-storage | null | 抓取失败 https://www.microsoft.com/zh-cn/microsoft-365/onedrive/online-clo |
| 飞书会议 (Feishu Meetings) | https://www.feishu.cn/product/video | null | 抓取失败 https://www.feishu.cn/product/video: Client network socket discon |
| borgmatic | https://github.com/borgmatic-collective/borgmatic | null | 抓取失败 https://github.com/borgmatic-collective/borgmatic: Client network |
| Unstructured MCP Server | https://github.com/Unstructured-IO/UNS-MCP | null | 抓取失败 https://github.com/Unstructured-IO/UNS-MCP: Client network socket |
| Stitches | https://github.com/stitchesjs/stitches | null | 抓取失败 https://github.com/stitchesjs/stitches: Client network socket dis |
| Weaviate MCP Server | https://github.com/weaviate/mcp-server-weaviate | null | 抓取失败 https://github.com/weaviate/mcp-server-weaviate: Client network s |
| Dive | https://github.com/wagoodman/dive | null | 抓取失败 https://github.com/wagoodman/dive: Client network socket disconne |
| CRXJS Vite Plugin | https://github.com/crxjs/chrome-extension-tools | null | 抓取失败 https://github.com/crxjs/chrome-extension-tools: Client network s |
| Timeshift | https://github.com/linuxmint/timeshift | null | 抓取失败 https://github.com/linuxmint/timeshift: Client network socket dis |
| Videomass | https://github.com/jeanslack/Videomass | null | 抓取失败 https://github.com/jeanslack/Videomass: Client network socket dis |
| Alignment Newsletter | https://alignment.substack.com/ | null | 抓取失败 https://alignment.substack.com/: Client network socket disconnect |
| 华为游戏中心 | https://consumer.huawei.com/cn/mobileservices/game-center/ | null | 抓取失败 https://consumer.huawei.com/cn/mobileservices/game-center/: Clien |
| SQLMesh | https://sqlmesh.readthedocs.io/ | null | 抓取失败 https://sqlmesh.readthedocs.io/: Client network socket disconnect |
| 视频号助手（微信创作者学堂） | https://channels.weixin.qq.com/platform | null | 抓取失败 https://channels.weixin.qq.com/platform: Client network socket di |
| 豆瓣FM / 豆瓣播客 | https://fm.douban.com/ | null | 抓取失败 https://fm.douban.com/: Client network socket disconnected before |
| SensaCritique | https://www.senscritique.com/ | null | 抓取失败 https://www.senscritique.com/: Client network socket disconnected |
| 半岛电视台中文网 | https://www.aljazeera.net/where/intl/asia/china/ | null | 抓取失败 https://www.aljazeera.net/where/intl/asia/china/: Client network  |
| 云闪付 | https://www.95516.com/ | null | 抓取失败 https://www.95516.com/: Client network socket disconnected before |
| Funkwhale | https://www.funkwhale.audio/ | null | 抓取失败 https://www.funkwhale.audio/: Client network socket disconnected  |
| 界面新闻·正午故事 | https://www.jiemian.com/lists/53.html | null | 抓取失败 https://www.jiemian.com/lists/53.html: Client network socket disc |

## ③ 模板/过短描述改写清单：8 条

核实口径：在线站点 description 无空值（0 条 null/empty），但长度 <10 字符的「功能词堆砌」描述 8 条——缺主体、缺场景、缺差异点；改写补「主体 + 核心能力 + 适用场景」三段式。

| title | url | 现描述 | source |
|---|---|---|---|
| ArkClaw | https://www.byteplus.com/en/product/arkclaw | 云端托管智能体服务 | navsphere |
| Content at Scale | https://contentatscale.ai/ | SEO长内容创作 | navsphere |
| Muset | https://www.muset.ai/ | AI 创意引擎 | navsphere |
| Rubriq | https://rubriq.com/ | 学术论文润色、翻译 | navsphere |
| SciMaster | https://scimaster.bohrium.com/ | 学术写作智能体 | navsphere |
| 有道写作 | https://write.youdao.com/ | 英文写作修改、润色 | navsphere |
| 深言达意 | https://www.shenyandayi.com/ | 词句查询、写作辅助 | navsphere |
| 纳米Work | https://work.n.cn/ | 办公智能体、360 | navsphere |

## 复算命令（只读）

```js
const db = require('better-sqlite3')('data/navhub.db',{readonly:true});
// 同名组: select title,count(*) c from sites where deleted_at is null group by title having c>1
// broken cf: select status,consecutive_failures,count(*) from sites where deleted_at is null and status='broken' group by 2
// cf>=3: select status,health_ok,count(*) from sites where deleted_at is null and consecutive_failures>=3 group by 1,2
// 短描述: select title,url,description from sites where deleted_at is null and length(description)<10
```
