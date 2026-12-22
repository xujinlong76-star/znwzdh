# 每小时维护 2026-12-22 02:28 CST 周期——图标/manifest/theme-color 信号面深查与同源修复（#844）

SEO/流量第一优先。切片区别于 01:28 载荷构成、01:47 robots/noindex/sitemap：
本轮查站点图标 / manifest / theme-color 信号面——线上 head 声明、manifest
字段与图标文件实测、快捷方式目标，并与 main 代码对照。认领评论 7922465091。
采集 2026-12-22 02:28–02:45 CST，curl 实测线上旧部署，流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 275、
  open issue 4；dependabot alerts 0；CodeQL open 11（均已有修复 PR 在途）；
  runner 4/4 online 空闲。#1019 仍 open、mergeable_state=clean，居验收队首
  未合入（regen 未触发）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页 200/813,911B，/api/health 200，robots.txt 200/200B，
  sitemap.xml 200/895,331B。main 与线上分叉未裁决，禁止互覆。

## 图标/manifest 面（线上旧部署）

- head 声明齐全：theme-color 浅 `#ffffff`/深 `#090d16` 双档、
  manifest `/manifest.webmanifest`、apple-mobile-web-app-title「山羊胡导航」、
  icon `/icons/icon-192.png`、apple-touch-icon `/icons/apple-touch-icon.png`。
- manifest 200/842B `application/manifest+json`：name/short_name「山羊胡导航」、
  start_url/scope `/`、display standalone、lang zh-CN、background `#ffffff`、
  theme_color `#378ADD`；icons 192/512/maskable-512 三档均 200 且实测尺寸
  与声明一致（192×192/512×512 PNG，apple-touch 180×180）；shortcuts
  /hot、/tags、/favorites、/offline 均 200（main 代码已另加 /scenes）。
- /favicon.ico 200/2,745B；/favicon.svg、根级 /apple-touch-icon.png 等
  未声明路径 404 属正常（声明走 /icons/ 前缀）。无 screenshots 字段，
  非安装必需，不凑单。

## 发现与修复（成品度攻坚：契约不一致）

layout.tsx 注释称 meta theme-color「与 manifest.theme_color 一致」，实际
三处分裂：meta 浅色写死 `#ffffff`、manifest 默认 `#378ADD`、后台
`appearance.themeColor` 只进 manifest 不进 meta——后台改品牌色后浏览器
外壳色与 PWA 安装色不一致。本轮同源修复：

1. `layout.tsx`：`loadRootMetadataInputs`（既有 'use cache' 元数据链）
   带出 themeColor；静态 `viewport` 导出改 `generateViewport`，浅色档
   `themeColor ?? '#ffffff'`，深色档 `#090d16` 不变。
2. `manifest.ts`：默认 theme_color `#378ADD` → `#ffffff`，与浅色 meta /
   background_color 对齐；后台配置时两处同源跟随。
3. 后台站点设置 themeColor 输入占位符同步 `#ffffff`。
4. `docs/wiki/03-web.md` Manifest 行过时描述（称静态值/主题色 #378ADD/
   快捷方式缺两项）按现行代码修正。
5. 新增守卫测试 `pwa-theme-color-consistency.test.ts` 钉死同源口径。

本地验证：四文件 esbuild 语法通过；守卫断言以脚本对改后源码模拟全过。
完整套件待 PR CI（main 继承红已知，queued/pending 不算通过）。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与迁移
台账 CSV；部署三门解锁与服务器重部署；CRON_SECRET 对齐；IndexNow
secret；AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；llms.txt #860 裁决。

## 下一轮

继续 SEO 第一优先轮换未覆盖面；main 移动或 #1019 合入后优先复测
regen job 与验收队首，滚动解锁新 dirty。

八态：研究/方案完成（图标/manifest 实测）；开发完成（同源修复 4 文件 +
守卫测试）；测试本地语法/断言模拟通过、CI 待终局不冒充通过；已创建 PR
（本单）；独立复核即本轮工作；用户验收待。
