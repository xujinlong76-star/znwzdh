#!/usr/bin/env bash
# NavHub 在宝塔（aaPanel）服务器上的部署 / 修复脚本
#
# 适用：CentOS 7 + 宝塔 8/9（面板代码里 13.2.0），站点已存在（本脚本只改配置，不建站点）
# 作用：把站点变成「宝塔反向代理」形态 —— 站点目录、反向代理都由面板自己的接口写入，
#       面板的「网站 / 反向代理」页面能看到、能改、能停，重存配置也不会丢。
#
# 用法：
#   bash install.sh                    # 用默认值（58q8.com → /www/wwwroot/www.58q8.com）
#   SITE=foo.com SITE_ID=12 bash install.sh
#
# 前置：站点目录里已经有 web/ api/ data/ prod.env docker-compose.yml

set -euo pipefail

SITE="${SITE:-58q8.com}"
SITE_ID="${SITE_ID:-7}"
SITE_PATH="${SITE_PATH:-/www/wwwroot/www.58q8.com}"
TARGET="${TARGET:-http://127.0.0.1:3000}"

PANEL=/www/server/panel
PY=$PANEL/pyenv/bin/python
NGINX=/www/server/nginx/sbin/nginx
CONF=$PANEL/vhost/nginx/$SITE.conf
PROXY_DIR=$PANEL/vhost/nginx/proxy/$SITE

