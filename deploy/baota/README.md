# 宝塔面板部署（www.58q8.com）

这套目录把 NavHub 部署成**宝塔能完全管理**的形态：站点目录、反向代理、证书都由面板自己的接口写入，面板 UI 里能看到、能改、能停，重存站点设置也不会把配置冲掉。

## 为什么不是在服务器上直接跑 Node

宿主是 CentOS 7.9（glibc 2.17），而 Next 16 / Node 24 需要 glibc ≥ 2.28，直接装 Node 起不来。

也不能在服务器上 `next build`：机器只有 1.7G 内存、可用约 500MB，构建会 OOM 并把同机的 MySQL 一起拖死。

所以：**在别处构建产物，服务器只用容器跑**。

## 目录约定

```
/www/wwwroot/www.58q8.com/     ← 站点目录（面板「网站」里显示的就是它）
├── web/          Next.js standalone 产物（server.js + .next + 自带 node_modules）
├── api/          main.mjs + better-sqlite3 / sqlite-vec 原生依赖
├── data/         navhub.db
├── prod.env      环境变量（600 权限）
└── docker-compose.yml
```

容器用 `network_mode: host` 占用宿主 `127.0.0.1:3000`（web）和 `127.0.0.1:8787`（api），不对外暴露端口；nginx 只反代 3000。

## 一次性部署

1. 构建产物（在有 4G 内存的构建机上）：

```bash
cd 源码镜像
pnpm install --frozen-lockfile --filter "./apps/web" --filter "./apps/api" --filter "@navhub/core"

# 后端单文件
node_modules/.bin/esbuild apps/api/src/main.ts --bundle --platform=node --target=node22 \
  --format=esm --outfile=apps/api/dist/main.mjs \
  --external:better-sqlite3 --external:sqlite-vec --external:onnxruntime-node \
  --external:@huggingface/transformers \
  --banner:js="import{createRequire as __navhubCR}from'node:module';const require=__navhubCR(import.meta.url);"

# 前端
cd apps/web && NAVHUB_WEB_STANDALONE=1 STORAGE_ADAPTER=http \
  NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 pnpm build
```

> 构建时后端必须在跑（同机 8787）。后端不在线时数据读取会进入「连接冷静期」，`/videos` 的 `'use cache'` 参数在预热与预渲染两轮不一致，构建直接失败。

2. 服务器上准备目录：

```bash
mkdir -p /www/wwwroot/www.58q8.com/{web,api,data}
# 上传：standalone/* → web/ ；.next/static → web/apps/web/.next/static ；main.mjs → api/
cp deploy/baota/prod.env.example /www/wwwroot/www.58q8.com/prod.env
chmod 600 /www/wwwroot/www.58q8.com/prod.env   # 填好密钥
cp deploy/baota/docker-compose.yml /www/wwwroot/www.58q8.com/
cp deploy/baota/install.sh /root/ && bash /root/install.sh
```

`install.sh` 会：起容器 → 调面板接口把站点目录指到新路径 → 建反向代理 → 补面板漏掉的 include 与请求头 → 校验并 reload → 自检 200。

## 面板里的日常操作

| 想做的事 | 面板位置 |
|---|---|
| 重启 / 看日志 | 网站 → 58q8.com → 反向代理；或 `docker compose -f /www/wwwroot/www.58q8.com/docker-compose.yml restart web` |
| 改反代目标、开关缓存 | 网站 → 反向代理 → navhub → 编辑 |
| 改请求头 | 反向代理 → 编辑配置文件（直接改 `proxy/58q8.com/*.conf`） |
| 续 SSL / 改目录 | 网站 → 设置（保存后代理仍在，已回归验证） |

## 面板的三个坑（脚本已兜住）

1. **`Host` 头为空**：`CreateProxy` 的 `todomain` 不填，生成的是 `proxy_set_header Host ;`，上游拿不到域名。必须设成 `$host`。
2. **代理 include 漏挂**：面板只在 `include enable-php-` 那一行位置插入 `include .../proxy/<站点>/*.conf;`。纯静态站点（PHP 版本 00）没有这行，代理文件生成了但没被引用，站点表现为原来的静态 404。
3. **`add_header Cache-Control no-cache`**：面板默认给整站加这个头，会覆盖 Next 自己的 `s-maxage`，让所有页面都退化成不缓存。

## 小内存机器必须关的调度器

`src/lib/video-health-scheduler.ts` 与 `video-harvest-scheduler.ts` 在 2 核 1.7G 的机器上把事件循环阻塞过 **126 秒**（日志里 `[EventLoopWatchdog]`），表现为站点间歇性卡死。

`prod.env` 里已关：`VIDEO_HEALTH_SWEEP_ENABLED=false`、`VIDEO_HARVEST_SCHEDULER_ENABLED=false`。要恢复巡检，改用面板的计划任务外部触发 `/api/cron/video-health-sweep`。

## 后台登录

入口 `https://www.58q8.com/admin`，未登录会被 307 到 `/auth/signin?callbackUrl=%2Fadmin`，登录后回跳原路径。

当前管理员凭证：

- 账号 `admin@navhub.local`
- 初始密码 `7216a07882c7f0bf`

登录能通过，需要四条同时成立（少一条就是 403 / 进不去）：

1. `NAVHUB_ADMIN_IDS` 里是这个邮箱（只认邮箱格式，不认用户名或 id）
2. 该账号 `email_verified=1`（`NAVHUB_AUTH_REQUIRED=true` 时未验证账号被拒）
3. `NAVHUB_CORS_ORIGINS` 包含站点源 —— 缺它时**所有写方法**（含登录）返回 `403 Origin 不在允许列表中`
4. `NAVHUB_AUTH_REQUIRED=true` 下必须带 `NAVHUB_IDENTITY_SECRET` / `NAVHUB_BOOTSTRAP_TOKEN`

