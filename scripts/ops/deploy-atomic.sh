#!/usr/bin/env bash
# 58q8.com 原子切换与回滚脚本（供 CI/CD 与运维人工调用）
# 严格遵循 /www/wwwroot/www.58q8.com/DEPLOY_RULES.md 铁律：
#   - 部署前执行 rollback-point.sh（SQLite 在线 .backup + .next 回滚包）
#   - API 若 SHA256 与线上完全一致则跳过无意义重启
#   - Web 走 .stage -> .next 原子替换，完成后立即清除 .next-bak 与 /tmp 临时包
#   - 容器就绪探活通过后再清理 Nginx 代理缓存并本地预热，实现零 502 窗口
#   - 任一验收失败可带 --rollback 一键恢复上一版本
set -euo pipefail

ROOT="/www/wwwroot/www.58q8.com"
WEB_ROOT="$ROOT/web"
WEB_APP="$WEB_ROOT/apps/web"
API_ROOT="$ROOT/api"
NGINX_CACHE="/www/server/nginx/proxy_cache/navhub"
COMPOSE_FILE="$ROOT/docker-compose.yml"
PROD_ENV="$ROOT/prod.env"

MODE="deploy"
TARGET="both"
WEB_TAR=""
API_FILE=""
APP_VERSION=""
BUILD_SHA=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rollback) MODE="rollback"; shift ;;
    --target=*) TARGET="${1#*=}"; shift ;;
    --web-tar=*) WEB_TAR="${1#*=}"; shift ;;
    --api-file=*) API_FILE="${1#*=}"; shift ;;
    --version=*) APP_VERSION="${1#*=}"; shift ;;
    --sha=*) BUILD_SHA="${1#*=}"; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

