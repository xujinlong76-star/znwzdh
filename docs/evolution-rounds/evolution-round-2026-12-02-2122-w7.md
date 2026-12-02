# W7 阿里云疑似漂移核实 — 2026-12-02 21:22 自主进化轮

- 任务：核实 20:22 轮 W4 §四唯一候选——站内阿里云条目 href `https://www.aliyun.com/` 实测 1 跳到 `https://www.alibabacloud.com/`（英文国际站），中文用户会被带到英文站。
- 核实时间：2026-12-02 21:25–21:30 CST（13:25–13:30 UTC）
- 方式：curl 多条件实测。只核实，不改代码、不提交、不推送；未碰 `~/workspace/znwzdh-evolve`、`~/workspace/znwzdh-deploy`、`:3000`/`:8787`。
- 视角限制（先说明）：本机无直连出口，只能经 VM 出站代理（Via `ens-cache*.us34`，美国节点）访问；即**本次全部实测均为“美国出口视角”**。中国境内视角未实测，见 §三。

## 一、实测表

| # | 条件 | 状态码 | Location / 终点 | 体量 | 耗时 | 备注 |
|---|------|--------|----------------|------|------|------|
| 1 | 默认 UA（curl/8.5.0），不跟随 | 403 Forbidden | 无 Location | 0 字节 | 0.99s | Server: ESA；重复一次仍 403（0.77s） |
| 2 | Chrome 131 UA + `Accept-Language: zh-CN,zh`，不跟随 | 302 Found | `https://www.alibabacloud.com/` | 0 字节 | 0.63s | 重复一次仍 302，稳定 |
| 3 | Chrome 131 UA + `Accept-Language: en-US,en`，不跟随 | 302 Found | `https://www.alibabacloud.com/` | 0 字节 | 0.58s | 与 zh-CN 首跳相同 |
| 4 | iPhone Mobile Safari UA + zh-CN，不跟随 | 302 Found | `https://www.alibabacloud.com/` | 0 字节 | — | 移动端同桌面端 |
| 5 | Chrome UA + zh-CN，跟随到底 | 200（2 跳） | `https://www.alibabacloud.com/zh?_p_lc=1` | 209,220 字节 | 3.40s | 跳转链：302 → `alibabacloud.com/` → 301 → `/zh?_p_lc=1` → 200；标题：`阿里云-全球AI及云计算服务提供商`，`lang="zh"`——**中文页** |
| 6 | Chrome UA + en-US，跟随到底 | 200（1 跳） | `https://www.alibabacloud.com/` | 157,610 字节 | 1.45s | 标题：`Empower Your Business in USA & Canada with Alibaba Cloud's Cloud Products & Services`——英文（美国）页 |
| 7 | 直访 `https://www.alibabacloud.com/` + zh-CN | 200（1 跳） | `https://www.alibabacloud.com/zh?_p_lc=1` | 209,220 字节 | — | 与 #5 终点、体量、标题完全一致，证实语言分流发生在国际站自身 |
| 8 | 裸域 `https://aliyun.com/` + Chrome UA zh-CN | 301 | `https://www.aliyun.com/` | 278 字节 | — | Server: Tengine |
| 9 | `http://www.aliyun.com/` + Chrome UA zh-CN | 301 | `https://www.aliyun.com/` | 258 字节 | — | Server: ESA；先升级 HTTPS 再 302 |
| 10 | 带 alibabacloud Cookie 二访 `www.aliyun.com` + zh-CN | 302 | `https://www.alibabacloud.com/` | — | — | Cookie 不改变首跳，无地域记忆效应 |
| 11 | `--resolve` 真实 IP 直连（绕代理） | 000 / exit 35 | — | — | — | 无直连出口，SSL 握手失败；真 IP 视角无法从本机测 |

### DNS 视角（`dig`）

| 解析器 | `www.aliyun.com` | 说明 |
|---|---|---|
| 本机默认解析器 | `198.18.197.101` | CGNAT 段（与 2026-12-01 PR #208 的 SSRF 守卫误判同段），本机解析器改写结果，不可作真值 |
| `8.8.8.8`（唯一通的外部门口） | CNAME `www-jp-de-intl-adns.aliyun.com` → `….gds.alibabadns.com` → `www.aliyun.com.a2.initaq.com` → `155.102.177.68` | CNAME 含 `jp-de-intl`（日本/德国/国际），即**该解析视角下 www 子域本身就是国际线路** |
| `8.8.8.8` 裸域 `aliyun.com` | `106.11.172.9 / 140.205.60.46 / 106.11.248.146 / 140.205.162.2 / 106.11.253.83 / 140.205.162.5` | 中国阿里 IP 段，与 www 的国际解析形成对照 |
| `8.8.8.8` `www.alibabacloud.com` | CNAME `intl-global-ga-adns.alibabacloud.com` → `155.102.177.52` | 国际站全球加速线路 |
| `1.1.1.1` / `223.5.5.5`（AliDNS） / `114.114.114.114` | 全部超时 | 本机到这些解析器不通，**中国解析器视角拿不到**，无法确认国内 DNS 是否把 www 解析到国内节点 |