改密码（把 `<旧>` `<新>` 换掉，`-b` 换成浏览器 cookie 或先登录拿到的会话）：

```bash
curl -sS -X POST https://www.58q8.com/api/auth/change-password \
  -H 'Content-Type: application/json' -H 'Origin: https://www.58q8.com' \
  -b '<会话 cookie>' \
  -d '{"currentPassword":"<旧>","newPassword":"<新，至少 8 位>"}'
```

重建 / 重置管理员走项目自带的播种路径，三步缺一不可：

```bash
# prod.env 里临时加：NAVHUB_E2E_ADMIN_SEED=1  NAVHUB_E2E_PROD=1  NAVHUB_E2E_ADMIN_PASSWORD=<新口令>
# 播种是幂等的：邮箱已存在就直接跳过，不会重置口令。要真正重建必须先删行，
# 且必须同时删 better-auth 的 user 表与项目的 users 表（只删前者会撞 UNIQUE constraint failed: users.email）
docker compose -f /www/wwwroot/www.58q8.com/docker-compose.yml restart api
# 播种成功后再把上面三个变量删掉，避免生产长期留着一个 E2E 入口
```

### 登录回跳的坑（已在代码里修）

反代后面 `req.url` 的 origin 是容器内地址，用它拼回跳地址会得到 `https://localhost:3000/admin`，登录页的同源校验会把它丢掉、只回落到 `/admin`（深层路径丢失）。

源码 `apps/web/src/proxy.ts` 的 `guardAdmin()` 已改为只传相对路径：

```ts
const callbackUrl = `${req.nextUrl.pathname}${req.nextUrl.search}`
```

注意 `apps/web-overlay/src/proxy.ts` 有同名副本，两份要一起改；实际参与构建的是 `apps/web/src/proxy.ts`。

## 首页出现「导航数据暂时取不到，下面是兜底内容」

这是**构建期固化**的降级，不是运行时故障——页面照样 200、卡片照样显示，但顶部一直挂着那条提示。

成因链：

1. 首页 `/` 是预渲染页，`loadHomeData()` 在构建时就读导航数据并算好 `degraded`；
2. 构建机上的后端没有数据（或不在线）→ 读失败 → 回落构建期基线并把 `degraded` 写成 `true`；
3. 这个 `true` 被烘进 `index.html`，运行时直接把这个文件发出去，**不会自己变好**。

所以构建时后端必须连**真实库**在线。构建机上的做法：

```bash
scp root@8.140.52.52:/www/wwwroot/www.58q8.com/data/navhub.db /tmp/navhub.db
scp root@8.140.52.52:/www/wwwroot/www.58q8.com/prod.env /tmp/api.env
sed -i 's#^NAVHUB_SQLITE_PATH=.*#NAVHUB_SQLITE_PATH=/tmp/navhub.db#' /tmp/api.env
node --env-file=/tmp/api.env apps/api/dist/main.mjs &      # 先让 8787 有数据
# 确认有 6676 条再构建
cd apps/web && rm -rf .next && set -a && . /tmp/api.env && set +a && \
  NAVHUB_WEB_STANDALONE=1 STORAGE_ADAPTER=http \
  NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 pnpm build
# 产物自检（必须为 0）
grep -c '导航数据暂时取不到' .next/server/app/index.html
```

**不要**在服务器上删 `index.html` 逼运行时重新生成：这台机器只有 1.7G 内存，现场渲染 6676 条会把内存打满、load 冲到 40、连带 SSH 都连不上（实测卡死约 3 分钟）。

构建期另外两个坑：

1. `news-item-card.tsx` 原来把 `now = Date.now()` 写成默认参数，Next 16 在预渲染时直接判失败（`Next.js encountered the unstable value Date.now() in a Client Component`）。已改为：不传 `now` 时显示绝对时间，只有上游显式传值才算相对时间。
2. 整包 `navigation.json` 已涨到 ~5MB，超过 Next Data Cache 单条目 2MB 上限（`Failed to set Next.js data cache ... over 2MB`），这条读不会进缓存、每次重新拉。分片读齐备时不会走整包，属已知隐患，要彻底解决得让中枢把整包继续瘦身。

## 只改前端代码时怎么更新

不用重传整包，只换 standalone 产物：

```bash
# 构建机（apps/web 下）
NAVHUB_WEB_STANDALONE=1 STORAGE_ADAPTER=http NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 pnpm build

rm -rf /tmp/webpkg && mkdir /tmp/webpkg
cp -a .next/standalone/. /tmp/webpkg/
mkdir -p /tmp/webpkg/apps/web/.next && cp -a .next/static /tmp/webpkg/apps/web/.next/static
cp -a public /tmp/webpkg/apps/web/public
tar czf /tmp/web-new.tar.gz -C /tmp/webpkg .

# 服务器
cd /www/wwwroot/www.58q8.com && rm -rf web.new && mkdir web.new \
  && tar xzf /tmp/web-new.tar.gz -C web.new \
  && mv web web.old-$(date +%m%d-%H%M) && mv web.new web \
  && docker compose restart web
```

`web.old-*` 留着回滚，确认没问题再删（约 187M）。

## 回滚

```bash
docker compose -f /www/wwwroot/www.58q8.com/docker-compose.yml down
# 站点目录改回旧路径：面板 网站 → 设置 → 网站目录
# 反向代理：面板 网站 → 反向代理 → 删除 navhub
```

面板侧改动都有备份：`/www/server/panel/vhost/nginx/58q8.com.conf.bak-btfix-*`、`nginx.conf.bak-*`。