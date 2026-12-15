# 跨域同名 23 组人工结论（W447 · 2026-12-15）

> 只读产出，未写库、未提交。范围：W435 dry-run 中 23 组「同名但跨注册域」候选。
> 原则：**不猜**。能确认的写明一手依据（`web_fetch` 页面直证 / `web_search` 权威来源 / 域名特征），
> 依据不足的一律标「待核」并建议**并存**，不下架、不合并、不写 alias。

## 依据等级

- **A** = `web_fetch` 一手页面直接证明（如官网互链、自称官方中文站、页面内容定产品类别）
- **B** = `web_search` 权威/多方来源证明（公司官网、百科、官方社区）
- **C** = 域名特征推断（同一品牌 + 国别/子域惯例），需运营复核
- **D** = 依据不足（页面无内容/未查到），保持现状待核

## 结论汇总

| 结论 | 组数 | 组 |
|---|---|---|
| 同一产品/同一机构（含国别·区域站） | 14 | railway、trae、360智脑、coze、draw.io、中央气象台、vidu、typora、playground ai、anishort、updream、ltx studio、fastgpt、xmind |
| 同名异站，**禁止合并** | 3 | prodigy、bloom、helm |
| 依据不足，暂并存待核 | 6 | neon、pixtv、naturalreader、motion、shortcut、伊对 |

## 逐组结论表

| # | key | URL A | URL B | 是否同一产品 | 官方/主域 | 建议 | 等级 | 依据 |
|---|---|---|---|---|---|---|---|---|
| 1 | railway | https://railway.app/ | https://railway.com | 是 | railway.com（新主域） | alias 到 railway.com，保留 .app 跳转 | B | web_fetch railway.com 为「all-in-one intelligent cloud provider」Railway 云平台；railway.app 为同平台旧域 |
| 2 | neon | https://neon.tech/ | https://neon.com | 未证实 | neon.tech（确认为官方） | 保留 neon.tech；neon.com 待核，暂并存 | B/D | web_search：neon.tech 为 Databricks 旗下 serverless Postgres 官方；neon.com 本轮 web_fetch 失败（fetch failed），归属未证实 |
| 3 | trae | https://www.trae.cn | https://www.trae.ai/ | 是（不同区域版本） | 双官方（国内/国际） | 并存 | B | web_search 官方社区：TRAE 分国内版 trae.cn、国际版 trae.ai，内置模型不同 |
| 4 | prodigy | https://www.prodigygame.com | https://prodi.gy/ | **否** | 各自独立 | 并存，禁止合并 | B | web_search：prodigygame.com 为宝可梦/TCG 卡牌电商；prodi.gy 为 NLP 数据标注工具，完全不同产品 |
| 5 | 360智脑 | https://ai.360.cn | https://ai.360.com/ | 是 | ai.360.com（官方主域） | 保留 ai.360.com，ai.360.cn 并存/alias | B | web_search：两域均为 360 公司「360智脑」大模型产品页 |
| 6 | coze | https://www.coze.cn | https://www.coze.com/ | 是（不同区域版本） | 双官方（国内扣子/海外 Coze） | 并存 | B | web_search：字节跳动 Coze，海外 coze.com（2023末）、国内扣子 coze.cn（2024初），同一平台 |
| 7 | pixtv | https://www.pixtv.ai/ | https://www.pixtv.art | 未证实 | — | 并存待核 | D | 无一手证据；.ai/.art 同为品牌 TLD，疑同站但不可确认 |
| 8 | xmind | https://xmind.com | https://www.xmind.cn/ | 是（国别站） | xmind.com（国际主域） | 并存（国际+中国站） | C | 同一品牌 + .com/.cn 国别站惯例；Xmind 思维导图官方国别域 |
| 9 | draw.io | https://app.diagrams.net | https://www.drawio.com | 是（不同用途） | drawio.com（官网） | 并存：drawio.com 官网 + app.diagrams.net 编辑器入口 | A | web_fetch drawio.com：页首 draw.io Logo，明链「Open draw.io → https://app.diagrams.net」，同一产品营销站+在线编辑器 |
| 10 | bloom | https://huggingface.co/bigscience/bloom | https://getbloom.cloud/ | **否** | 各自独立 | 并存，禁止合并 | A | web_fetch getbloom.cloud：「Bloom — Connected Marketing, Sales & Operations」CRM 软件；另一 URL 为 BigScience BLOOM 大模型，完全不同 |
| 11 | naturalreader | https://www.naturalreaders.com | https://www.naturalreader.com | 未证实 | naturalreaders.com（疑似官方） | 暂并存待核 | D | web_fetch naturalreaders.com 正文为空；naturalreader.com 无有效内容；拼写单复数差，疑同站但不可确认 |
| 12 | helm | https://helm.sh/ | https://crfm.stanford.edu/helm/ | **否** | 各自独立 | 并存，禁止合并 | B | web_search：helm.sh 为 Kubernetes 包管理器；crfm.stanford.edu/helm 为 Stanford HELM 大模型评测基准，完全不同 |
| 13 | 中央气象台 | https://www.nmc.cn/ | https://www.nmc.gov.cn | 是（同一机构） | nmc.gov.cn（政府权威域） | 保留 nmc.gov.cn，nmc.cn alias/并存 | C | nmc = 国家气象中心；.gov.cn 为政府权威域，.cn 为同机构民用域 |
| 14 | vidu | https://www.vidu.com | https://www.vidu.cn | 是（国别站） | vidu.com（国际官方） | 并存或 alias 到 vidu.com | B | web_search：vidu.com 官方页「北京生数科技联合清华发布的 Vidu」；vidu.cn 为国内域 |
| 15 | typora | https://typora.io/ | https://typoraio.cn/ | 是（国际+官方中文站） | typora.io（国际主域） | 并存（国际+中文站）或 alias 到 typora.io | A | web_fetch 两域：typoraio.cn 自称「Typora 官方中文站」且顶部标注官网 typora.io，页脚同公司（漆云（上海）科技有限公司 / typora.io / appmakes.io） |
| 16 | motion | https://www.usemotion.com | https://motion.dev/ | 未证实 | — | 并存待核 | D | usemotion.com 疑为 AI 日历应用、motion.dev 疑为动画库，无一手证据确认，不可合并 |
| 17 | playground ai | https://playgroundai.com/ | https://playground.com | 是（域迁移） | playground.com（新主域） | 保留 playground.com，playgroundai.com alias | A | web_fetch playgroundai.com：页面内链「playground.com/design」，同一 AI 设计产品的旧域→新域 |
| 18 | shortcut | https://shortcut.com/ | https://shortcut.ai/ | 未证实 | — | 并存待核 | D | 无一手证据；疑为同品牌不同产品线，不可确认 |
| 19 | anishort | https://app.anishort.cn | https://anishort.com/ | 是（子域/主域） | anishort.com（主域） | 保留 anishort.com，app.anishort.cn alias | C | 同一品牌 + app. 子域与主域关系 |
| 20 | updream | https://www.updream.cn | https://www.updream.ai/ | 是（国别站） | 待核主域 | 并存待核主域 | C/D | 同一品牌 .cn/.ai 国别域，无法从内容确认哪个为主域 |
| 21 | ltx studio | https://ltx.studio | https://ltx.io/studio | 是（产品/公司路径） | ltx.studio（产品域） | 保留 ltx.studio，另一 alias/并存 | C | 同一品牌 ltx，`.studio` 产品域与 `ltx.io/studio` 产品路径 |
| 22 | fastgpt | https://fastgpt.io/ | https://cloud.fastgpt.cn | 是（国际开源站+国内云服务） | fastgpt.io（官方） | 并存（不同服务形态） | C | 同一品牌 fastgpt；cloud. 子域为国内云服务，.io 为开源项目官方站 |
| 23 | 伊对 | https://www.yidui.com/ | https://www.yidui.net | 未证实 | — | 并存待核主域 | D | 同一品牌「伊对」疑似社交 App 双 TLD，无一手证据确认主域 |