## 二、分流判定

**结论：按地域（出口 IP / DNS 视角）+ 语言双重分流，非全量无条件跳转。**

1. **W4 的“1 跳”属实，但有 UA 前提**：浏览器 UA（桌面 Chrome、移动 Safari）下，`www.aliyun.com` 稳定 302 到 `https://www.alibabacloud.com/`（#2/#3/#4 均复现）。但**默认 curl UA 得到的是 403（Server: ESA，0 字节），不是跳转**——W4 未注明 UA，其“1 跳”只对浏览器成立。
2. **终点不是一律英文**：国际站按 `Accept-Language` 二次分流——zh-CN 浏览器最终落在中文页 `/zh?_p_lc=1`（标题 `阿里云-全球AI及云计算服务提供商`，209,220 字节），en-US 浏览器落在英文美国页（157,610 字节）。即**中文用户（浏览器语言 zh-CN）实际到达的是中文页**，W4“中文用户会被带到英文站”的表述在本机实测中不成立。
3. **W4 引用的英文标题未复现**：W4 称终点标题为 `Alibaba Cloud: Reliable Secure Cloud Solutions to Empower Your Global Business`。本次 en-US 实测标题为 `Empower Your Business in USA & Canada with Alibaba Cloud's Cloud Products & Services`，zh-CN 为中文标题；两次跟随、一次直访均未出现 W4 的标题。可能原因：W4 所处地域/语言组合不同（如非美国区英文视角）、或标题已变更、或为另一语言版本。**该标题不作为决策依据**。
4. **地域分流证据强但中国侧未证实**：美国出口视角下，www 子域 DNS 即走 `jp-de-intl` 国际 CNAME、边缘 302 到国际站；而裸域仍解析到中国 IP。高度提示阿里按访问来源地域在 DNS/边缘层分流，**中国境内用户大概率仍留在 `www.aliyun.com` 中文站**，但本机无中国出口、无中国 DNS 视角，**此点为推断、未实测**，须中国网络（或浏览器实访）补测才能定论。
5. **附带发现（与本站巡检相关，非本路改动项）**：本站若用默认 UA 的健康巡检访问该条目，会得到 403 而误判为死链/阻塞；该条目巡检须用浏览器 UA。仅作提醒，W7 不动手。

## 三、决策建议（供下轮）

**首选：保持 href 不变 + 改文案提示。**

- 保持 `href="https://www.aliyun.com/"`，在条目文案或角标注明“中国站；海外访问将自动跳转阿里云国际站（按浏览器语言显示中文/英文）”。
- 理由：(1) 实测证明中文浏览器用户最终到达的是中文页，伤害比 W4 描述的小，改 href 收益有限；(2) 若中国用户实际仍留在中文站（DNS 证据倾向于此），改 href 为 `alibabacloud.com` 会把这部分用户强行带离中文站，是倒退；(3) 文案零破坏风险，不依赖阿里路由细节，不会随对方改版而失效。
- 风险：几乎无；唯一代价是多几个字，且海外英文浏览器用户仍会先经一次 302（体验影响极小，阿里自有跳转）。

**不建议现在改 href 为 `https://www.alibabacloud.com/zh`（不带 `_p_lc=1` 参数）：**

- 会把中国境内用户（若仍走中文站）强制带到国际站中文页，域名与用户预期不符；
- `_p_lc=1` 是阿里内部跳转参数，不应由本站硬编码；裸 `/zh` 是否稳定、是否再按语言跳回英文，未验证；
- 若阿里调整路由，硬编码深链比根域链接更容易失效。

**升级条件（满足任一再议改 href）：**中国网络实测证实中国境内访问 `www.aliyun.com` 同样 302 到国际站；或站内收到真实用户反馈称点击后落到英文页无法切回中文。

## 四、待补核实（下轮或浏览器侧）

1. 中国出口网络实访 `https://www.aliyun.com/`（浏览器，zh-CN）：是否 302，终点是中文站还是国际站——这是本轮唯一未闭合的关键项。
2. 英文浏览器用户在国际站能否一键切中文（`/zh` 入口是否显眼），决定文案是否需加“可在站内切换语言”。
3. 若要动 href，先在浏览器确认 `https://www.alibabacloud.com/zh`（无参数）是否稳定 200 且不二次跳转。
