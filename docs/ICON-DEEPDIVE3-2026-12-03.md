# 图标清零第三轮报告（2026-12-03）

William 令「保证每个网站都有图标，不要字母替代」。本轮目标：全站 active 站字母兜底清零（494 全清），死站确证后下线处置。

## 结论

**PASS**（核心目标达成；外链失效图标 68 站已全部处置，见「b11 收尾」）

- 字母兜底（active 且 icon_key 为空）：**494 → 0**
- 复算口径：`status='active' AND deleted_at IS NULL`，active 总数 6,678，本地图标 6,562，外链图标 116，空 0（2026-12-03 export-null.mjs 实测）
- 死站软删 2 站：Phind（停运确证）、七彩学科网（域名变质确证）
- 改址 7 站（urlfix，含尘锋 chenfeng.com → dustess.com）
- 外链失效图标修复：68 站全部处置（b8–b10 本地化 49 站 + b11 本地化 12 站 + 停放域名软删 10 站 − 重叠口径见 b11 节；Clacky AI 已在 b10 本地化）

## 落地批次（每批整库快照 + drift 核对，全部 drift=0、failed=0）

| 批次 | 内容 | 落地数 | 落地后 null |
|---|---|---|---|
| b1 | 453 新增站三波引擎 QA 通过 | 216 | 278 |
| b2 | 重取 + 手工 org 头像 + 修复轮 | 208 | 70（续落至 32） |
| b3 | CDP 裁切 + Wayback + sibling 直引 20 | 38 | 32→ |
| b4 | 36氪/拉勾/抽屉/三明治/刺猬 + 应用商店 9 + 猫眼本地化 | 16 | |
| b5 | 海澜（维基）/海洋预报/DPAC/建造网/盐业/IAMAC + 国徽 5 站 | 11 | |
| b6 | 群响/天桥/北京绿色交易所（CDX 归档 logo） | 3 | |
| b7 | 动漫之家（CSS 背景 logo）/尘锋（官网 favicon） | 2 | 1（七彩） |
| b8 | 外链失效本地化（定点候选 QA 通过） | 32 | — |
| b9 | LangGraph + 同簇 t2 图标 8 + 国徽 4（公务员局/12333） | 13 | — |
| b10 | Wayback favicon.svg/ico 4 站 | 4 | — |
| b11 | 外链残余 19 站定性处置 + 远程图标全量验活补漏 3 站 | 13 | — |

快照：每批 `data/backups/pre-icon-deepdive3-1203-*`（VACUUM INTO）；改址/软删前另有 `pre-icon-deepdive3-fix-*`。

## b11 收尾（2026-12-04 核验线补齐）

原 19 站外链残余逐站 CDP 渲染定性（电脑侧 Edge，证据 `discovery/ext5*`）：

- **停放域名软删 10 站**（GoDaddy 停放页截图确证 9 站 + Kacha 域名 lander 页确证）：Showrunner、RHTV、Lumina、JoyAI、MetaDig、likli、SkildArt、AI Photos、Flow Music、Kacha AI。软删走 bulk delete API（deleted_at，可恢复），落库前快照 `pre-icon-deepdive3-fix-*`。
- **本地化 8 站**：IOPaint（引擎熊脸图）、NLTK（书封面图）、Scopus（站内 favicon SC）、Cliclic AI（站内字标裁切）、fast.ai（站内字标裁切）、新华妙笔（Wayback 归档 logo，站点电脑侧网络不可达但文本搜索证实为新华社在营产品）、Red Skill（小红书真实产品，站内无 logo，用小红书品牌图标）、伊对 yidui.net（该域名自身 favicon 粉色播放键）。
- **改址 1 站**：Ardot ardot.ai（返回 JSON、非官网）→ ardot.tencent.com（腾讯设计 Ardot 官网，标题实测），图标取官网 apple-touch-icon。
- **远程图标全量验活**：67 个远程图标逐个实测，另发现 3 站失效并本地化：Canva（403 墙，DDG 缓存真实图标）、Loudly（站内 192px 图标）、国家数字图书馆（站内 favicon 提取 256 帧）。其余 45 个远程图标实测 200 且为真实图片。
- **仓库完整性补漏**：伊对 yidui.com 的图标文件 yidui-com.png 此前只在电脑侧存在、仓库缺失，本批补入分支（同名两条伊对记录去留仍待 William 复核，本批只补图标不删站）。
- b11 落地：plan 13、drift 0、failed 0（`landing/b11/landing-report.json`）；改址+软删 `landing/b11/fix-report.json`（urlfix 1/1、deletes 10/10）。
- 验收：:3005 首页 + /sites CDP 截图，b11 图标逐个 HTTP 200（证据 `discovery/accept-b11/`）。