## 关键一手来源

- [draw.io 官网（drawio.com）](https://www.drawio.com/) — 页内明确 Open draw.io → app.diagrams.net
- [Typora 官方中文站（typoraio.cn）](https://typoraio.cn/) — 自称官方中文站，标注官网 typora.io、同公司主体
- [Typora 国际官网（typora.io）](https://typora.io/) — 页脚中文站链接指向 typoraio.cn
- [Railway（railway.com）](https://railway.com) — 云平台官方页
- [Bloom（getbloom.cloud）](https://getbloom.cloud/) — CRM 营销软件，与 BLOOM 大模型无关
- [Neon 官方说明（neon.tech）](https://www.neon.tech/docs/get-started-with-neon/why-neon) — Databricks 旗下 serverless Postgres
- [Neon about-us（neon.tech）](https://neon.tech/unify?a=ea7a0b4a-77d8-47aa-b353-3651350f60ac&n=about-us) — 2025-05 Databricks 收购 Neon
- [TRAE 官方社区](http://forum.trae.cn/t/topic/233) — 国内版 trae.cn / 国际版 trae.ai
- [Coze 扣子（百度百科）](https://baike.baidu.com/item/Coze扣子/65707499) — 字节跳动海外 Coze / 国内扣子
- [字节扣子上线报道（网易）](https://www.163.com/dy/article/IQ2C2K190511B8LM.html) — 官方地址 www.coze.com / www.coze.cn
- [Vidu 官网（vidu.com）](https://www.vidu.com) — 生数科技联合清华发布
- [生数科技（shengshu.com）](https://shengshu.com) — Vidu 视频大模型主体
- [360智脑（ai.360.cn）](https://ai.360.cn/ai) — 360 大模型官方页
- [Playground AI（playgroundai.com）](https://playgroundai.com) — 页面互链 playground.com/design
- [Prodigy Games（prodigygames.com）](https://www.prodigygames.com/products) — TCG 卡牌电商
- [HELM Stanford CRFM 说明](http://itdoeswhatnow.com/benchmarks/helm) — HELM 为 Stanford 大模型评测基准（与 helm.sh 无关）

## 未取到/限制说明

- `web_fetch https://neon.com`、`https://www.naturalreader.com` 本轮未取到有效正文（前者 fetch failed、后者正文为空），相关组已按「依据不足」处理，不臆断。
- 本文件仅为结论表，**未执行任何合并/软删/alias 写入**；采纳与否由总管/内容运营师决定后再走 apply 流程。
