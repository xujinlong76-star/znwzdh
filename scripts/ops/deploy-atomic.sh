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
ROLLBACK_SCOPE="auto"
WEB_TAR=""
API_FILE=""
APP_VERSION=""
BUILD_SHA=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rollback) MODE="rollback"; shift ;;
    --rollback-scope=*) ROLLBACK_SCOPE="${1#*=}"; shift ;;
    --logs) MODE="logs"; shift ;;
    --target=*) TARGET="${1#*=}"; shift ;;
    --web-tar=*) WEB_TAR="${1#*=}"; shift ;;
    --api-file=*) API_FILE="${1#*=}"; shift ;;
    --version=*) APP_VERSION="${1#*=}"; shift ;;
    --sha=*) BUILD_SHA="${1#*=}"; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done

case "$ROLLBACK_SCOPE" in
  auto|both|web|api) ;;
  *) echo "[deploy-atomic] ERROR: --rollback-scope invalid: $ROLLBACK_SCOPE" >&2; exit 2 ;;
esac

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
  echo "[deploy-atomic] === docker compose ps ==="
  docker compose ps 2>&1 || true
  echo "[deploy-atomic] === api container logs (tail 200, readiness timeout) ==="
  docker compose logs --tail=200 api 2>&1 || true
  echo "[deploy-atomic] === web container logs (tail 100, readiness timeout) ==="
  docker compose logs --tail=100 web 2>&1 || true
}

resolve_ready_timeout() {
  local svc="${1:-api}" timeout_sec=""
  if [[ "$svc" == "web" && -n "${DEPLOY_WEB_READY_TIMEOUT_SEC:-}" ]]; then
    timeout_sec="$DEPLOY_WEB_READY_TIMEOUT_SEC"
  elif [[ "$svc" == "api" && -n "${DEPLOY_API_READY_TIMEOUT_SEC:-}" ]]; then
    timeout_sec="$DEPLOY_API_READY_TIMEOUT_SEC"
  elif [[ -n "${DEPLOY_READY_TIMEOUT_SEC:-}" ]]; then
    timeout_sec="$DEPLOY_READY_TIMEOUT_SEC"
  fi
  if [[ -z "$timeout_sec" && -f "${PROD_ENV:-/nonexistent}" ]]; then
    local env_timeout
    env_timeout=$(grep -E '^DEPLOY_READY_TIMEOUT_SEC=' "$PROD_ENV" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)
    if [[ "$env_timeout" =~ ^[0-9]+$ ]] && [[ "$env_timeout" -ge 30 && "$env_timeout" -le 600 ]]; then
      timeout_sec="$env_timeout"
    fi
  fi
  if [[ ! "$timeout_sec" =~ ^[0-9]+$ ]]; then
    timeout_sec="${DEPLOY_READY_TIMEOUT_SEC:-180}"
  fi
  if [[ ! "$timeout_sec" =~ ^[0-9]+$ ]]; then
    timeout_sec=180
  fi
  printf '%s' "$timeout_sec"
}

check_web_ready_once() {
  local body_file home_file code curl_rc home_code home_rc home_timeout
  home_timeout="${DEPLOY_WEB_HOME_PROBE_TIMEOUT_SEC:-15}"
  body_file=$(mktemp)
  curl_rc=0
  code=$(curl -fsS --max-time 5 -o "$body_file" -w "%{http_code}" "http://127.0.0.1:3000/api/health" 2>/dev/null) || curl_rc=$?
  if [[ "$curl_rc" -ne 0 || "$code" != "200" ]]; then
    rm -f "$body_file"
    WAIT_LAST_CODE="${code:-000}"
    WAIT_LAST_RC="$curl_rc"
    WAIT_LAST_REASON="health_http_${code:-000}_rc_${curl_rc}"
    return 1
  fi
  if grep -qiE '"status"[[:space:]]*:[[:space:]]*"degraded"' "$body_file"; then
    rm -f "$body_file"
    WAIT_LAST_CODE="200"
    WAIT_LAST_RC="0"
    WAIT_LAST_REASON="health_degraded"
    return 1
  fi
  rm -f "$body_file"
  home_file=$(mktemp)
  home_rc=0
  home_code=$(curl -fsS --max-time "$home_timeout" -o "$home_file" -w "%{http_code}" "http://127.0.0.1:3000/" 2>/dev/null) || home_rc=$?
  if [[ "$home_rc" -ne 0 || "$home_code" != "200" ]]; then
    rm -f "$home_file"
    WAIT_LAST_CODE="${home_code:-000}"
    WAIT_LAST_RC="$home_rc"
    WAIT_LAST_REASON="home_http_${home_code:-000}_rc_${home_rc}"
    return 1
  fi
  if ! tail -c 4096 "$home_file" | grep -qi '</html>'; then
    rm -f "$home_file"
    WAIT_LAST_CODE="200"
    WAIT_LAST_RC="0"
    WAIT_LAST_REASON="home_truncated_no_html_close"
    return 1
  fi
  rm -f "$home_file"
  WAIT_LAST_CODE="200"
  WAIT_LAST_RC="0"
  WAIT_LAST_REASON="ok"
  return 0
}

