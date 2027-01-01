#!/usr/bin/env bash
# P0-CD-0 生产服务器只读取证 v2（Linux + Docker）
# 只读：不改文件、不装软件、不重启、不连数据库、不输出 env 值/密钥/连接串/完整命令行。
# v2 补漏：部署目录不再只猜固定路径——从 systemd WorkingDirectory、node 进程 cwd、
# nginx root 三处反推；补 SQLite 文件元数据、cron 元数据、release 软链接、磁盘余量；
# git 全程 --no-optional-locks，避免 status 刷新 index 写文件。
set +x
echo "=== 0. OS ==="
grep -E '^(NAME|VERSION|ID)=' /etc/os-release 2>/dev/null
uname -sr; date '+%Y-%m-%d %H:%M:%S %z'; hostname
command -v node >/dev/null 2>&1 && printf 'node=' && node --version 2>/dev/null
df -h / 2>/dev/null | tail -1

echo "=== 1. SYSTEMD SERVICES ==="
systemctl list-units --type=service --all --no-legend 2>/dev/null \
  | grep -Ei 'navhub|58q8|nginx|caddy|docker|containerd|postgres|(^|[^a-z])pm2' \
  | awk '{print $1, $3, $4, $5}'

echo "=== 2. SERVICE DETAILS ==="
for svc in navhub-api.service navhub-web.service nginx.service caddy.service docker.service; do
  if systemctl list-unit-files "$svc" --no-legend 2>/dev/null | grep -q "$svc"; then
    echo "--- $svc ---"
    systemctl show "$svc" -p LoadState -p ActiveState -p SubState -p MainPID \
      -p WorkingDirectory -p FragmentPath --no-pager 2>/dev/null
  fi
done

echo "=== 3. PROCESS NAMES ONLY ==="
ps -eo pid,ppid,comm --sort=pid | grep -Ei 'node|nginx|caddy|postgres|docker|containerd|pm2|traefik' | grep -v grep

echo "=== 4. LISTENING PORTS ==="
ss -lntp 2>/dev/null | grep -E ':(80|443|3000|8787|5432|6432)([[:space:]]|$)'

echo "=== 5. DEPLOYMENT DIRS (derived, not guessed) ==="
# 三个来源反推真实部署目录，固定路径只作兜底
derived=""
for svc in navhub-api.service navhub-web.service; do
  wd=$(systemctl show "$svc" -p WorkingDirectory --value 2>/dev/null)
  [ -n "$wd" ] && derived="$derived
$wd"
done
for pid in $(pgrep -x node 2>/dev/null); do
  cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null)
  [ -n "$cwd" ] && derived="$derived
$cwd"
done
if command -v nginx >/dev/null 2>&1; then
  roots=$(nginx -T 2>/dev/null | grep -E '^[[:space:]]*root[[:space:]]' \
    | sed -E 's/^[[:space:]]*root[[:space:]]+//; s/;[[:space:]]*$//')
  [ -n "$roots" ] && derived="$derived
$roots"
fi
dirs=$(printf '%s\n' "$derived" /opt/navhub /srv/navhub /var/www/navhub /app/navhub \
  | sed '/^$/d' | sort -u)
printf '%s\n' "$dirs" | sed 's/^/candidate=/'

echo "=== 6. GIT DEPLOYMENT SHA ==="
for dir in $dirs; do
  # 部署目录可能是子目录（如 apps/web），向上找两级 .git
  d="$dir"; hops=0
  while [ "$hops" -le 2 ] && [ -n "$d" ] && [ "$d" != "/" ]; do
    if git --no-optional-locks -C "$d" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
      echo "--- $d ---"
      printf 'branch='; git --no-optional-locks -C "$d" branch --show-current 2>/dev/null
      printf 'HEAD='; git --no-optional-locks -C "$d" rev-parse HEAD 2>/dev/null
      if [ -n "$(git --no-optional-locks -C "$d" status --porcelain 2>/dev/null)" ]; then
        echo "working_tree=dirty"; else echo "working_tree=clean"; fi
      break
    fi
    d=$(dirname "$d"); hops=$((hops+1))
  done
  # release 软链接：当前指向哪个版本目录
  if [ -L "$dir" ]; then printf 'symlink %s -> %s\n' "$dir" "$(readlink "$dir")"; fi
  parent=$(dirname "$dir")
  if [ -L "$parent/current" ]; then printf 'symlink %s/current -> %s\n' "$parent" "$(readlink "$parent/current")"; fi