purge_nginx_cache() {
  if [[ -d "$NGINX_CACHE" ]]; then
    rm -rf "${NGINX_CACHE:?}"/*
    echo "[deploy-atomic] Purged Nginx proxy cache"
  fi
}

wait_local_ready() {
  local svc="$1"
  local url="$2"
  for _ in $(seq 1 20); do
    if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then
      echo "[deploy-atomic] Local readiness OK: $svc ($url)"
      return 0
    fi
    sleep 1.5
  done
  echo "[deploy-atomic] ERROR: Local readiness timeout for $svc ($url)" >&2
  return 1
}

check_baseline() {
  local disk_pct
  disk_pct=$(df / | tail -1 | awk '{print $5}' | tr -d '%')
  if [[ "$disk_pct" -ge 88 ]]; then
    echo "[deploy-atomic] ERROR: Disk usage ${disk_pct}% >= 88%, aborting" >&2
    exit 1
  fi
  if ! grep -q "core: 0" "$COMPOSE_FILE"; then
    echo "[deploy-atomic] ERROR: ulimits core: 0 missing in $COMPOSE_FILE" >&2
    exit 1
  fi
}

update_env_version() {
  [[ -f "$PROD_ENV" ]] || return 0
  local tmp_env
  tmp_env=$(mktemp)
  cp "$PROD_ENV" "$tmp_env"
  if [[ -n "$APP_VERSION" ]]; then
    if grep -q '^NAVHUB_APP_VERSION=' "$tmp_env"; then
      sed -i "s|^NAVHUB_APP_VERSION=.*|NAVHUB_APP_VERSION=${APP_VERSION}|" "$tmp_env"
    else
      printf '\nNAVHUB_APP_VERSION=%s\n' "$APP_VERSION" >> "$tmp_env"
    fi
    if grep -q '^NAVHUB_VERSION=' "$tmp_env"; then
      sed -i "s|^NAVHUB_VERSION=.*|NAVHUB_VERSION=${APP_VERSION}|" "$tmp_env"
    else
      printf 'NAVHUB_VERSION=%s\n' "$APP_VERSION" >> "$tmp_env"
    fi
  fi
  if [[ -n "$BUILD_SHA" ]]; then
    if grep -q '^NAVHUB_BUILD_SHA=' "$tmp_env"; then
      sed -i "s|^NAVHUB_BUILD_SHA=.*|NAVHUB_BUILD_SHA=${BUILD_SHA}|" "$tmp_env"
    else
      printf 'NAVHUB_BUILD_SHA=%s\n' "$BUILD_SHA" >> "$tmp_env"
    fi
  fi
  chmod 600 "$tmp_env"
  mv -f "$tmp_env" "$PROD_ENV"
}

if [[ "$MODE" == "rollback" ]]; then
  echo "[deploy-atomic] === Rolling back to latest rollback snapshot ==="
  LATEST_WEB=$(ls -1t "$ROOT"/rollback/next-*.tgz 2>/dev/null | head -n 1 || true)
  if [[ -n "$LATEST_WEB" ]]; then
    rm -rf "$WEB_APP/.next-stage" "$WEB_APP/.next-bak"
    mkdir -p "$WEB_APP/.next-stage"
    tar -xzf "$LATEST_WEB" -C "$WEB_APP/.next-stage"
    if [[ -d "$WEB_APP/.next" ]]; then
      mv "$WEB_APP/.next" "$WEB_APP/.next-bak"
    fi
    mv "$WEB_APP/.next-stage" "$WEB_APP/.next"
    rm -rf "$WEB_APP/.next-bak"
    echo "[deploy-atomic] Restored .next from $LATEST_WEB"
  fi
  if [[ -f "$API_ROOT/main.mjs.bak-prev" ]]; then
    cp -f "$API_ROOT/main.mjs.bak-prev" "$API_ROOT/main.mjs.stage"
    mv -f "$API_ROOT/main.mjs.stage" "$API_ROOT/main.mjs"
    echo "[deploy-atomic] Restored api/main.mjs from main.mjs.bak-prev"
  fi
  cd "$ROOT"
  docker compose up -d --force-recreate --no-deps api web
  wait_local_ready "api" "http://127.0.0.1:8787/api/ready" || true
  wait_local_ready "web" "http://127.0.0.1:3000/api/health" || true
  purge_nginx_cache
  echo "[deploy-atomic] Rollback completed"
  exit 0
fi

check_baseline

# 1. 创建本次部署前快照（SQLite 在线备份 + 上一版 .next 包）
if [[ -x "$ROOT/ops/rollback-point.sh" ]]; then
  "$ROOT/ops/rollback-point.sh"
fi

SERVICES=()
API_CHANGED=false
WEB_CHANGED=false

# 2. 原子切换 Web
if [[ "$TARGET" == "both" || "$TARGET" == "web" ]]; then
  if [[ -z "$WEB_TAR" || ! -f "$WEB_TAR" ]]; then
    echo "[deploy-atomic] ERROR: --web-tar not found: $WEB_TAR" >&2
    exit 1
  fi
  STAGE_DIR="$WEB_ROOT/.stage-deploy"
  rm -rf "$STAGE_DIR" "$WEB_APP/.next-bak"
  mkdir -p "$STAGE_DIR"
  tar -xzf "$WEB_TAR" -C "$STAGE_DIR"

  if [[ ! -f "$STAGE_DIR/apps/web/server.js" || ! -f "$STAGE_DIR/apps/web/.next/BUILD_ID" ]]; then
    echo "[deploy-atomic] ERROR: Incomplete web package in $WEB_TAR" >&2
    rm -rf "$STAGE_DIR"
    exit 1
  fi

  # 同步 standalone node_modules、server.js、package.json 与 public
  if [[ -d "$STAGE_DIR/node_modules" ]]; then
    rm -rf "$WEB_ROOT/node_modules.stage" "$WEB_ROOT/node_modules.bak"
    mv "$STAGE_DIR/node_modules" "$WEB_ROOT/node_modules.stage"
    if [[ -d "$WEB_ROOT/node_modules" ]]; then
      mv "$WEB_ROOT/node_modules" "$WEB_ROOT/node_modules.bak"
    fi
    mv "$WEB_ROOT/node_modules.stage" "$WEB_ROOT/node_modules"
    rm -rf "$WEB_ROOT/node_modules.bak"
  fi
  if [[ -d "$STAGE_DIR/apps/web/node_modules" ]]; then
    rm -rf "$WEB_APP/node_modules.stage" "$WEB_APP/node_modules.bak"
    mv "$STAGE_DIR/apps/web/node_modules" "$WEB_APP/node_modules.stage"
    if [[ -d "$WEB_APP/node_modules" ]]; then
      mv "$WEB_APP/node_modules" "$WEB_APP/node_modules.bak"
    fi
    mv "$WEB_APP/node_modules.stage" "$WEB_APP/node_modules"
    rm -rf "$WEB_APP/node_modules.bak"
  fi

  cp -f "$STAGE_DIR/apps/web/server.js" "$WEB_APP/server.js.stage"
  mv -f "$WEB_APP/server.js.stage" "$WEB_APP/server.js"
  if [[ -f "$STAGE_DIR/apps/web/package.json" ]]; then
    cp -f "$STAGE_DIR/apps/web/package.json" "$WEB_APP/package.json"
  fi
  if [[ -d "$STAGE_DIR/apps/web/public" ]]; then
    rm -rf "$WEB_APP/public.stage" "$WEB_APP/public.bak"
    mv "$STAGE_DIR/apps/web/public" "$WEB_APP/public.stage"
    if [[ -d "$WEB_APP/public" ]]; then
      mv "$WEB_APP/public" "$WEB_APP/public.bak"
    fi
    mv "$WEB_APP/public.stage" "$WEB_APP/public"
    rm -rf "$WEB_APP/public.bak"
  fi

  # 原子替换 .next（Nginx static-direct.conf 直读此目录）
  mv "$STAGE_DIR/apps/web/.next" "$WEB_APP/.next-stage"
  if [[ -d "$WEB_APP/.next" ]]; then
    mv "$WEB_APP/.next" "$WEB_APP/.next-bak"
  fi
  mv "$WEB_APP/.next-stage" "$WEB_APP/.next"
  rm -rf "$WEB_APP/.next-bak" "$STAGE_DIR"
  rm -f "$WEB_TAR"
  SERVICES+=("web")
  WEB_CHANGED=true
  echo "[deploy-atomic] Web .next & server.js atomically swapped"
fi

# 3. 原子切换 API（SHA256 无变化时跳过重启）
if [[ "$TARGET" == "both" || "$TARGET" == "api" ]]; then
  if [[ -z "$API_FILE" || ! -f "$API_FILE" ]]; then
    echo "[deploy-atomic] ERROR: --api-file not found: $API_FILE" >&2
    exit 1
  fi
  NEW_SUM=$(sha256sum "$API_FILE" | awk '{print $1}')
  OLD_SUM=$(sha256sum "$API_ROOT/main.mjs" 2>/dev/null | awk '{print $1}' || true)
  if [[ -n "$OLD_SUM" && "$NEW_SUM" == "$OLD_SUM" && -z "$BUILD_SHA" ]]; then
    rm -f "$API_FILE"
    echo "[deploy-atomic] API main.mjs unchanged (sha256=${NEW_SUM:0:12}), skipping api restart"
  else
    if [[ -f "$API_ROOT/main.mjs" ]]; then
      cp -f "$API_ROOT/main.mjs" "$API_ROOT/main.mjs.bak-prev"
    fi
    mv -f "$API_FILE" "$API_ROOT/main.mjs.stage"
    mv -f "$API_ROOT/main.mjs.stage" "$API_ROOT/main.mjs"
    SERVICES+=("api")
    API_CHANGED=true
    echo "[deploy-atomic] API main.mjs atomically swapped"
  fi
fi

# 4. 更新版本指纹、重建容器、等本地就绪后再清缓存（零 502 窗口）
update_env_version
cd "$ROOT"
if [[ ${#SERVICES[@]} -gt 0 ]]; then
  docker compose up -d --force-recreate --no-deps "${SERVICES[@]}"
fi
if [[ "$API_CHANGED" == "true" ]]; then
  wait_local_ready "api" "http://127.0.0.1:8787/api/ready"
fi
if [[ "$WEB_CHANGED" == "true" ]]; then
  wait_local_ready "web" "http://127.0.0.1:3000/api/health"
fi

purge_nginx_cache

# 5. 清理任何历史遗留垃圾
rm -f /tmp/release-*.tar.gz /tmp/api-main-*.mjs 2>/dev/null || true
echo "[deploy-atomic] Completed cleanly for: ${SERVICES[*]:-none}"
