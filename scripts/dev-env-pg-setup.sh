#!/usr/bin/env bash
# znwzdh 本机 PostgreSQL 测试库搭建（2026-12-17 用户拍板：就在 Muse 云电脑补齐）
# 目标：可丢弃测试库，只听 localhost:5432，不连生产、不放生产数据。
# 机器重置后系统包与集群会丢，重跑本脚本即可复现（实测全程约 1 分钟）。
# 注：本机 home 目录对非 root 用户不可达（overlay 权限映射），数据目录只能用
# apt 集群默认位置 /var/lib/postgresql/16/main（postgres 用户），不能放 ~/workspace。
set -euo pipefail

PGBIN="/usr/lib/postgresql/16/bin"

# 1) 系统包：PostgreSQL 16 + pgvector（Ubuntu 的 postgresql-16 自带 pg_trgm）
# 全量 apt-get update 在本机镜像上会挂数分钟，改用定向源（noble/main+universe）约 12 秒。
if [ ! -x "$PGBIN/postgres" ]; then
  mkdir -p /tmp/apt-pg/lists/partial /tmp/apt-pg/cache/archives/partial
  cat > /tmp/apt-pg/ubuntu.sources <<'EOF'
Types: deb
URIs: http://azure.archive.ubuntu.com/ubuntu
Suites: noble noble-updates
Components: main universe
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
  APT_OPTS="-o Dir::State::lists=/tmp/apt-pg/lists -o Dir::Cache=/tmp/apt-pg/cache \
    -o Dir::Etc::sourcelist=/tmp/apt-pg/ubuntu.sources -o Dir::Etc::sourceparts=- \
    -o Acquire::Languages=none -o Acquire::http::Timeout=20 -o Acquire::Retries=1"
  apt-get $APT_OPTS update
  # 本机镜像自带 policy-rc.d 拒绝服务自启，装包只建集群不拉起，正合所需
  DEBIAN_FRONTEND=noninteractive apt-get $APT_OPTS install -y --no-install-recommends \
    postgresql-16 postgresql-16-pgvector
fi
"$PGBIN/psql" --version

# 2) 启动 apt 集群（listen_addresses 默认 localhost）
pg_lsclusters
if ! pg_lsclusters | grep -q "online"; then
  pg_ctlcluster 16 main start
fi
pg_lsclusters

# 3) 测试角色 + 测试库 + 扩展（口令 navhub 与仓库 run-pg-suite.mjs 示例一致，非生产凭据）
runuser -u postgres -- "$PGBIN/psql" -v ON_ERROR_STOP=1 -d postgres <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'navhub') THEN
    CREATE ROLE navhub LOGIN PASSWORD 'navhub';
  END IF;
END $$;
SQL
runuser -u postgres -- "$PGBIN/psql" -d postgres -tc \
  "SELECT 1 FROM pg_database WHERE datname='navhub_test'" | grep -q 1 \
  || runuser -u postgres -- "$PGBIN/createdb" -O navhub navhub_test
runuser -u postgres -- "$PGBIN/psql" -v ON_ERROR_STOP=1 -d navhub_test \
  -c "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;" \
  -c "CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;"

# 4) 验收：以 navhub 身份走 TCP 连测试库（与测试套件同一路径）
export PGPASSWORD=navhub
"$PGBIN/psql" -h 127.0.0.1 -p 5432 -U navhub -d navhub_test -v ON_ERROR_STOP=1 \
  -c "SELECT version();" \
  -c "SELECT extname, extversion, extnamespace::regnamespace AS schema FROM pg_extension ORDER BY extname;" \
  -c "SELECT '[1,2,3]'::vector AS vector_smoke, similarity('navhub','navhub') AS trgm_smoke;"
echo "NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test"
