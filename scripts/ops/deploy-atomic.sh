#!/usr/bin/env bash
# 58q8.com 原子切换与回滚脚本（供 CI/CD 与运维人工调用）
# 严格遵循 /www/wwwroot/www.58q8.com/DEPLOY_RULES.md 铁律：
#   - 部署前执行 rollback-point.sh（SQLite 在线 .backup + .next 回滚包）
#   - Web 走 .stage -> .next 原子替换，完成后立即清除 .next-bak 与 /tmp 临时包
#   - 重建容器并清理 Nginx 代理缓存 /www/server/nginx/proxy_cache/navhub/*
#   - 任一验收失败可带 --rollback 一键恢复上一版本
# 安全改造（2026-12-18）：本脚本在服务器上须 root 所有、部署账号不可写，
# 只经 navhub-deploy-entry（forced command）+ sudo 单命令放行调用；
# 参数在此二次校验（路径/版本/SHA 形态），且真部署要求基底已确认标记
# $ROOT/ops/.baseline-confirmed 存在（定基底后由 William/运维通道创建，
# 内容为基底 SHA；--rollback 不受此限，先恢复可用）。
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
    --logs) MODE="logs"; shift ;;
    --target=*) TARGET="${1#*=}"; shift ;;
    --web-tar=*) WEB_TAR="${1#*=}"; shift ;;
    --api-file=*) API_FILE="${1#*=}"; shift ;;
    --version=*) APP_VERSION="${1#*=}"; shift ;;
    --sha=*) BUILD_SHA="${1#*=}"; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

