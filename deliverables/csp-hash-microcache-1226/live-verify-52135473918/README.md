# CSP hash + 15s 首页微缓存 + 真实 Nginx 1.28.3 补证（Actions run `52135473918`）

- **Workflow**: `csp-microcache-live-verify` #15 (`push`) & #16 (`pull_request`)，已合流 `github/main@1ef2bcecb`
- **Push Run URL**: https://github.com/xujinlong76-star/znwzdh/actions/runs/52135473918 (`Success`, `4m 15s`, job `4m 6s`)
- **PR Run URL**: https://github.com/xujinlong76-star/znwzdh/actions/runs/52135479596 (`Success`, `3m 5s`, job `2m 58s`)
- **Commit SHA**: `7aa156d70a84288ebe025094d8aba10914d9fe08`
- **Artifact (`52135473918`)**: `csp-microcache-live-evidence`（ID `17985728651`，`679,706` B，`sha256:0e786c4d3064bb72a4257ddd49a78181a8a9f963c42fa2a09399fdd1418176fd`）
- **Summary**: `A_healthy_bypass=0 B_unavailable=0 C_degraded=0 NGINX_live=0`（step 12 诊断步跳过）

## 文件清单

| 文件 | 内容 |
| :--- | :--- |
| `summary.txt` | 三阶段 + Nginx 真机验证退出码汇总（全 `0`） |
| `nginx-config-test.txt` | `nginx -t` 校验 `deploy/nginx/58q8-home-microcache-{http,location}.conf` 成功原文 |
| `curl-headers-nginx.txt` | 直连应用 `3000` + 经 Nginx 1.28.3（`3080`/`3082`）的原始 `curl -sSD -` 响应头（含 `MISS→HIT`、query 合并 `HIT`、Cookie `BYPASS` + nonce、16s 过期 `STALE` → 1s 后新鲜 `HIT`、降级页双 `MISS` 绝不 `HIT`） |
| `phase-a-healthy-and-bypass.json` | Phase A 健康中枢 1,649 站全 7 项检查、payload、`inlineAudit`（15/13/2，`missingHashes: []`）、10 次 `HIT` 延迟分位、`wireLog` |
| `phase-b-unavailable.json` | Phase B 超 8192B report-uri 真触发 `BYPASS-csp-too-large` → `BYPASS-circuit-open` |
| `phase-c-degraded.json` | Phase C 不可达中枢连续两次 `BYPASS-degraded-catalog`（`closed`，完整 `Vary`） |
| `screenshots/home-1920.png` | 1920 视口全页截图（`200 / HIT / hash / 0 consoleError / 0 cspViolation / overflow=false`） |
| `screenshots/home-390.png` | 390 视口全页截图（`200 / HIT / hash / 0 consoleError / 0 cspViolation / overflow=false`） |

## 实测关键指标

- **Payload（`local-recompressed` 口径，`wireContentEncoding: "gzip"`）**：`identityBytes=441358`、`gzipBytes=86999`、`brBytes=42302`、`cspHeaderBytes=1980`。
- **10 次连续 `HIT` 延迟（ms）**：`min=4.5`、`p50=5.911`、`p95=8.515`、`max=8.515`、`mean=6.086`。
- **Nginx 真机 `curl` 状态序列**：`DIRECT MISS → HIT`；`NGINX-A MISS → HIT → coalesced HIT → Cookie BYPASS(nonce) → 16s STALE → +1s HIT(bg refresh)`；`NGINX-C degraded MISS → MISS`（绝不 `HIT`）。
- **注意**：本机 Windows 宿主 `127.0.0.1` 回环仍为 `ETIMEDOUT`，真栈 `curl` 与截图证据取自 Linux CI `ubuntu-latest`。另外，Nginx 模板中 `add_header X-Content-Type-Options / Referrer-Policy` 与 Next.js 上游同名头叠加输出两次，现网落位时可按站点安全头 snippet 去重。
