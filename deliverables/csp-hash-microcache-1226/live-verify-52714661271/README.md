# CSP Hash 微缓存 + Report-Only + 互斥 Nginx 真栈证据（run `52714661271`）

- 来源：GitHub Actions `csp-microcache-live-verify` PR run [`52714661271`](https://github.com/xujinlong76-star/znwzdh/actions/runs/52714661271)（同 SHA push run [`52714652143`](https://github.com/xujinlong76-star/znwzdh/actions/runs/52714652143) 同绿）
- 提交 SHA：`ee3634e491d675d6cfcb787e0730e20c54f19110`（变基 `main@4c5dff766` 前的真栈取证；本次变基对 `apps/web-overlay/src/`、`deploy/nginx/` 与 `.github/workflows/csp-microcache-live-verify.yml` 零差异）
- Artifact：`csp-microcache-live-evidence`（ID `18225277956`，`707,969 B`，zip SHA-256：`b452b4e99ad9f21fbf6d6d95c4e41bb878bb4adca2a2746bfb98a67a613daa8b`）
- 状态：**未合并、未部署，停等独立审核**

## 汇总结论

- `summary.txt`：`summary: A_healthy_bypass=0 B_unavailable=0 C_degraded=0 NGINX_live=0`
- `phase-a-healthy-and-bypass.json`：`PASS`，`failures: []`，`missingHashes: []`
  - `payloadMetrics`：`identityBytes=441,666` / `gzipBytes=87,066` / `brBytes=42,320` / `cspHeaderBytes=1,980`（`local-recompressed` 口径）
  - `hitLatencyMs`（10 次命中）：`min=2.255ms / p50=2.929ms / p95=4.229ms / max=4.229ms / mean=3.046ms`
- `phase-b-unavailable.json`：`PASS`，`failures: []`（真实 `csp-too-large` 熔断 + 短路 `BYPASS-circuit-open`）
- `phase-c-degraded.json`：`PASS`，`failures: []`（连续两次 `BYPASS-degraded-catalog`）
- `nginx-config-test.txt`：Mode B（`edge=1`）与 Mode A（默认 `edge=0`）两次 `nginx -t` 均 `syntax is ok` / `test is successful`
- `curl-headers-nginx.txt`：
  - **`[DIRECT-RO]`（`NAVHUB_CSP_REPORT_ONLY=1` 直连 `:3003`）**：`x-home-cache: MISS → HIT`，仅下发纯 hash `Content-Security-Policy-Report-Only`（无 enforce `Content-Security-Policy` 头）
  - **`[NGINX-RO]`（`NAVHUB_CSP_REPORT_ONLY=1` 经 Nginx `:3083`）**：`X-Edge-Cache: MISS → MISS`（fail-closed，绝不边缘缓存未 enforce 响应）
  - **`[NGINX-DEFAULT]`（Mode A 默认 `edge=0`）**：`X-Edge-Cache: BYPASS` + `x-home-cache: HIT`（仅应用层 15s 微缓存生效，杜绝 30s 叠加陈旧）
  - **`[NGINX-B]`（Mode B `edge=1`）**：`MISS → HIT → coalesced HIT → Cookie BYPASS(nonce) → 16s STALE → HIT`
  - **`[NGINX-C]`（降级上游 `:3082`）**：连续两次 `BYPASS-degraded-catalog` + `X-Edge-Cache: MISS`（绝不 `HIT`）
  - **安全头去重**：全部 `[NGINX-*]` 响应 `X-Content-Type-Options` / `Referrer-Policy` 均恰为 1 次，纯 HTTP 省略 `Strict-Transport-Security`
- `memory-linux.txt`（Linux `/proc/<pid>/status`）：
  - `api`：`VmRSS=282,220 kB`（`VmHWM=445,360 kB`）
  - `web-a`：`VmRSS=209,388 kB`（`VmHWM=256,732 kB`）
  - `web-c`：`VmRSS=212,712 kB`（`VmHWM=212,712 kB`）
  - `web-ro`：`VmRSS=223,884 kB`（`VmHWM=223,884 kB`）
  - `nginx`：`VmRSS=2,588–3,476 kB`

## 整页截图（真实 Chromium + `API + next build/start`）

| 文件 | 视口 | SHA-256 | 实审结论 |
| :--- | :--- | :--- | :--- |
| `screenshots/home-1920.png` | `1920×1080` | `3275c17758cb42d8a474109062e7f2ecc8ba8608ef815a2b21cb8a6917f8ceaf` | 无降级横幅、无横向溢出、图标/页脚正常、0 控制台/CSP 违规 |
| `screenshots/home-390.png` | `390×844` | `8fceca834f5fd3132687424590d17b83fb1b34225ba907e5c87e5dd106604643` | 无降级横幅、无横向溢出、卡片/胶囊/页脚正常；长图中 `position: fixed` 底栏出现于首屏高度处属 Playwright `fullPage: true` 截屏机制，非本 PR 改动引入 |