say() { printf '\033[36m[%s]\033[0m %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { printf '\033[31m[FAIL]\033[0m %s\n' "$*" >&2; exit 1; }

# ---------- 0. 前置检查 ----------
say "检查前置条件"
[ -d "$SITE_PATH" ] || die "站点目录不存在：$SITE_PATH"
[ -f "$SITE_PATH/prod.env" ] || die "缺少 $SITE_PATH/prod.env（从 prod.env.example 复制并填值）"
[ -f "$SITE_PATH/docker-compose.yml" ] || die "缺少 $SITE_PATH/docker-compose.yml"
command -v docker >/dev/null || die "未安装 docker"
docker image inspect node:24-bookworm-slim >/dev/null 2>&1 || die "缺少镜像 node:24-bookworm-slim，先执行：docker pull node:24-bookworm-slim"

# ---------- 1. 起容器 ----------
say "启动容器（compose）"
cd "$SITE_PATH"
docker compose -f docker-compose.yml up -d
sleep 15
curl -sf -o /dev/null -m 10 http://127.0.0.1:8787/api/health || die "后端 8787 未就绪，看：docker logs navhub-api"
curl -sf -o /dev/null -m 15 http://127.0.0.1:3000/ || die "前端 3000 未就绪，看：docker logs navhub-web"

# ---------- 2. 交给面板：改站点目录 + 建反向代理 ----------
say "调用面板接口：设置站点目录 + 创建反向代理"
cat > /tmp/navhub_bt_setup.py <<'PY'
import sys, json, os
sys.path.insert(0, '/www/server/panel'); sys.path.insert(0, '/www/server/panel/class')
os.chdir('/www/server/panel')
import public, panelSite

SITE = os.environ['NAVHUB_SITE']; SITE_ID = os.environ['NAVHUB_SITE_ID']
PATH = os.environ['NAVHUB_SITE_PATH']; TARGET = os.environ['NAVHUB_TARGET']
ps = panelSite.panelSite()

g = public.dict_obj(); g.id = int(SITE_ID); g.path = PATH
print('SetPath ->', ps.SetPath(g))

exists = False
try:
    q = public.dict_obj(); q.sitename = SITE
    data = ps.GetProxyList(q)
    for it in (json.loads(data) if isinstance(data, str) else data) or []:
        if isinstance(it, dict) and it.get('proxyname') == 'navhub':
            exists = True
except Exception as e:
    print('GetProxyList warn:', e)

if not exists:
    g2 = public.dict_obj()
    g2.proxyname = 'navhub'; g2.sitename = SITE; g2.proxydir = '/'
    g2.proxysite = TARGET
    # todomain 就是 proxy_set_header Host 的值；留空会生成一个空的 Host 头
    g2.todomain = '$host'
    g2.type = '1'; g2.cache = '0'; g2.subfilter = '[]'
    g2.advanced = '0'; g2.cachetime = '0'; g2.nocheck = '1'
    print('CreateProxy ->', ps.CreateProxy(g2))
else:
    print('反向代理 navhub 已存在，跳过')
PY

NAVHUB_SITE="$SITE" NAVHUB_SITE_ID="$SITE_ID" NAVHUB_SITE_PATH="$SITE_PATH" NAVHUB_TARGET="$TARGET" \
  "$PY" /tmp/navhub_bt_setup.py || die "面板接口调用失败"

# ---------- 3. 兜底修补（面板的已知缺口）----------
say "校验配置并补齐面板没写对的部分"
[ -d "$PROXY_DIR" ] || die "面板未生成反向代理文件：$PROXY_DIR"

python3 - "$SITE" "$CONF" "$PROXY_DIR" <<'PY'
import sys, re, glob, os
site, conf_path, proxy_dir = sys.argv[1], sys.argv[2], sys.argv[3]

files = glob.glob(os.path.join(proxy_dir, '*.conf'))
if not files:
    sys.exit('反向代理配置文件不存在')
p = files[0]
s = open(p, encoding='utf-8').read()

# 1) Host 为空会导致上游拿不到域名
s = re.sub(r'proxy_set_header\s+Host\s*;', 'proxy_set_header Host $host;', s)
if 'X-Forwarded-Proto' not in s:
    s = s.replace(
        'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
        'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n'
        '    proxy_set_header X-Forwarded-Proto $scheme;\n'
        '    proxy_set_header X-Forwarded-Host $host;')
# 2) 面板默认会 add_header Cache-Control no-cache，覆盖掉 Next 自己的缓存头
s = re.sub(r'\n    #Set Nginx Cache.*?\n\}\n', '\n}\n', s, flags=re.S)
open(p, 'w', encoding='utf-8').write(s)
print('代理配置已修补:', os.path.basename(p))

# 3) 面板只在 include enable-php- 处插入代理 include；
#    纯静态站点（版本 00）没有那行，include 会漏挂 —— 这里补齐
c = open(conf_path, encoding='utf-8').read()
if 'vhost/nginx/proxy/%s/' % site not in c:
    anchor = '    access_log  /www/wwwlogs/%s.log;' % site
    line = ('\n    #引用反向代理规则，注释后配置的反向代理将无效\n'
            '    include /www/server/panel/vhost/nginx/proxy/%s/*.conf;\n' % site)
    if anchor in c:
        c = c.replace(anchor, line + '\n' + anchor, 1)
    else:
        c = c.rstrip()[:-1] + line + '\n}\n'
    open(conf_path, 'w', encoding='utf-8').write(c)
    print('已挂载反向代理 include')
else:
    print('include 已存在')
PY

"$NGINX" -t || die "nginx 配置校验失败，检查 $CONF 与 $PROXY_DIR"
"$NGINX" -s reload
sleep 2

# ---------- 4. 自检 ----------
say "自检"
code=$(curl -sk -o /dev/null -w '%{http_code}' -m 20 --resolve "$SITE:443:127.0.0.1" "https://$SITE/" || true)
echo "  https://$SITE/ -> $code"
[ "$code" = "200" ] || die "站点未返回 200，查看 /www/wwwlogs/$SITE.error.log 与 docker logs navhub-web"

say "完成。面板「网站 → $SITE → 反向代理」现在能看到 navhub，重启/改配置都在面板里操作。"
say "容器：docker compose -f $SITE_PATH/docker-compose.yml [ps|logs|restart]"