# 缺省推导（2026-12-23 CD 回滚 #1364/#1366/#1373 根因）：服务器侧
# deploy-entry 若为旧版、未传 --web-tar/--api-file，这里按已校验形态的
# --sha 推导与 workflow 上传一致的固定路径，避免空值走到原子切换才失败。
# 推导结果仍过下方白名单正则，不放宽任何路径校验。
if [[ "$MODE" == "deploy" && "$BUILD_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  short_sha="${BUILD_SHA:0:12}"
  if [[ -z "$WEB_TAR" && ( "$TARGET" == "both" || "$TARGET" == "web" ) ]]; then
    WEB_TAR="/tmp/release-${short_sha}.tar.gz"
  fi
  if [[ -z "$API_FILE" && ( "$TARGET" == "both" || "$TARGET" == "api" ) ]]; then
    API_FILE="/tmp/api-main-${short_sha}.mjs"
  fi
fi

# 参数二次校验：入口脚本已校验，这里防绕过入口直调时传入任意路径。
if [[ "$MODE" == "deploy" ]]; then
  if [[ -n "$WEB_TAR" && ! "$WEB_TAR" =~ ^/tmp/release-[0-9a-f]{12}\.tar\.gz$ ]]; then
    echo "[deploy-atomic] ERROR: --web-tar path rejected: $WEB_TAR" >&2; exit 2
  fi
  if [[ -n "$API_FILE" && ! "$API_FILE" =~ ^/tmp/api-main-[0-9a-f]{12}\.mjs$ ]]; then
    echo "[deploy-atomic] ERROR: --api-file path rejected: $API_FILE" >&2; exit 2
  fi
  if [[ -n "$BUILD_SHA" && ! "$BUILD_SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "[deploy-atomic] ERROR: --sha rejected" >&2; exit 2
  fi
  if [[ -n "$APP_VERSION" && ! "$APP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?$ ]]; then
    echo "[deploy-atomic] ERROR: --version rejected" >&2; exit 2
  fi
  # 必需包路径缺失时在动生产前早失败，不等回滚点建完才发现（同上根因）。
  if [[ ( "$TARGET" == "both" || "$TARGET" == "web" ) && -z "$WEB_TAR" ]]; then
    echo "[deploy-atomic] ERROR: --web-tar missing and cannot derive (need --sha=<40位hex>); check server deploy-entry.sh sync" >&2; exit 2
  fi
  if [[ ( "$TARGET" == "both" || "$TARGET" == "api" ) && -z "$API_FILE" ]]; then
    echo "[deploy-atomic] ERROR: --api-file missing and cannot derive (need --sha=<40位hex>); check server deploy-entry.sh sync" >&2; exit 2
  fi
  if [[ ! -f "$ROOT/ops/.baseline-confirmed" ]]; then
    echo "[deploy-atomic] ERROR: baseline not confirmed ($ROOT/ops/.baseline-confirmed missing), deploy blocked" >&2
    exit 1
  fi
fi

# 本地 readiness 等待（2026-12-24 战略轮185）：服务器版脚本已有 180s readiness
# 门禁但仓库版没有，两版分叉；且 workflow 失败步经 forced-command 抓 `logs`
# 被白名单拒绝（command denied），API boot 分段日志（[navhub-boot]）从未进
# Actions 日志，readiness 超时只能盲目重试。本函数把门禁收回仓库版：
# 超时先 dump 容器日志尾部再退出，失败证据随部署日志一并回传。
# 超时可经 DEPLOY_READY_TIMEOUT_SEC 调整（默认 180，与现服务器口径一致）。
dump_container_logs() {
  echo "[deploy-atomic] === api container logs (tail 200, readiness timeout) ==="
  docker compose logs --tail=200 api 2>&1 || true
  echo "[deploy-atomic] === web container logs (tail 100, readiness timeout) ==="
  docker compose logs --tail=100 web 2>&1 || true
}

wait_ready() {
  local timeout_sec="${DEPLOY_READY_TIMEOUT_SEC:-180}"
  local deadline=$(( $(date +%s) + timeout_sec ))
  local svc url
  for svc in "$@"; do
    case "$svc" in
      api) url="http://127.0.0.1:8787/api/ready" ;;
      web) url="http://127.0.0.1:3000/api/health" ;;
      *) continue ;;
    esac
    until curl -fsS --max-time 5 "$url" >/dev/null 2>&1; do
      if [[ $(date +%s) -ge $deadline ]]; then
        echo "[deploy-atomic] ERROR: Local readiness timeout for $svc ($url)" >&2
        dump_container_logs
        return 1
      fi
      sleep 3
    done
    echo "[deploy-atomic] Local readiness OK: $svc ($url)"
  done
}

purge_nginx_cache() {
  if [[ -d "$NGINX_CACHE" ]]; then
    rm -rf "${NGINX_CACHE:?}"/*
    echo "[deploy-atomic] Purged Nginx proxy cache"
  fi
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

# 版本指纹快照/恢复（2026-12-24 CD 回滚 #1433 实测缺陷）：部署把
# NAVHUB_BUILD_SHA/版本写进 prod.env，回滚若只恢复 .next 与 main.mjs，
# /api/health 会继续报新版 SHA，误导部署验收与 SEO postdeploy 判定。
# 部署开始先快照三指纹键，--rollback 时恢复（原本缺失的键删除）。
ENV_VERSION_KEYS=(NAVHUB_BUILD_SHA NAVHUB_APP_VERSION NAVHUB_VERSION)
ENV_VERSION_SNAPSHOT="$ROOT/rollback/env-version.prev"

snapshot_env_version() {
  [[ -f "$PROD_ENV" ]] || return 0
  mkdir -p "$ROOT/rollback"
  local tmp_snapshot key
  tmp_snapshot=$(mktemp)
  for key in "${ENV_VERSION_KEYS[@]}"; do
    grep -E "^${key}=" "$PROD_ENV" | tail -n 1 >> "$tmp_snapshot" || true
  done
  chmod 600 "$tmp_snapshot"
  mv -f "$tmp_snapshot" "$ENV_VERSION_SNAPSHOT"
}

restore_env_version() {
  [[ -f "$PROD_ENV" && -f "$ENV_VERSION_SNAPSHOT" ]] || return 0
  local tmp_env key value
  tmp_env=$(mktemp)
  cp "$PROD_ENV" "$tmp_env"
  for key in "${ENV_VERSION_KEYS[@]}"; do
    if grep -q "^${key}=" "$ENV_VERSION_SNAPSHOT"; then
      value=$(grep -E "^${key}=" "$ENV_VERSION_SNAPSHOT" | tail -n 1 | cut -d= -f2-)
      # 只恢复形态合法的指纹值（SHA/版本号字符集），防快照被污染时注入任意 env。
      if [[ "$value" =~ ^[0-9A-Za-z.-]+$ ]]; then
        if grep -q "^${key}=" "$tmp_env"; then
          sed -i "s|^${key}=.*|${key}=${value}|" "$tmp_env"
        else
          printf '%s=%s\n' "$key" "$value" >> "$tmp_env"
        fi
      else
        sed -i "/^${key}=/d" "$tmp_env"
      fi
    else
      sed -i "/^${key}=/d" "$tmp_env"
    fi
  done
  chmod 600 "$tmp_env"
  mv -f "$tmp_env" "$PROD_ENV"
  echo "[deploy-atomic] Restored env version fingerprint from $ENV_VERSION_SNAPSHOT"
}

if [[ "$MODE" == "logs" ]]; then
  echo "[deploy-atomic] === api container logs (tail 200, pre-rollback) ==="
  cd "$ROOT"
  docker compose logs --tail=200 api 2>&1 || true
  exit 0
fi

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
  restore_env_version
  cd "$ROOT"
  docker compose up -d --force-recreate --no-deps api web
  wait_ready api web
  purge_nginx_cache
  echo "[deploy-atomic] Rollback completed"
  exit 0
fi

check_baseline

# 1. 创建本次部署前快照（SQLite 在线备份 + 上一版 .next 包）
if [[ -x "$ROOT/ops/rollback-point.sh" ]]; then
  "$ROOT/ops/rollback-point.sh"
fi

# 快照部署前版本指纹，供 --rollback 恢复（见 snapshot_env_version 注释）
snapshot_env_version

SERVICES=()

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
  echo "[deploy-atomic] Web .next & server.js atomically swapped"
fi

# 3. 原子切换 API
if [[ "$TARGET" == "both" || "$TARGET" == "api" ]]; then
  if [[ -z "$API_FILE" || ! -f "$API_FILE" ]]; then
    echo "[deploy-atomic] ERROR: --api-file not found: $API_FILE" >&2
    exit 1
  fi
  if [[ -f "$API_ROOT/main.mjs" ]]; then
    cp -f "$API_ROOT/main.mjs" "$API_ROOT/main.mjs.bak-prev"
  fi
  mv -f "$API_FILE" "$API_ROOT/main.mjs.stage"
  mv -f "$API_ROOT/main.mjs.stage" "$API_ROOT/main.mjs"
  SERVICES+=("api")
  echo "[deploy-atomic] API main.mjs atomically swapped"
fi

# 4. 更新版本指纹并重建容器 + 清缓存
update_env_version
cd "$ROOT"
if [[ ${#SERVICES[@]} -gt 0 ]]; then
  docker compose up -d --force-recreate --no-deps "${SERVICES[@]}"
  wait_ready "${SERVICES[@]}"
fi
purge_nginx_cache

# 5. 清理任何历史遗留垃圾
rm -f /tmp/release-*.tar.gz /tmp/api-main-*.mjs 2>/dev/null || true
echo "[deploy-atomic] Completed cleanly for: ${SERVICES[*]:-none}"