## 方法与来源分布

- 453 新增站：第二轮引擎同法三波（og/own/header/google/manifest/DDG/GitHub/Wayback/sibling），chosen 444/453；联系表目视 QA 两轮剔除 228+102（og 横幅、错品牌哈希簇、GitHub Pages 默认 octocat、QR、照片等）
- 重取引擎：og 纵横比>1.6 淘汰、google <32px 淘汰、父域 sibling、HTML 内 GitHub org 推导、t2.gstatic 256
- GitHub org 头像：api.github.com → avatars.githubusercontent.com（43/44）
- CDP：Edge 直裁（长等待过 JS 挑战、证书忽略）、快照渲染、定点 clip（国徽取自 gov.cn 页眉裁切）
- Wayback：CDX favicon 快照、快照 HTML 图标链接、CDX 域名 logo 搜索、CSS 背景 logo 追溯（动漫之家 logo-new.png、北京绿色交易所 images2016/logo.png）
- 应用商店：iTunes Search API（洋码头/票星球/埋堆堆/灯塔/信通院/百老汇/扑克财经/二狗/红星美凯龙，逐个核对卖家与品牌，错配剔除）
- 维基：海澜之家 logo（upload.wikimedia.org 经 Wayback 取）
- 国徽：国家企业信用信息公示系统/国家烟草专卖局/广东省人社厅/全国特种设备公示/12333/国家公务员局等政务站统一用国徽（gov.cn 页眉裁切，完整国徽）

## 死站处置（双路确证：电脑侧 + 文本搜索复核）

| 站 | 处置 | 证据 |
|---|---|---|
| Phind | 软删 | 多源报道 2026-01-16 关闭，phind.com 返回 404 |
| 七彩学科网 | 软删 | Wayback 2025-07 快照为无关气体探测器模板站（深圳诺安智能），2022 快照为七彩资源网；原站内容已不存在，域名被转作模板站 |

软删走 `POST /api/sites/bulk {op:"delete", dryRun:false}`（deleted_at 软删，可恢复），落库前快照。

## 改址（urlfix，PATCH + 回读核对，2 站走守卫 DB 回退）

- 凯叔讲故事 kaishu.com → kaishustory.com
- 刺猬实习 ciweishi.com → ciweishixi.com
- 天津市住房公积金管理中心 gjj.tj.gov.cn → zfgjj.cn
- 全国特种设备公示信息查询平台 cnse.e-cqs.cn/ → cnse.e-cqs.cn/info-pub/pub
- 缺陷产品管理中心 DPAC dpac.org.cn → samrdprc.org.cn（标题同步改「市场监管总局缺陷产品召回技术中心」）
- 天津市公安局 gaj.tj.gov.cn → ga.tj.gov.cn
- 小裂变 / 尘锋 SCRM chenfeng.com → dustess.com（chenfeng.com 快照为新网阻断页，尘锋官网实为 dustess.com，标题「尘锋-企业微信服务商-官方网站」实测）

## 体积门禁（#302 教训纳入流程）

- 全部新图标 ≤256px、PNG optimize ≤120KB、SVG ≤50KB；超限 9 文件已缩图优化并覆盖电脑侧
- `node scripts/check-public-asset-size.mjs` EXIT=0（扫描 865 文件，0 超限）

