# 图标攻坚第二轮报告（2026-12-03）

## 结论

登记 1,129 站的字母兜底（`icon_key` 为 null）从 **1,129 → 41**：

| 口径 | 轮前 | 轮后 |
|---|---|---|
| 登记站字母兜底（null） | 1,129 | **41** |
| 本地品牌图标（/brand-icons/） | 0（登记口径） | 1,044 |
| 远程 favicon | 0（登记口径） | 44 |
| 全站 active null（含扩站三轮新增站） | — | 494（其中 453 为扩站三轮新增、不在本轮登记内） |

41 站残余逐站登记在 §5：疑似已死/停运 3 站（建议下线、待主聊复核），其余 38 站为活站但电脑侧网络/机器人墙拦截或全网未取到合格品牌图——**没有用字母徽标冒充完成**，聚合源字母占位图（Yandex/icon.horse）已整批剔除并用灰度检测器复核。

## 抓取路由与批准卡

全部批量抓取走电脑侧：SSH → William 电脑上的 `curl.exe` / Node / Edge 无头 CDP，电脑出网不经批准层；VM 侧网络只连 SSH 与 GitHub。**全程零批准卡触发**。未使用 `browser.browse` 开站，未 apt 装包。

## 方法与逐波结果（每波均联系表逐张目视 QA 后落地，落库前整库快照、drift 核对、DB 回读）

| 波次 | 池 | 命中 | QA 通过落地 | 主要来源 |
|---|---|---|---|---|
| 登记拆分 | 1,129 | — | — | W1 不可达 456 / W2 机器人墙 238 / W3 深挖 137 / W4 保留现有 298 |
| W3 深挖 | 137 | 111 | 42 | own favicon 链/manifest/og/header |
| W2 机器人墙 | 238 | 225 | 199 | Google favicon 服务 182、Clearbit、DDG、CDN 路径 |
| W4 保留现有升级 | 298 | 297 | 221 | 低清/占位升级替换 |
| W1 不可达复探 | 456 | 354 | 228 | http/https 双路、www/裸域、系统解析路径 |
| 二期引擎 | 214 | 166 | 21 | 维基百科词条 logo（多数误选二维码/横幅被 QA 剔除） |
| 三期引擎 | 192 | 118 | 90 | 源优先级 own>manifest>wiki>google>clearbit>ddg>github>archive |
| CDP 四期 | 102 | 102 | 52 | Edge CDP 截 header logo 裁切 |
| 二期 B | 234 | 90 | 78 | 三期引擎复跑 W1 残余 |
| CDP 第二池 | 155 | 152 | 39 | 同四期 |
| CDP 六期 | 125 | 123 | 11 | 长等待/URL 变体（CN 站无头渲染多空白） |
| 五期引擎 | — | 124（99 为 Yandex 字母图，整批剔除） | 12 | 存档 HTML、gstatic faviconV2、icon.horse |
| 五期 B | 100 | 16 | 3 | 去 Yandex 后真实命中 |
| 六期 CDX | 99 | 30 | 23 | Wayback CDX 查 favicon 最新快照 |
| CDP 浏览器内 fetch | 18 | 4 | 4 | 页面上下文 fetch 绕机器人墙 |
| 七期 CDX 通配 | 72 | 43 | 15 | CDX 通配查 logo/icon 图片捕获 |
| CDP 浏览器内 fetch 全量 | 72 | 8 | —（并入七期 QA） | 同上 |
| 八期存档渲染 | 57 | 18 | 7 | Edge 渲染 Wayback 快照裁 header logo |
| 九期逐站定制 | 50 | 10 | 5 | SourceForge 图标、gstatic、母站 favicon |
| 十期深挖 | 45 | 8 | 1 | 全 img/背景图深挖 |
| GitHub 头像 | 4 | 4 | 3 | GitHub API org 头像（koajs/goauthentik/illacloud） |

逐源命中率（终选来源分布，约数）：own favicon 链/manifest/header ≈ 55%、Google favicon 服务 ≈ 20%、Wayback 存档 ≈ 8%、CDP 裁切 ≈ 10%、维基/GitHub/其他聚合 ≈ 7%。

## 质量门

- 每波联系表逐张目视：错品牌、横幅、二维码、占位图、聚合源字母图全部剔除（典型拦截：sibling 误配、Yandex 灰底字母图 99 张、Google 默认地球图）。
- 图标 ≥64px 优先、SVG 优先；ICO 转 PNG、超 512px 缩放。
- 落地：落库前整库快照（电脑 `data/backups/pre-icon-deepdive2-1203-*.db`，每批一份）；写入前核对 `expectedOldIconKey` drift（扩站三轮并行设的远程 favicon 逐批升级为本地图标，未覆盖其成果）；双处落文件（overlay + web public）；DB 回读逐站确认。
- 验收：电脑侧 CDP 探针截 :3005 首页（204 个 brand-icon img、视口内 52 个加载完成，截图见证据目录）；本轮落地图标抽样 HTTP 200（koajs/authentik/illa/四川人社/中央气象台）。
- 代码门禁：`node scripts/check-frontend-typecheck.mjs` 0 错；`pnpm typecheck` 5/5；图标族定向 vitest 4 文件 70 测试全绿（仓库根跑、--configLoader native）。

## 残留 41 站逐站登记

分类：疑似已死/停运 3（建议下线）；活站-机器人墙/TLS 拦截 13；电脑网络不可达（双路 curl 0）13；活站-全网未取到合格品牌图 12。完整逐站表（标题/URL/curl 状态码/CDP 页标题/建议）见证据 `discovery/residual-registry-final.json`。要点：

- **建议下线（主聊复核）**：Phind（404 NOT_FOUND）、全国特种设备公示信息查询平台（404 页）、北京绿色交易所（网站维护中）。
- **电脑网络不可达、存档亦无近期快照（疑似已死，建议下线复核）**：凯叔讲故事、刺猬实习、三明治、天津市住房公积金管理中心、天津市公安局、小裂变/尘锋 SCRM、群响、中国盐业协会 SC 查询。
- **活站但电脑侧被墙/拦截（换云电脑等其他网络可重试）**：国家企业信用信息公示系统（521）、Cell、TasteAtlas、RSSHub 播客转换器、七彩学科网、VCB-Studio、建造网、红星美凯龙/中国保险资产管理业协会/百老汇电影中心/扑克财经（TLS 隐私错误）、国家烟草专卖局（503）、Logoed。
- **活站、全网未取到合格品牌图（保留字母兜底、后续人工补图）**：中国信通院、海澜之家、广东省人力资源和社会保障厅、tsup、KeyDB、Scrapling/Parsel、COPE、埋堆堆、票星球、灯塔专业版、洋码头、国家海洋环境预报中心。

注：电脑侧 curl 对部分 .gov.cn/直连 TLS 有 SNI 过滤，「电脑网络不可达」不等于站点已死——下线建议均须主聊换网络复核后再定夺。

## 分支与文件

- 分支 `feat/icon-deepdive2-1203`：本轮 1,030 个图标文件进 `apps/web-overlay/public/brand-icons/`（与 main 已有 403 个中的 19 个字节相同、已去重）。
- 证据：`~/workspace/verify-logs/icon-deepdive2-1203/`（引擎脚本、各波 results/qa-rejects、landing 计划、验收截图）。
- 遗留：全站 active null 494 中 453 为扩站三轮新增站，建议下一轮图标线按同一方法清零；19 个图标文件在途 PR 版与电脑实况版字节不同（上一轮遗留），相关 PR 合入后再跑对齐同步。
