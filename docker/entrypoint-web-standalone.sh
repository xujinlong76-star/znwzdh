#!/bin/sh
# Web standalone 镜像入口（Dockerfile.web.slim 专用）。
# 与 docker/entrypoint-web.sh 的差别只有最后一行：standalone 用 node server.js，不是 pnpm start。
set -e
SECRET_FILE="${NAVHUB_SESSION_SECRET_FILE:-/data/.session-secret}"
if [ -z "$NAVHUB_SESSION_SECRET" ]; then
  if [ -f "$SECRET_FILE" ]; then
    NAVHUB_SESSION_SECRET="$(cat "$SECRET_FILE")"
  else
    NAVHUB_SESSION_SECRET="$(node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))")"
    echo "[navhub-web-slim] 未发现 $SECRET_FILE（api 尚未启动？），已生成临时 secret——本容器重启后所有 session 将失效"
  fi
  export NAVHUB_SESSION_SECRET
fi
# standalone 按 workspace 根布局生成，server.js 在 apps/web/server.js（未设 outputFileTracingRoot）
exec node /app/apps/web/server.js
