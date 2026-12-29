# PR #1829 · 13 条待核子站 URL 逐条复核报告（2026-12-30）

- 复核时间：`2026-12-30`（UTC `2026-12-29T17:50~17:55Z`）
- TLS 校验：严格证书校验（负对照 `https://self-signed.badssl.com/` 拒于 `DEPTH_ZERO_SELF_SIGNED_CERT`）
- 复核方法：
  1. Node `https` 严格 TLS + Cookie jar + 桌面 Chrome `User-Agent`/`Accept`/`Sec-Fetch-*` 头逐跳追踪（最多 10 跳）；
  2. 对天猫疑似死链补跑随机不存在子域名负对照 `https://nonexistent-xyz-99887.tmall.com/` 并解码 `gb18030` 正文；
  3. 对非浏览器返回 `417 Expectation Failed` 的两条微软域名（`outlook.live.com`、`todo.microsoft.com`），用本机真实 Chrome（Playwright headless）正常导航复核（零反爬/验证码绕过）。
- 总账变化：**204 → 202 条**（删除 2 条确认死链）
  - **已核验 200**：191 → **196 条**（+5：`admin.google.com`、`microsoft-365`、`onedrive.com`、`outlook.live.com`、`todo.microsoft.com`）
  - **待核（风控 / 429 / 403，合法官方子域，未绕过）**：**6 条**（`gemini`、`scholar`、`images`、`books`、`tieba`、`sora`）
  - **确认死链（已从 `packages/core/src/ecosystem-batch1.ts` 删除）**：**2 条**（`myseller.tmall.com`、`xinpin.tmall.com`）
  - **本地品牌真标**：**147 / 202**（被删 2 条原均为 `(proxy)`，无本地图标变更）

## 逐条复核明细

| # | 母站 | ID | 官方 URL | 原状态 | 本轮实测证据 | 最终分类 | 处置 |
|---|---|---|---|---|---|---|---|
| 1 | google.com | `admin-google-com` | `https://admin.google.com/` | 302 Moved | 严格 TLS+Cookie jar 6 跳 `302→302→302→302→302→200`，落至 `accounts.google.com/v3/signin/identifier?continue=https://admin.google.com/...`（`srv=ESF`） | **已核验 200（官方登录跳转）** | 保留 |
| 2 | microsoft.com | `www-microsoft-com-microsoft-365` | `https://www.microsoft.com/microsoft-365` | 200 拦截页 | 严格 TLS+浏览器头 `302→200` `https://www.microsoft.com/en-us/microsoft-365`，title: `Microsoft 365 for Individuals: Subscription for Productivity Apps` | **已核验 200** | 保留 |
| 3 | microsoft.com | `www-onedrive-com` | `https://www.onedrive.com/` | 200 拦截页 | 严格 TLS+浏览器头 `301→302→302→200` `https://www.microsoft.com/en-us/microsoft-365/onedrive/online-cloud-storage`，title: `Microsoft OneDrive: AI Online Free Cloud Storage & File Sharing` | **已核验 200** | 保留 |
| 4 | microsoft.com | `outlook-live-com` | `https://outlook.live.com/` | 301→417 | Node HTTP/1.1 得 Exchange 前端 `417 Expectation Failed`（`Microsoft-HTTPAPI/2.0`, `DM6PR04MB6762.NAMPRD04.PROD.OUTLOOK.COM`）；**真实 Chrome 实测 `301→200`** `https://outlook.live.com/mail/`，title: `Outlook` | **已核验 200（浏览器实测；非浏览器 417）** | 保留 |
| 5 | microsoft.com | `todo-microsoft-com` | `https://todo.microsoft.com/` | 301→417 | Node HTTP/1.1 得 Exchange 前端 `417 Expectation Failed`（`Microsoft-HTTPAPI/2.0`, `MN2PR17MB4061.NAMPRD17.PROD.OUTLOOK.COM`）；**真实 Chrome 实测 `301→200`** `https://to-do.office.com/tasks`，title: `Microsoft To Do` | **已核验 200（浏览器实测；非浏览器 417）** | 保留 |
| 6 | google.com | `gemini-google-com` | `https://gemini.google.com/` | 302 Moved | `302 → www.google.com/sorry/index → 302 ?google_abuse=... → HPE_HEADER_OVERFLOW`（出口 IP 触发 Google 反爬跳转环，未绕过） | **风控 302（Google anti-bot）** | 保留标注 |
| 7 | google.com | `scholar-google-com` | `https://scholar.google.com/` | 302→429 | `302 → 429` `https://www.google.com/sorry/index?continue=https://scholar.google.com/...` | **限流 429（Google sorry）** | 保留标注 |
| 8 | google.com | `images-google-com` | `https://images.google.com/` | 302→429 | `302 → 429` `https://www.google.com/sorry/index?continue=https://images.google.com/...` | **限流 429（Google sorry）** | 保留标注 |
| 9 | google.com | `books-google-com` | `https://books.google.com/` | 403 Sorry | `GET/HEAD 403`，title: `Sorry...` | **风控 403** | 保留标注 |
| 10 | baidu.com | `tieba-baidu-com` | `https://tieba.baidu.com/` | 403 安全验证 | `GET/HEAD 403`，`server: bfe`，title: `百度安全验证` | **风控 403（百度安全验证）** | 保留标注 |
| 11 | chatgpt.com | `sora-com` | `https://sora.com/` | 403 Challenge | `GET/HEAD 403`，`server: cloudflare`，`cf-mitigated: challenge`，title: `Just a moment...`（未绕过） | **风控 403（Cloudflare Challenge）** | 保留标注 |
| 12 | tmall.com | `myseller-tmall-com` | `https://myseller.tmall.com/` | 302→pass.tmall | 6 跳 `302→login.taobao.com/jump→pass.tmall.com/add→.../shop/view_shop.htm→store.taobao.com/shop/noshop.htm (200)`；GBK 正文为「**店铺浏览-淘宝网 … 没有找到相应的店铺信息**」，与随机不存在子域 `nonexistent-xyz-99887.tmall.com` 逐跳一致。官方商家后台为淘宝/天猫合一的 `https://myseller.taobao.com/`（`302→200 千牛工作台`，已在 `TAOBAO_SUB_LINKS`） | **确认死链（泛域名回落 noshop）** | **已删除** |
| 13 | tmall.com | `xinpin-tmall-com` | `https://xinpin.tmall.com/` | 302→pass.tmall | 与 #12 及负对照 `nonexistent-xyz-99887.tmall.com` 走出完全相同的 6 跳重定向至 `store.taobao.com/shop/noshop.htm`（「没有找到相应的店铺信息」），非独立官方频道 | **确认死链（泛域名回落 noshop）** | **已删除** |

## 负对照与天猫正对照

- 负对照：`https://nonexistent-xyz-99887.tmall.com/` → 6 跳 → `200 https://store.taobao.com/shop/noshop.htm`（「没有找到相应的店铺信息」）
- 正对照：`https://myseller.taobao.com/` → `302 → 200 https://loginmyseller.taobao.com/...`（`千牛工作台 - 商家一站式经营阵地`）
- TLS 负对照：`https://self-signed.badssl.com/` → `DEPTH_ZERO_SELF_SIGNED_CERT`