wait_ready() {
  local timeout_sec started deadline svc url last_code curl_rc
  for svc in "$@"; do
    case "$svc" in
      api) url="http://127.0.0.1:8787/api/ready" ;;
      web) url="http://127.0.0.1:3000/api/health" ;;
      *) continue ;;
    esac
    timeout_sec=$(resolve_ready_timeout "$svc")
    started=$(date +%s)
    deadline=$(( started + timeout_sec ))
    last_code="000"
    curl_rc=0
    WAIT_LAST_CODE="000"
    WAIT_LAST_RC=0
    WAIT_LAST_REASON="init"
    while :; do
      if [[ "$svc" == "web" ]]; then
        if check_web_ready_once; then
          break
        fi
        last_code="$WAIT_LAST_CODE"
        curl_rc="$WAIT_LAST_RC"
      else
        curl_rc=0
        last_code=$(curl -fsS --max-time 5 -o /dev/null -w "%{http_code}" "$url" 2>/dev/null) || curl_rc=$?
        if [[ "$curl_rc" -eq 0 ]]; then
          break
        fi
        WAIT_LAST_REASON="api_ready_rc_${curl_rc}"
      fi
      if [[ $(date +%s) -ge $deadline ]]; then
        echo "[deploy-atomic] ERROR: Local readiness timeout for $svc ($url, elapsed=$(( $(date +%s) - started ))s, timeout=${timeout_sec}s, last_http=${last_code:-000}, last_reason=${WAIT_LAST_REASON}, curl_rc=$curl_rc)" >&2
        dump_container_logs
        return 1
      fi
      sleep 3
    done
    echo "[deploy-atomic] Local readiness OK: $svc ($url, elapsed=$(( $(date +%s) - started ))s)"
  done
}

verify_rollback_liveness() {
  local svc ok=1 code body_file rc
  for svc in "$@"; do
    case "$svc" in
      api)
        rc=0
        code=$(curl -fsS --max-time 10 -o /dev/null -w "%{http_code}" "http://127.0.0.1:8787/api/ready" 2>/dev/null) || rc=$?
        if [[ "$rc" -ne 0 || "$code" != "200" ]]; then
          echo "[deploy-atomic] ERROR: Rollback liveness failed for api /api/ready (http=${code:-000}, rc=$rc)" >&2
          ok=0
        fi
        rc=0
        code=$(curl -fsS --max-time 10 -o /dev/null -w "%{http_code}" "http://127.0.0.1:8787/api/health" 2>/dev/null) || rc=$?
        if [[ "$rc" -ne 0 || "$code" != "200" ]]; then
          echo "[deploy-atomic] ERROR: Rollback liveness failed for api /api/health (http=${code:-000}, rc=$rc)" >&2
          ok=0
        fi
        ;;
      web)
        if ! check_web_ready_once; then
          echo "[deploy-atomic] ERROR: Rollback liveness failed for web (http=${WAIT_LAST_CODE}, reason=${WAIT_LAST_REASON}, rc=${WAIT_LAST_RC})" >&2
          ok=0
        fi
        ;;
    esac
  done
  if [[ "$ok" != "1" ]]; then
    echo "ROLLBACK_LIVENESS=FAIL"
    dump_container_logs
    return 1
  fi
  echo "ROLLBACK_LIVENESS=OK"
  return 0
}

