# IndexNow 运维说明（W283）

> 目的：让「每周全站收录推送」从「绿但空转」变成可见、可查、可配。
> 本文只讲配置与排障；**任何 secret 值都不写进仓库、不写进文档、不进日志**。

## 0. 现状（命令可核）

```
$ git ls-files scripts/indexnow-submit.mjs scripts/gen-indexnow-key.mjs
scripts/indexnow-submit.mjs
scripts/gen-indexnow-key.mjs
$ node scripts/gen-indexnow-key.mjs --json      # 只输出 {"key": "..."}，不落盘
$ grep -n 'cron:' .github/workflows/indexnow.yml
20: cron: '23 3 * * 1'   # 每周一 03:23 UTC
```

- 应用运行时已有「新增视频落地页」推送链（video-harvest cron → submitUrlsToIndexNow），但站点/分类/标签/合集等全站 sitemap 页由 `indexnow.yml` 每周兜底。
- `indexnow.yml` 缺 `NAVHUB_INDEXNOW_KEY` 时走优雅跳过（作业绿、0 提交）——这是「绿但空转」。W283 加了推送回执：提交数=0 显式 `::notice title=IndexNow 空转`。

## 1. 配 key（用户在浏览器完成，运维不代劳、不碰凭据）

1. 生成 key（本机、不落盘）：
   ```
   node scripts/gen-indexnow-key.mjs
   ```
   输出一枚 32 位 hex key（符合 IndexNow 8–128 位字母数字要求），并打印配置步骤。
2. **GitHub Actions Secret**：仓库 → Settings → Secrets and variables → Actions → New repository secret
   - 名称：`NAVHUB_INDEXNOW_KEY`
   - 值：第 1 步生成的 key
3. **站点运行时环境变量**：在部署平台设置 `NAVHUB_INDEXNOW_KEY` 为同一串 key，使 `GET /indexnow-key.txt` 返回它（协议要求 keyLocation 可公开访问；路由见 `apps/web-overlay/src/app/indexnow-key.txt/route.ts`，运行时读 env、改 env 重启即生效）。
4. **仓库 Variables**（公开值，非 Secret）：`NAVHUB_SITE_URL` = 站点根 origin（如 `https://nav.example`，不带尾斜杠）。`ci.yml` 已用 vars 口径，保持一致。

> 注意：第 2、3 步是两处独立配置（CI 侧 Secret 用于签名提交，站点侧 env 用于 keyLocation 校验）。缺任一都会导致引擎拒绝；workflow 会在缺 CI Secret 时跳过、在提交被拒时变红。

## 2. 验证（发真推送前先演练）

```
# 手动演练：Actions → IndexNow 全站提交 → Run workflow，勾选 dryRun
# 等价本地命令（dry-run 不需要 key，配 key 前即可对账）：
NAVHUB_SITE_URL=https://nav.example node scripts/indexnow-submit.mjs --dry-run
```
dry-run 只读两个 sitemap 对账：同 host 过滤（异 host/非法条目丢弃并计数打印）、去重、分批预览，不发推送请求。真推才校验 `NAVHUB_INDEXNOW_KEY`。`NAVHUB_SITE_URL` 必须与 sitemap loc 的规范域名同口径（www），否则条目会被全量丢弃并以非零退出显式报错，不会整批被引擎拒绝。推送成功 ≠ 收录，读数以站长平台为准。

## 3. 周存档与回执

- **推送回执**：真提交后从输出解析提交数；0 提交发 `::notice title=IndexNow 空转`，非 0 发 `::notice title=IndexNow 推送`。
- **lastmod 覆盖率**：每周把 `sitemap.xml` 的 `<loc>` / `<lastmod>` 计数与覆盖率写入 `indexnow-lastmod.txt`，随 `indexnow-weekly` artifact 归档 30 天。口径 = 两标签计数比，缺站点地址记 `status=skipped`。
- **SEO 周体检**：`seo-audit-weekly.yml` 每周二 03:41 UTC 跑 `seo-audit.mjs --json --no-fail`，报告随 `seo-weekly-report` artifact 归档 14 天。`--no-fail` 只归档不阻塞发布；真门禁仍是 `ci.yml` 的 `seo-audit-prod` 手动作业。

## 4. 排障

| 现象 | 原因 | 处置 |
|---|---|---|
| 作业绿但 0 提交 | 未配 Secret 或 sitemap 空 | 看推送回执 notice；按 §1 配 key / 查 `NAVHUB_SITE_URL` 的 sitemap |
| 提交 403 | keyLocation 未返回 key | 查站点 `/indexnow-key.txt` 运行时 env 是否配、是否返回 key 本身 |
| lastmod 覆盖率 0 | sitemap 未带 `<lastmod>` | 属 sitemap 生成侧问题，找前端/存储，不在本 workflow 修 |
| SEO 周体检 skipped | 未配 `NAVHUB_SITE_URL` | 按 §1 第 4 步配仓库 Variables |

## 5. 边界

运维不保存、不打印、不提交任何 key 值；写 GitHub Secrets 一步由用户在浏览器完成。本说明不含任何真实凭据。
