# SEO/流量用户解锁清单（2026-12-17）

> 协作中枢：Issue #844。用户决定（2026-12-17 19:33–19:35）：AI 副业先不做，网站开发好、SEO 做好、流量先搞起来；SEO/流量第一优先直到部署上线与收录数据回路打通；SEO 方案智能体自主研究决定并留痕，只有部署、nginx、站长账号、密钥等只能用户执行的操作进本清单。
>
> 实测基线（2026-12-17 19:34–19:40 CST）：线上 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；www 与 apex 双 200 无 301；首页 HTML 812,732 B、TTFB 1.84s、总 5.55s（单次 curl，旧部署）；首页 canonical 为 `https://www.58q8.com`，无站长验证 meta；`/llms.txt` 线上 200（旧部署产物）；线上 robots 仍 Disallow `/search`、sitemap 为 www 口径。main 在快速移动（19:34 `e79f090d…` → 19:36 `a3ac92ee…`），部署目标 SHA 以部署当天实测为准，不写死。
>
> 流量/收录数字：无 GSC/百度站长数据源，**无**，不编造。品牌词零占位为 2026-12-17 SERP 快照口径，收录状态待站长后台核实。

## 已自主拍板（留痕，不待用户决策）

1. **规范域名 = 裸域 `https://58q8.com`**。依据：`docs/DEPLOYMENT-RUNBOOK.md` 既定口径「主域只留一个（当前裸域），www 必须 301 到主域」；video-harvest/video-health workflow 已硬校验 `vars.NAVHUB_SITE_URL == https://58q8.com`。后果：重部署后 canonical/sitemap/OG 由 www 口径翻为裸域口径，属有意收敛；www 301 后权重合并到裸域。
2. **`/search` 口径 = 页面 noindex,follow + robots 不 Disallow**（main 已实现：`apps/web-overlay/src/app/search/page.tsx` robots index:false,follow:true，robots.ts 刻意不禁抓以便爬虫读到 noindex）。重部署后线上 robots 的 `Disallow: /search` 消失属有意变更，不是回归。
3. **llms.txt = 有意下线旧版，不保留、不做专项**。依据：llms.txt 专项已判不做；旧版内容含 `/topic/cn-direct-ai` 等 main 已不存在的路由与过期收录数，保留即挂死链。重部署后 `/llms.txt` 返回 404 属预期；如未来要恢复，只从真实路由与核验事实生成，不手写清单。
4. **站长验证走环境变量**（main 已实现，首页 generateMetadata 按非空值输出）：`GOOGLE_SITE_VERIFICATION`、`BAIDU_SITE_VERIFICATION`、`BING_SITE_VERIFICATION`、`SITE_VERIFICATION_360`、`SOGOU_SITE_VERIFICATION`，见 `.env.example`。**已知缺口（代码侧待修，docker 高风险路径只开 PR）**：`docker/docker-compose.yml` web 服务未透传这 5 个变量——用户在宿主 `.env` 填值后容器内读不到，验证 meta 不输出。修复 PR 合入并随部署生效前，验证步骤须确认变量已进入 web 容器环境（见下方第 4 项核对命令）。
5. **IndexNow/GA 配置位置**：IndexNow key 同时填服务器环境 `NAVHUB_INDEXNOW_KEY`（与旧别名 `INDEXNOW_KEY` 同值，key 文件由 `/indexnow-key.txt` 路由托管）与 GitHub secret `NAVHUB_INDEXNOW_KEY`，仓库 variable `NAVHUB_SITE_URL=https://58q8.com`；workflow 无 key 时优雅跳过（已实测代码）。GA 填服务器环境 `GA_ID`（compose 已透传，白名单校验后注入，未配不输出、不预连接）。

## 用户解锁项（只能用户执行，逐项标耗时）

### 1. 重部署当前 main（预计 30–60 分钟，含备份与复测）
按 `docs/DEPLOYMENT-RUNBOOK.md` §2–§5 顺序：记录目标 main 全 SHA 并确认 CI 状态（runner offline 时 queued 不算绿，如实记录）→ 整库备份并拷出部署机 → 处置破坏性迁移（news_items 删表二选一，见 runbook §3）→ 核对环境变量（构建期变量构建前就位）→ 构建并注入 `NAVHUB_BUILD_SHA=<目标 SHA>` → 切换后先本机探活 `/api/health` 核对 build.sha → 按 runbook §5 逐项复测。SEO 增补复测：`/robots.txt` 不再 Disallow `/search` 且 sitemap 为 `https://58q8.com/...`；首页 canonical 为 `https://58q8.com`；`/llms.txt` 404 属预期（见拍板 3）；`/search` 页面含 noindex。
注意分叉：main 与线上旧部署为分叉关系（共同祖先与独有提交数见 Issue #844 基线），禁止 main 与线上互覆，整合按分叉审计结论推进；部署前确认目标 SHA 已包含所需的分叉整合裁决。