purge_nginx_cache() {
  if [[ -d "$NGINX_CACHE" ]]; then
    rm -rf "${NGINX_CACHE:?}"/*
    echo "[deploy-atomic] Purged Nginx proxy cache"
  fi
}

# 本地直连分层验收（2026-12-24）：回环直连不受公网涓流影响，此处真判版本好坏；
# 只校验本次实际重建的服务（target=api 不误读未重启的旧 web 指纹）。
# 不依赖 node/jq，纯 bash+curl+grep+sed。服务器须 root install -m 0755 同步后生效。
verify_local() {
  local timeout_sec="${DEPLOY_LOCAL_VERIFY_TIMEOUT_SEC:-60}"
  # 单35：瘦身防误杀——默认下限 50KB 并强制 </html> 收尾，防把 280KB 完整瘦身页误回滚。
  local min_bytes="${DEPLOY_LOCAL_MIN_BYTES:-50000}"
  local attempt svc ok=0
  local web_status="skipped" api_status="skipped"
  local failed_services=()
  local checked_services=()
  local_check_health() {
    local url="$1" label="$2" body=""
    body=$(curl -fsS --max-time "$timeout_sec" "$url" 2>/dev/null) || {
      echo "[deploy-atomic] ERROR: local health failed for $label ($url)" >&2
      return 1
    }
    if [[ "$label" == "web" ]] && printf '%s' "$body" | grep -qiE '"status"[[:space:]]*:[[:space:]]*"degraded"'; then
      echo "[deploy-atomic] ERROR: local web /api/health reports status=degraded (hub unreachable): $body" >&2
      return 1
    fi
    if [[ -n "$BUILD_SHA" ]] && ! printf '%s' "$body" | grep -qiE "\"sha\"[[:space:]]*:[[:space:]]*\"${BUILD_SHA}\""; then
      echo "[deploy-atomic] ERROR: local health build.sha mismatch for $label (expected $BUILD_SHA): $body" >&2
      return 1
    fi
    if [[ -n "$APP_VERSION" ]]; then
      local esc_ver
      esc_ver=$(printf '%s' "$APP_VERSION" | sed 's/\./\\./g')
      if ! printf '%s' "$body" | grep -qE "\"version\"[[:space:]]*:[[:space:]]*\"${esc_ver}\""; then
        echo "[deploy-atomic] ERROR: local health version mismatch for $label (expected $APP_VERSION): $body" >&2
        return 1
      fi
    fi
    echo "[deploy-atomic] Local health fingerprint OK: $label ($url)"
  }
  local_check_web() {
    local body code size path legacy raw target tpath tcode
    local_check_health "http://127.0.0.1:3000/api/health" "web" || return 1
    body=$(mktemp)
    code=$(curl -sS -o "$body" -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000/" 2>/dev/null || echo "000")
    size=$(wc -c < "$body" | tr -d ' ')
    if [[ "$code" != "200" || "$size" -lt "$min_bytes" ]]; then
      echo "[deploy-atomic] ERROR: local home incomplete (code=$code size=$size min=$min_bytes)" >&2
      rm -f "$body"; return 1
    fi
    if ! tail -c 4096 "$body" | grep -qi '</html>'; then
      echo "[deploy-atomic] ERROR: local home truncated (missing </html>, size=$size)" >&2
      rm -f "$body"; return 1
    fi
    if grep -qE '下方内容可能不完整|未取回最新数据|服务未启动或网络不可达' "$body"; then
      echo "[deploy-atomic] ERROR: local home contains degraded banner" >&2
      rm -f "$body"; return 1
    fi
    if ! grep -qiE '<title[^>]*>[^<]*58q8' "$body" || ! grep -qE '(^|[>"'\''[:space:]])(180|1,?29[34])([<"'\''[:space:]]|·|$)|收录[：:[:space:]]*[1-9],?[0-9]{3}|[1-9],?[0-9]{3}[[:space:]]*(站|个|条)' "$body"; then
      echo "[deploy-atomic] ERROR: local home missing title or badge markers" >&2
      rm -f "$body"; return 1
    fi
    rm -f "$body"
    for path in "/marketplace" "/changelog" "/api/similar?q=cp.baidu.com"; do
      code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000${path}" 2>/dev/null || echo "000")
      if [[ "$code" != "200" ]]; then
        echo "[deploy-atomic] ERROR: local route $path returned HTTP $code" >&2
        return 1
      fi
    done
    local pbody
    pbody=$(mktemp)
    code=$(curl -sS -o "$pbody" -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000/sitemap.xml" 2>/dev/null || echo "000")
    if [[ "$code" != "200" ]] || ! grep -qiE '<(sitemapindex|urlset)\b' "$pbody"; then
      echo "[deploy-atomic] ERROR: local /sitemap.xml invalid (code=$code)" >&2
      rm -f "$pbody"; return 1
    fi
    code=$(curl -sS -o "$pbody" -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000/robots.txt" 2>/dev/null || echo "000")
    if [[ "$code" != "200" ]] || ! grep -qi 'user-agent:' "$pbody"; then
      echo "[deploy-atomic] ERROR: local /robots.txt invalid (code=$code)" >&2
      rm -f "$pbody"; return 1
    fi
    code=$(curl -sS -o "$pbody" -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000/en" 2>/dev/null || echo "000")
    if [[ "$code" != "200" ]] || ! grep -qi 'application/ld+json' "$pbody"; then
      echo "[deploy-atomic] ERROR: local /en JSON-LD invalid (code=$code)" >&2
      rm -f "$pbody"; return 1
    fi
    rm -f "$pbody"
    legacy="http://127.0.0.1:3000/site/nav-13c7322f7903"
    raw=$(curl -sS -o /dev/null -w "%{http_code} %{redirect_url}" --max-time "$timeout_sec" "$legacy" 2>/dev/null || echo "000 ")
    code=""
    target=""
    read -r code target <<< "$raw" || true
    if [[ "$code" != "301" ]]; then
      echo "[deploy-atomic] ERROR: local legacy site expected 301, got HTTP $code" >&2
      return 1
    fi
    tpath=$(printf '%s' "$target" | sed -E 's|^https?://[^/]+||')
    if [[ ! "$tpath" =~ ^/site/.+ || "$tpath" == "/site/nav-13c7322f7903" ]]; then
      echo "[deploy-atomic] ERROR: local legacy site redirect invalid: ${target:-<none>}" >&2
      return 1
    fi
    tcode=$(curl -sS -o /dev/null -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:3000${tpath}" 2>/dev/null || echo "000")
    if [[ "$tcode" != "200" ]]; then
      echo "[deploy-atomic] ERROR: local legacy target $tpath returned HTTP $tcode" >&2
      return 1
    fi
    echo "[deploy-atomic] Local web verification OK"
  }
  local_check_api() {
    local code
    local_check_health "http://127.0.0.1:8787/api/health" "api" || return 1
    code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:8787/api/ready" 2>/dev/null || echo "000")
    if [[ "$code" != "200" ]]; then
      echo "[deploy-atomic] ERROR: local api /api/ready returned HTTP $code" >&2
      return 1
    fi
    code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time "$timeout_sec" "http://127.0.0.1:8787/api/similar/lookup?q=cp.baidu.com" 2>/dev/null || echo "000")
    if [[ "$code" != "200" ]]; then
      echo "[deploy-atomic] ERROR: local api /api/similar/lookup returned HTTP $code" >&2
      return 1
    fi
    echo "[deploy-atomic] Local api verification OK"
  }
  # web 与 api 独立判定，不在第一个失败时短路，以便明确记录部分成功并避免连带误回滚。
  for svc in "$@"; do
    checked_services+=("$svc")
    ok=0
    for attempt in 1 2 3; do
      case "$svc" in
        web) if local_check_web; then ok=1; break; fi ;;
        api) if local_check_api; then ok=1; break; fi ;;
        *) ok=1; break ;;
      esac
      echo "[deploy-atomic] Retry local verify for $svc (attempt $attempt failed)" >&2
      if [[ "$attempt" -lt 3 ]]; then sleep 3; fi
    done
    if [[ "$ok" == "1" ]]; then
      if [[ "$svc" == "web" ]]; then web_status="ok"; fi
      if [[ "$svc" == "api" ]]; then api_status="ok"; fi
    else
      if [[ "$svc" == "web" ]]; then web_status="fail"; fi
      if [[ "$svc" == "api" ]]; then api_status="fail"; fi
      failed_services+=("$svc")
      echo "[deploy-atomic] ERROR: Local verification failed for $svc" >&2
    fi
  done
  local verify_result="FULL_OK"
  if [[ ${#failed_services[@]} -gt 0 ]]; then
    if [[ "$web_status" == "ok" && "$api_status" == "fail" ]]; then
      verify_result="PARTIAL_WEB_ONLY"
    elif [[ "$api_status" == "ok" && "$web_status" == "fail" ]]; then
      verify_result="PARTIAL_API_ONLY"
    else
      verify_result="FAILED"
    fi
  fi
  local services_csv="" failed_csv=""
  services_csv=$(IFS=,; echo "${checked_services[*]}")
  failed_csv=$(IFS=,; echo "${failed_services[*]}")
  echo "LOCAL_VERIFY_WEB=$web_status"
  echo "LOCAL_VERIFY_API=$api_status"
  echo "LOCAL_VERIFY_RESULT=$verify_result"
  write_deploy_meta "$TARGET" "$services_csv" "$BUILD_SHA" "$verify_result" "$failed_csv"
  if [[ ${#failed_services[@]} -gt 0 ]]; then
    dump_container_logs
    return 1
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
LAST_DEPLOY_META="$ROOT/rollback/last-deploy.meta"

write_deploy_meta() {
  local target="$1" services_csv="$2" sha="$3" verify_result="$4" failed_csv="$5"
  mkdir -p "$ROOT/rollback"
  local tmp_meta
  tmp_meta=$(mktemp)
  {
    printf 'LAST_DEPLOY_TARGET=%s\n' "$target"
    printf 'LAST_DEPLOY_SERVICES=%s\n' "$services_csv"
    printf 'LAST_DEPLOY_SHA=%s\n' "$sha"
    printf 'VERIFY_RESULT=%s\n' "$verify_result"
    printf 'FAILED_SERVICES=%s\n' "$failed_csv"
  } > "$tmp_meta"
  chmod 600 "$tmp_meta"
  mv -f "$tmp_meta" "$LAST_DEPLOY_META"
}

read_meta_key() {
  local key="$1"
  [[ -f "$LAST_DEPLOY_META" ]] || return 0
  grep -E "^${key}=" "$LAST_DEPLOY_META" 2>/dev/null | tail -n 1 | cut -d= -f2- || true
}

print_post_rollback_fingerprints() {
  local svc url body
  for svc in "$@"; do
    case "$svc" in
      web) url="http://127.0.0.1:3000/api/health" ;;
      api) url="http://127.0.0.1:8787/api/health" ;;
      *) continue ;;
    esac
    body=$(curl -fsS --max-time 5 "$url" 2>/dev/null || echo "<unreachable>")
    echo "[deploy-atomic] Post-rollback fingerprint ($svc): $body"
  done
}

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

restore_web_backup() {
  if [[ -d "$WEB_APP/.next-bak" && -f "$WEB_APP/.next-bak/BUILD_ID" ]]; then
    rm -rf "$WEB_APP/.next-failed"
    if [[ -d "$WEB_APP/.next" ]]; then
      mv "$WEB_APP/.next" "$WEB_APP/.next-failed"
    fi
    mv "$WEB_APP/.next-bak" "$WEB_APP/.next"
    rm -rf "$WEB_APP/.next-failed"
    if [[ -f "$WEB_APP/server.js.bak" ]]; then mv -f "$WEB_APP/server.js.bak" "$WEB_APP/server.js"; fi
    if [[ -f "$WEB_APP/package.json.bak" ]]; then mv -f "$WEB_APP/package.json.bak" "$WEB_APP/package.json"; fi
    if [[ -d "$WEB_APP/public.bak" ]]; then
      rm -rf "$WEB_APP/public.failed"
      if [[ -d "$WEB_APP/public" ]]; then mv "$WEB_APP/public" "$WEB_APP/public.failed"; fi
      mv "$WEB_APP/public.bak" "$WEB_APP/public"
      rm -rf "$WEB_APP/public.failed"
    fi
    if [[ -d "$WEB_APP/node_modules.bak" ]]; then
      rm -rf "$WEB_APP/node_modules.failed"
      if [[ -d "$WEB_APP/node_modules" ]]; then mv "$WEB_APP/node_modules" "$WEB_APP/node_modules.failed"; fi
      mv "$WEB_APP/node_modules.bak" "$WEB_APP/node_modules"
      rm -rf "$WEB_APP/node_modules.failed"
    fi
    if [[ -d "$WEB_ROOT/node_modules.bak" ]]; then
      rm -rf "$WEB_ROOT/node_modules.failed"
      if [[ -d "$WEB_ROOT/node_modules" ]]; then mv "$WEB_ROOT/node_modules" "$WEB_ROOT/node_modules.failed"; fi
      mv "$WEB_ROOT/node_modules.bak" "$WEB_ROOT/node_modules"
      rm -rf "$WEB_ROOT/node_modules.failed"
    fi
    echo "[deploy-atomic] Restored web from inline .bak snapshot"
    return 0
  fi
  local latest_web
  latest_web=$(ls -1t "$ROOT"/rollback/next-*.tgz 2>/dev/null | head -n 1 || true)
  if [[ -z "$latest_web" || ! -s "$latest_web" ]]; then
    echo "[deploy-atomic] ERROR: web rollback backup missing ($ROOT/rollback/next-*.tgz not found)" >&2
    return 1
  fi
  rm -rf "$WEB_APP/.next-stage" "$WEB_APP/.next-bak"
  mkdir -p "$WEB_APP/.next-stage"
  tar -xzf "$latest_web" -C "$WEB_APP/.next-stage"
  if [[ ! -f "$WEB_APP/.next-stage/BUILD_ID" ]]; then
    echo "[deploy-atomic] ERROR: web rollback tarball missing BUILD_ID: $latest_web" >&2
    rm -rf "$WEB_APP/.next-stage"
    return 1
  fi
  if [[ -d "$WEB_APP/.next" ]]; then
    mv "$WEB_APP/.next" "$WEB_APP/.next-bak"
  fi
  mv "$WEB_APP/.next-stage" "$WEB_APP/.next"
  rm -rf "$WEB_APP/.next-bak"
  echo "[deploy-atomic] Restored .next from $latest_web"
  return 0
}

restore_api_backup() {
  if [[ ! -s "$API_ROOT/main.mjs.bak-prev" ]]; then
    echo "[deploy-atomic] ERROR: api rollback backup missing ($API_ROOT/main.mjs.bak-prev not found)" >&2
    return 1
  fi
  cp -f "$API_ROOT/main.mjs.bak-prev" "$API_ROOT/main.mjs.stage"
  mv -f "$API_ROOT/main.mjs.stage" "$API_ROOT/main.mjs"
  echo "[deploy-atomic] Restored api/main.mjs from main.mjs.bak-prev"
  return 0
}

cleanup_inline_baks() {
  rm -rf "$WEB_APP/.next-bak" "$WEB_APP/public.bak" "$WEB_APP/node_modules.bak" \
    "$WEB_ROOT/node_modules.bak" "$WEB_APP/server.js.bak" "$WEB_APP/package.json.bak" \
    "$WEB_ROOT/.stage-deploy" 2>/dev/null || true
}

if [[ "$MODE" == "logs" ]]; then
  cd "$ROOT"
  dump_container_logs
  exit 0
fi

if [[ "$MODE" == "rollback" ]]; then
  echo "[deploy-atomic] === Rolling back (scope=${ROLLBACK_SCOPE}) ==="
  META_SERVICES=$(read_meta_key "LAST_DEPLOY_SERVICES")
  META_RESULT=$(read_meta_key "VERIFY_RESULT")
  META_FAILED=$(read_meta_key "FAILED_SERVICES")
  RB_WEB=1
  RB_API=1
  PARTIAL_RB=0
  case "$ROLLBACK_SCOPE" in
    both) RB_WEB=1; RB_API=1 ;;
    web) RB_WEB=1; RB_API=0 ;;
    api) RB_WEB=0; RB_API=1 ;;
    auto)
      if [[ "$META_RESULT" == "PARTIAL_API_ONLY" && "$META_FAILED" == "web" ]]; then
        RB_WEB=1; RB_API=0; PARTIAL_RB=1
      elif [[ "$META_RESULT" == "PARTIAL_WEB_ONLY" && "$META_FAILED" == "api" ]]; then
        RB_WEB=0; RB_API=1; PARTIAL_RB=1
      elif [[ "$META_SERVICES" == "web" ]]; then
        RB_WEB=1; RB_API=0
      elif [[ "$META_SERVICES" == "api" ]]; then
        RB_WEB=0; RB_API=1
      fi
      ;;
  esac
  if [[ "$META_SERVICES" == "web,api" || "$META_SERVICES" == "api,web" ]]; then
    if [[ "$RB_WEB" != "$RB_API" ]]; then PARTIAL_RB=1; fi
  fi

  # 先验证并还原备份（缺失即显式 exit 1，绝不静默跳过报成功）。
  if [[ "$RB_API" == "1" ]]; then
    restore_api_backup
  fi
  if [[ "$RB_WEB" == "1" ]]; then
    restore_web_backup
  fi

  if [[ "$RB_WEB" == "1" && "$RB_API" == "1" ]]; then
    restore_env_version
  elif [[ "$PARTIAL_RB" == "1" ]]; then
    echo "[deploy-atomic] PARTIAL_ROLLBACK_ENV_KEPT: companion service remains on new SHA; prod.env not reverted"
  else
    restore_env_version
  fi

  # 回滚严格按 api -> ready -> web -> ready 顺序强制重启，禁 --no-deps api web 并发。
  RB_SVCS=()
  cd "$ROOT"
  if [[ "$RB_API" == "1" ]]; then
    docker compose up -d --force-recreate --no-deps api
    wait_ready api
    RB_SVCS+=("api")
  fi
  if [[ "$RB_WEB" == "1" ]]; then
    if [[ "$RB_API" == "0" ]]; then
      if ! curl -fsS --max-time 5 -o /dev/null "http://127.0.0.1:8787/api/ready" 2>/dev/null; then
        echo "[deploy-atomic] WARNING: api /api/ready unreachable before web rollback restart" >&2
      fi
    fi
    docker compose up -d --force-recreate --no-deps web
    wait_ready web
    RB_SVCS+=("web")
  fi
  if [[ ${#RB_SVCS[@]} -eq 0 ]]; then
    echo "[deploy-atomic] ERROR: Rollback selected 0 services" >&2
    exit 1
  fi
  verify_rollback_liveness "${RB_SVCS[@]}"
  purge_nginx_cache
  echo "ROLLBACK_SCOPE_APPLIED=web:${RB_WEB},api:${RB_API} PARTIAL=${PARTIAL_RB}"
  print_post_rollback_fingerprints "${RB_SVCS[@]}"
  echo "[deploy-atomic] Rollback completed"
  exit 0
fi

check_baseline

# 0. 前置校验与解包（在触碰任何线上文件与容器之前失败即退，零中断）
STAGE_DIR="$WEB_ROOT/.stage-deploy"
if [[ "$TARGET" == "both" || "$TARGET" == "web" ]]; then
  if [[ -z "$WEB_TAR" || ! -f "$WEB_TAR" ]]; then
    echo "[deploy-atomic] ERROR: --web-tar not found: $WEB_TAR" >&2
    exit 1
  fi
  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"
  tar -xzf "$WEB_TAR" -C "$STAGE_DIR"
  if [[ ! -f "$STAGE_DIR/apps/web/server.js" || ! -f "$STAGE_DIR/apps/web/.next/BUILD_ID" ]]; then
    echo "[deploy-atomic] ERROR: Incomplete web package in $WEB_TAR" >&2
    rm -rf "$STAGE_DIR"
    exit 1
  fi
fi
if [[ "$TARGET" == "both" || "$TARGET" == "api" ]]; then
  if [[ -z "$API_FILE" || ! -s "$API_FILE" ]]; then
    echo "[deploy-atomic] ERROR: --api-file missing or empty: $API_FILE" >&2
    rm -rf "$STAGE_DIR" 2>/dev/null || true
    exit 1
  fi
fi

# 1. 创建本次部署前快照（SQLite 在线备份 + 上一版 .next 包）
if [[ -x "$ROOT/ops/rollback-point.sh" ]]; then
  "$ROOT/ops/rollback-point.sh"
fi

# 快照部署前版本指纹，供 --rollback 恢复（见 snapshot_env_version 注释）
snapshot_env_version

SERVICES=()
PLANNED_CSV="$TARGET"
if [[ "$TARGET" == "both" ]]; then PLANNED_CSV="api,web"; fi
cd "$ROOT"

# 2. 严格先切 API 并通过健康门（target=both/api）；API 失败绝不触碰旧 Web！
if [[ "$TARGET" == "both" || "$TARGET" == "api" ]]; then
  if [[ -f "$API_ROOT/main.mjs" ]]; then
    cp -f "$API_ROOT/main.mjs" "$API_ROOT/main.mjs.bak-prev"
  fi
  mv -f "$API_FILE" "$API_ROOT/main.mjs.stage"
  mv -f "$API_ROOT/main.mjs.stage" "$API_ROOT/main.mjs"
  SERVICES+=("api")
  echo "[deploy-atomic] API main.mjs atomically swapped"

  update_env_version
  write_deploy_meta "$TARGET" "$PLANNED_CSV" "$BUILD_SHA" "PENDING" ""
  if ! (docker compose up -d --force-recreate --no-deps api && wait_ready api); then
    echo "[deploy-atomic] ERROR: API recreate/readiness failed; keeping old web untouched and restoring old api" >&2
    rm -rf "$STAGE_DIR" 2>/dev/null || true
    write_deploy_meta "$TARGET" "$PLANNED_CSV" "$BUILD_SHA" "FAILED" "api"
    if restore_api_backup; then
      restore_env_version
      docker compose up -d --force-recreate --no-deps api || true
      wait_ready api || true
      verify_rollback_liveness api || true
    fi
    echo "AUTO_ROLLBACK_ON_DEPLOY_FAIL=api"
    exit 1
  fi
fi

# 3. API 健康门通过后再切 Web（target=both/web），防止 ECONNREFUSED 127.0.0.1:8787
if [[ "$TARGET" == "both" || "$TARGET" == "web" ]]; then
  if ! wait_ready api; then
    echo "[deploy-atomic] ERROR: API readiness gate failed before web swap; old web kept running untouched" >&2
    rm -rf "$STAGE_DIR" 2>/dev/null || true
    exit 1
  fi

  cleanup_inline_baks_keep_stage() {
    rm -rf "$WEB_APP/.next-bak" "$WEB_APP/public.bak" "$WEB_APP/node_modules.bak" \
      "$WEB_ROOT/node_modules.bak" "$WEB_APP/server.js.bak" "$WEB_APP/package.json.bak" 2>/dev/null || true
  }
  cleanup_inline_baks_keep_stage

  # 同步 standalone node_modules、server.js、package.json 与 public（保留 .bak 至验活通过）
  if [[ -d "$STAGE_DIR/node_modules" ]]; then
    rm -rf "$WEB_ROOT/node_modules.stage"
    mv "$STAGE_DIR/node_modules" "$WEB_ROOT/node_modules.stage"
    if [[ -d "$WEB_ROOT/node_modules" ]]; then
      mv "$WEB_ROOT/node_modules" "$WEB_ROOT/node_modules.bak"
    fi
    mv "$WEB_ROOT/node_modules.stage" "$WEB_ROOT/node_modules"
  fi
  if [[ -d "$STAGE_DIR/apps/web/node_modules" ]]; then
    rm -rf "$WEB_APP/node_modules.stage"
    mv "$STAGE_DIR/apps/web/node_modules" "$WEB_APP/node_modules.stage"
    if [[ -d "$WEB_APP/node_modules" ]]; then
      mv "$WEB_APP/node_modules" "$WEB_APP/node_modules.bak"
    fi
    mv "$WEB_APP/node_modules.stage" "$WEB_APP/node_modules"
  fi

  if [[ -f "$WEB_APP/server.js" ]]; then
    cp -f "$WEB_APP/server.js" "$WEB_APP/server.js.bak"
  fi
  cp -f "$STAGE_DIR/apps/web/server.js" "$WEB_APP/server.js.stage"
  mv -f "$WEB_APP/server.js.stage" "$WEB_APP/server.js"
  if [[ -f "$STAGE_DIR/apps/web/package.json" ]]; then
    if [[ -f "$WEB_APP/package.json" ]]; then cp -f "$WEB_APP/package.json" "$WEB_APP/package.json.bak"; fi
    cp -f "$STAGE_DIR/apps/web/package.json" "$WEB_APP/package.json"
  fi
  if [[ -d "$STAGE_DIR/apps/web/public" ]]; then
    rm -rf "$WEB_APP/public.stage"
    mv "$STAGE_DIR/apps/web/public" "$WEB_APP/public.stage"
    if [[ -d "$WEB_APP/public" ]]; then
      mv "$WEB_APP/public" "$WEB_APP/public.bak"
    fi
    mv "$WEB_APP/public.stage" "$WEB_APP/public"
  fi

  # 原子替换 .next（保留 .next-bak 直至 web 探活与本地验活全过）
  mv "$STAGE_DIR/apps/web/.next" "$WEB_APP/.next-stage"
  if [[ -d "$WEB_APP/.next" ]]; then
    mv "$WEB_APP/.next" "$WEB_APP/.next-bak"
  fi
  mv "$WEB_APP/.next-stage" "$WEB_APP/.next"
  rm -rf "$STAGE_DIR"
  SERVICES+=("web")
  echo "[deploy-atomic] Web .next & server.js atomically swapped"

  if [[ "$TARGET" == "web" ]]; then
    update_env_version
  fi
  write_deploy_meta "$TARGET" "$PLANNED_CSV" "$BUILD_SHA" "PENDING" ""
  if ! (docker compose up -d --force-recreate --no-deps web && wait_ready web); then
    echo "[deploy-atomic] ERROR: Web recreate/readiness failed; restoring old web immediately" >&2
    if [[ "$TARGET" == "both" ]]; then
      write_deploy_meta "$TARGET" "$PLANNED_CSV" "$BUILD_SHA" "PARTIAL_API_ONLY" "web"
    else
      write_deploy_meta "$TARGET" "$PLANNED_CSV" "$BUILD_SHA" "FAILED" "web"
    fi
    if restore_web_backup; then
      if [[ "$TARGET" == "web" ]]; then restore_env_version; fi
      docker compose up -d --force-recreate --no-deps web || true
      wait_ready web || true
      verify_rollback_liveness web || true
    fi
    rm -f "$WEB_TAR" 2>/dev/null || true
    echo "AUTO_ROLLBACK_ON_DEPLOY_FAIL=web"
    exit 1
  fi
  rm -f "$WEB_TAR" 2>/dev/null || true
fi

# 4. 探活全部通过后再清 Nginx 缓存并做本地分层验活（仅全部通过才清 .bak 零垃圾残留）
purge_nginx_cache
if [[ ${#SERVICES[@]} -gt 0 ]]; then
  verify_local "${SERVICES[@]}"
fi
cleanup_inline_baks

# 5. 清理任何历史遗留垃圾
rm -f /tmp/release-*.tar.gz /tmp/api-main-*.mjs 2>/dev/null || true
echo "[deploy-atomic] Completed cleanly for: ${SERVICES[*]:-none}"