## 门禁证据

- `pnpm mirror:web` 后 `node scripts/check-frontend-typecheck.mjs`：前端 tsc 0 错
- `pnpm typecheck`：5/5 通过
- 图标族定向 vitest（nav-icons、site-favicon-dark-tile、site-favicon-gradient、assets-icon-fallback、site-assets、site-asset-route）：6 文件 79 测试全过
- 验收：:3005 首页 + /sites 目录页 CDP 截图（卡片图标全为真实图标，无字母兜底）；抽样图标 HTTP 200（gov-emblem-cn.png、cdx-dmzj-com.png、dustess-com.png、f11-npmjs、pgvector-elephant.svg）

## 抓取路由与批准卡

- 全部批量抓取走电脑侧（SSH → 电脑 curl.exe/Node/Edge CDP），先 2 主机探针验证无批准卡再批量
- VM 网络只限已在用主机（GitHub、电脑 SSH）；文本查询用 browser.search（Wayback CDX 文本抓取被 403 拒绝后改电脑侧限速 CDX）
- **全程零批准卡**（无 browser.browse 开站）
- 电脑侧限制登记：github.com 本体 000（api.github.com/avatars/raw 可达）、部分 .gov.cn SNI 过滤、upload.wikimedia.org/postgresql.org 不可达（改走 Wayback）、Wayback 429 限速（限速+退避）

## 分支与文件

- 分支 `feat/icon-deepdive3-1203`（基 main ca028e8e8），图标进 `apps/web-overlay/public/brand-icons/`，新增 452 文件
- 与 #300/#301/第二轮 PR 文件重叠：本轮文件名均为新名（out-w*/final*-/f7-/af-/f9-/f11-/cdx-/clip-/gov- 等前缀），与 main 基线 403 文件零同名冲突（逐文件哈希比对：added 452、same 0、differs 0）；sibling 直引的既有图标文件已按需补入（cloudflare-com.png 等 11 个）
- 证据目录：`~/workspace/verify-logs/icon-deepdive3-1203/`（discovery/、icons/、landing/、各引擎脚本与 QA 联系表）

## 残留

- 外链失效图标：68 站已全部处置（b8–b11），无残余。远程图标余 45 个，2026-12-04 全量验活 200 且为真实图片（`discovery/remchk.out`）；后续巡检可再本地化以防外链失效，但不影响当前显示。
- 弱图标登记（真图标但清晰度低）：Cell 16px、抽屉 16px、三明治 16px、盐业 16px、国徽 70px 裁切、百合网手工裁切偏软、pgvector 用 PostgreSQL 大象（无官方 logo 资产，LogoHub 列大象为其标志）、tsup 用作者 egoist 头像（文档站无 favicon）、Universal Data Tool 用仓库 favicon（官网域名已成博彩站，未改址——建议后续核查该站去留）
- 12333 人社服务与国家社会保险公共服务平台同用国徽（均为人社政务站）

## 过程事故登记

- API :8787 曾挂死（进程在但端口不监听），重启恢复（先误从 apps/api 目录启动致空库，立即纠正从仓库根启动，真实库 6,689 站校验通过；误启产生的空库文件已登记待清理）
- VM 重启两次中断会话（archive-fav、cdx 进程续跑恢复，电脑侧进程与已落库数据不受影响）
- b2 首跑 plan 缺 iconKey 字段空转，补齐重跑 208/208
- 2026-12-04 b11 落地期间 :3005 Web 冻结（进程监听但不响应，连接堆积），按既定修法只重启 Web（taskkill 进程树后 `next dev -p 3005` 重起），API :8787 未动；重启后首页 200（2.1s）
- 电脑侧 `%TEMP%\icon3` 自产临时文件已于 2026-12-04 清理（含核验线 q3/q4/ext5*/remchk/accept 等脚本与 edge-accept 临时目录）；API 误启空库文件同批清理（见核验线终报登记）