### 2. www 301 到裸域（预计 10 分钟）
nginx 增加（证书须覆盖 www 与裸域两名）：
```nginx
server {
    listen 443 ssl;
    server_name www.58q8.com;
    # ssl_certificate / ssl_certificate_key 沿用现网证书配置
    return 301 https://58q8.com$request_uri;
}
```
验证：`curl -I https://www.58q8.com/` 返回 301 且 Location 为 `https://58q8.com/`；`curl -I https://58q8.com/` 返回 200。80 端口同理跳转到 https 裸域，避免多跳。

### 3. NAVHUB_SITE_URL 口径统一（预计 5 分钟）
服务器环境与 GitHub 仓库 variable 同值：`NAVHUB_SITE_URL=https://58q8.com`（纯 origin，无尾斜杠、无路径）。根目录 `docker-compose.yml` 里写死的 `NAVHUB_SITE_URL=http://localhost:3000` 仅为本地形态，生产用 `docker/docker-compose.yml` 的 `${NAVHUB_SITE_URL:-}` 透传；若生产实际用根 compose，须先改该值再部署，否则 canonical/sitemap 全指向 localhost。

### 4. 站长平台验证与 sitemap 提交（预计 20–30 分钟）
前置：变量进入 web 容器（拍板 4 的透传缺口修复前，用 `docker compose exec <web服务> printenv GOOGLE_SITE_VERIFICATION` 核对非空；为空则先在 compose environment 手工补透传或等修复 PR）。
- Google Search Console：添加网址前缀属性 `https://58q8.com/` → HTML 标签验证 → 把 content 值填入服务器环境 `GOOGLE_SITE_VERIFICATION` → 重启 web → 首页源码确认 `google-site-verification` meta 出现 → 回 GSC 点验证 → 站点地图提交 `sitemap.xml` 与 `videos/sitemap.xml`。
- 百度站长平台：添加站点 `https://58q8.com` → HTML 标签验证 → content 值填 `BAIDU_SITE_VERIFICATION` → 重启并确认 `baidu-site-verification` meta → 验证 → 链接提交 sitemap 同上两条。
- Bing Webmaster（可选，预计 5 分钟）：同法填 `BING_SITE_VERIFICATION`（meta 名 `msvalidate.01`），或用 GSC 导入。
验证值只进服务器环境，不进仓库、不进聊天。

### 5. IndexNow key 与 GA（预计 10 分钟）
生成 IndexNow key（8–128 位十六进制/连字符字符串）→ 服务器环境 `NAVHUB_INDEXNOW_KEY` 与 `INDEXNOW_KEY` 同值 → GitHub secret `NAVHUB_INDEXNOW_KEY` 同值、variable `NAVHUB_SITE_URL=https://58q8.com` → 部署后访问 `https://58q8.com/indexnow-key.txt` 应返回 key 本身 → 手动触发 IndexNow workflow 看提交数非 0。GA：在 GA4 建媒体资源取衡量 ID（G-XXXX）→ 服务器环境 `GA_ID` → 重启后首页源码出现 gtag 且 ID 一致。是否启用 GA 由用户决定；不启用则流量分母靠站长平台 + 自有 telemetry，清单其余项不受影响。

### 6. 部署后读数回填（预计 10 分钟，部署后 3–7 天）
把 GSC/百度站长的收录量、品牌词（山羊胡导航/58q8）展示与点击、P0 词簇查询导出回填 Issue #844；此前所有 SEO 效果结论标「无数据源」。

## 八态记录（本清单产出时）
研究：已完成（基线文件 + 本轮实测）。方案：已拍板（上文 5 项）。开发：站长验证 env 与 /search 口径 main 已有；compose 透传缺口待代码 PR。测试：本轮新克隆触发系统执行风险检查，本地构建/测试暂停待用户放行，未冒充已测。PR：本清单 PR 待用户验收，不自动合并。用户验收：待。部署：待用户（上文 1–3）。收录读数：无数据源，待用户（上文 4、6）。
