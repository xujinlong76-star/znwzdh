# 站点截图采集管线（U-5，2026-12-03）

详情页截图槽此前只有占位：`sites.screenshot_key` 字段存在但无写入方。
本管线补齐「采集 → 验收 → 落盘 → 写 key → 详情渲染」全链，电脑恢复后
可直接跑全量 6,689 站首采。

## 契约

- `sites.screenshot_key` 存浏览器侧同源路径 `/api/hub/assets/screenshots/<siteId>-<hash8>.jpg`
  （web 的 `/api/hub/*` 代理转发到中枢 `GET /api/assets/screenshots/:file`，
  与图标代理同口径；#308 决策五件套截图槽的 `screenshotSrc` 接受 `/` 前缀，逐字兼容）。
- 资产文件落在中枢数据目录 `NAVHUB_SCREENSHOT_DIR`（默认 `./data/screenshots`），不进 git。
- 单图口径：1280×800 视口 @0.5 → 640×400 JPEG；体积上限 120KB
  （与 `check-public-asset-size` 的 `screenshotKb`、品牌图标上限同口径）。
  采集端降质阶梯 72 → 50 → 缩放 0.35；上传端按同口径验收，超限回 422 不落盘。
- 失败只写登记表 `screenshot_captures`（错误、连续失败数、退避），绝不写
  `screenshot_key`——无图站保持「图标 + 暂无截图」真实占位。
- 到期口径：从未采过立即到期；失败退避 6h×2^(n-1)（上限 14 天）；
  成功截图 90 天后到期刷新，刷新失败保留旧图。

## 入口

| 入口 | 用途 |
|---|---|
| `scripts/screenshot-capture.mjs` | 批量 worker：到期清单 → CDP 采集 → 中枢回写。`--until-done` 跑到清单为空 |
| 任务 `screenshot_capture` | 站内每日任务（100 站/轮），连 `NAVHUB_SCREENSHOT_CDP_URL` 指向的浏览器；未配置时诚实跳过 |
| `GET /api/admin/screenshots/due` | 到期清单 + 覆盖统计（worker 与人工核查共用） |
| `POST /api/admin/sites/:id/screenshot` | 上传真图（验收过才落盘写 key） |
| `POST /api/admin/sites/:id/screenshot/failure` | 登记失败 |
| `DELETE /api/admin/sites/:id/screenshot` | 清除截图（key + 文件 + 登记） |

## 电脑恢复后全量首采（6,689 站）

在电脑实况树执行（中枢 :8787 在跑时）：

```bat
set NAVHUB_ADMIN_TOKEN=<管理员凭据>
node scripts\screenshot-capture.mjs --api http://127.0.0.1:8787 ^
  --chrome-path "C:\Program Files\Google\Chrome\Application\chrome.exe" ^
  --limit 200 --concurrency 3 --until-done
```

- 中断安全：随时 Ctrl+C，下轮按到期口径续采，已采站不会重采。
- 失败站自动退避，不会卡住整轮；终局看覆盖统计 `captureFailed` 清单逐站处置。
- 之后日常刷新交给站内任务：给中枢配 `NAVHUB_SCREENSHOT_CDP_URL`
  指向常驻 Chrome 的调试端点即可（每日 100 站、90 天 TTL 稳态约 74 站/天）。

## 安全口径

- SSRF：导航前与重定向后双复核目标主机（`isBlockedIp` 同源防线），
  私网/保留地址拒绝采集。`--allow-private` / `NAVHUB_SCREENSHOT_ALLOW_PRIVATE`
  只供本地样本验证，生产禁用。
- 资产读面：强缓存 + ETag + `Content-Security-Policy: sandbox` + nosniff；
  文件名含内容哈希，换图必换名。
- 写面全部 admin scope；写路由契约已绑定（`RESPONSE_SCHEMA_BINDINGS`）。

## 样本验证（2026-12-03，VM 隔离栈）

5 个本地样本站（4 个真实页面 + 1 个死站）：worker 真采集 4 成功、
1 失败登记（`navigate: net::ERR_UNSAFE_PORT`，key 保持 null）；
任务路径删图重采成功；详情页 CDP 验收真图渲染（naturalWidth=640）
与死站占位两态均过。证据：`~/workspace/verify-logs/screenshot-pipeline-1203/`。