done

echo "=== 7. DATABASE CLUES (metadata only) ==="
ps -eo pid,comm | grep -Ei 'postgres|sqlite' | grep -v grep
ss -lntp 2>/dev/null | grep -E ':(5432|6432)([[:space:]]|$)'
for dir in $dirs; do
  [ -d "$dir" ] || continue
  find "$dir" -maxdepth 3 -path '*/node_modules' -prune -o -type f \
    \( -name '*.sqlite' -o -name '*.sqlite3' -o -name '*.db' \) \
    -printf 'sqlite_file %TY-%Tm-%Td %TH:%TM | %s bytes | %p\n' 2>/dev/null | head -20
done

echo "=== 8. REVERSE PROXY ==="
for f in /etc/nginx/nginx.conf /etc/caddy/Caddyfile; do
  [ -f "$f" ] && stat -c '%n | size=%s | modified=%y' "$f" 2>/dev/null
done
command -v nginx >/dev/null 2>&1 && nginx -v 2>&1 | head -1
nginx -T 2>/dev/null \
  | grep -E '^[[:space:]]*(listen|server_name|upstream|proxy_pass|root)[[:space:]]' \
  | sed -E -e 's#(https?://)[^/@[:space:]]+@#\1[REDACTED]@#g' -e 's#[?&][^[:space:]]*##g' \
  | head -80

echo "=== 9. BACKUP METADATA + SCHEDULE CLUES ==="
backup_dirs="/var/backups/navhub /opt/navhub/backups /srv/navhub/backups"
for dir in $dirs; do backup_dirs="$backup_dirs $dir/backups $(dirname "$dir")/backups"; done
for dir in $(printf '%s\n' $backup_dirs | sort -u); do
  if [ -d "$dir" ]; then
    echo "--- $dir ---"
    find "$dir" -maxdepth 2 -type f -printf '%TY-%Tm-%Td %TH:%TM | %s bytes | %p\n' 2>/dev/null | sort -r | head -20
  fi
done
systemctl list-timers --all --no-pager 2>/dev/null | grep -Ei 'backup|navhub|postgres|sqlite'
for f in /etc/crontab /etc/cron.d/*; do
  [ -f "$f" ] && stat -c 'cron_file %n | size=%s | modified=%y' "$f" 2>/dev/null
done

echo "=== 10. DOCKER (if present) ==="
if command -v docker >/dev/null 2>&1; then
  docker version --format 'Client={{.Client.Version}} Server={{.Server.Version}}' 2>/dev/null
  docker compose ls --all 2>/dev/null
  docker ps --no-trunc --format 'ID={{.ID}} NAME={{.Names}} IMAGE={{.Image}} STATUS={{.Status}} PORTS={{.Ports}}'
  # 名字不一定叫 navhub：按 name/image 宽匹配再逐个取安全字段
  for id in $(docker ps -q); do
    name_image=$(docker inspect --format '{{.Name}} {{.Config.Image}}' "$id" 2>/dev/null)
    printf '%s' "$name_image" | grep -Eiq 'navhub|58q8|nav|web|api|postgres' || continue
    docker inspect --format 'Name={{.Name}} Image={{.Config.Image}} ImageID={{.Image}} Status={{.State.Status}} StartedAt={{.State.StartedAt}} RestartCount={{.RestartCount}} Ports={{json .NetworkSettings.Ports}} Mounts={{range .Mounts}}{{.Type}}:{{.Source}} -> {{.Destination}}; {{end}}' "$id" 2>/dev/null
    docker inspect --format 'Revision={{index .Config.Labels "org.opencontainers.image.revision"}} Version={{index .Config.Labels "org.opencontainers.image.version"}}' "$id" 2>/dev/null
    # 只输出变量名，绝不输出值
    docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null \
      | cut -d= -f1 | sort -u | sed 's/^/ENV_NAME=/'
  done
  docker volume ls --format '{{.Name}}' | grep -Ei 'navhub|58q8|postgres|db|data'
  docker images --no-trunc --format 'REPOSITORY={{.Repository}} TAG={{.Tag}} ID={{.ID}} CREATED={{.CreatedAt}}' \
    | grep -Ei 'navhub|58q8'
fi
echo "=== END READ-ONLY EVIDENCE v2 ==="
