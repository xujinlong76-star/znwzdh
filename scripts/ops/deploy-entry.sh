#!/usr/bin/env bash
# navhub-deploy 低权部署账号的 forced-command 入口（2026-12-18 安全改造）。
#
# 安装位置：服务器 /usr/local/bin/navhub-deploy-entry（root 所有、0755，
# navhub-deploy 不可写）。authorized_keys 一行：
#   restrict,command="/usr/local/bin/navhub-deploy-entry" ssh-ed25519 AAAA... github-deploy
# restrict = no-pty/no-port-forwarding/no-agent-forwarding/no-X11/no-user-rc。
# 本脚本只认 SSH_ORIGINAL_COMMAND 的三种形态，其余一律拒绝：
#   1. scp -t /tmp/release-<12位hex>.tar.gz   （scp -O 旧协议上传 web 包）
#   2. scp -t /tmp/api-main-<12位hex>.mjs     （scp -O 上传 api 单文件）
#   3. deploy --target=both|web|api --version=<semver> --sha=<40位hex>
#   4. rollback
#   5. logs（回滚前打印 api 容器日志尾部，只读）
# deploy/rollback 经 sudoers 唯一放行行以 root 执行 root 所有的
# deploy-atomic.sh（见 docs/CI-CD-PIPELINE.md 安全启用步骤）；
# 部署密钥本身拿不到 shell、写不了 ops 脚本、碰不到其它路径。
# docker 组等同 root，故 navhub-deploy 不进 docker 组，走 sudo 单命令放行。
set -euo pipefail

ATOMIC="/www/wwwroot/www.58q8.com/ops/deploy-atomic.sh"
CMD="${SSH_ORIGINAL_COMMAND:-}"

case "$CMD" in
  "scp -t /tmp/release-"*".tar.gz"|"scp -t /tmp/api-main-"*".mjs")
    dest="${CMD#scp -t }"
    if [[ "$dest" =~ ^/tmp/(release-[0-9a-f]{12}\.tar\.gz|api-main-[0-9a-f]{12}\.mjs)$ ]]; then
      exec scp -t "$dest"
    fi
    echo "deploy-entry: upload path rejected: $dest" >&2
    exit 2
    ;;
  "deploy "*)
    # 严格逐字解析，不 eval、不透传未校验参数。
    target="" version="" sha=""
    for tok in $CMD; do
      case "$tok" in
        deploy) ;;
        --target=both|--target=web|--target=api) target="${tok#--target=}" ;;
        --version=*) version="${tok#--version=}" ;;
        --sha=*) sha="${tok#--sha=}" ;;
        *) echo "deploy-entry: arg rejected: $tok" >&2; exit 2 ;;
      esac
    done
    if [[ -z "$target" || ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?$ || ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
      echo "deploy-entry: deploy args invalid" >&2
      exit 2
    fi
    short="${sha:0:12}"
    args=(--target="$target" --version="$version" --sha="$sha")
    if [[ "$target" == "both" || "$target" == "web" ]]; then
      args+=(--web-tar="/tmp/release-${short}.tar.gz")
    fi
    if [[ "$target" == "both" || "$target" == "api" ]]; then
      args+=(--api-file="/tmp/api-main-${short}.mjs")
    fi
    exec sudo -n "$ATOMIC" "${args[@]}"
    ;;
  "rollback")
    exec sudo -n "$ATOMIC" --rollback
    ;;
  "logs")
    exec sudo -n "$ATOMIC" --logs
    ;;
  *)
    echo "deploy-entry: command rejected" >&2
    exit 2
    ;;
esac
