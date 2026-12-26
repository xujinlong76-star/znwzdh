# CSP 微缓存真栈三 Phase 全绿证据（Actions run `51924881484`）

- **Workflow**: `csp-microcache-live-verify` #4 (`ubuntu-latest`, Next.js `16.5.3` Turbopack)
- **Run URL**: https://github.com/xujinlong76-star/znwzdh/actions/runs/51924881484
- **Job URL**: https://github.com/xujinlong76-star/znwzdh/actions/runs/51924881484/job/160540467338
- **Commit SHA**: `887eff0881bb701ed2548237c796850ed9ae7a97`（已合入 `github/main@b8577b19d`）
- **Status / Duration**: `Success`（总耗时 `3m 2s`，job `2m 55s`）
- **Artifact**: `csp-microcache-live-evidence`（ID `17903476313`，`676,683` B，`sha256:d3caa1ddca421d8ddbbabca9784c37005e7e7ac3da26a6ca86f88554e0908807`）
- **Summary**: `A_healthy_bypass=0 B_unavailable=0 C_degraded=0`（step 12 诊断步跳过）

## 文件清单

| 文件 | 内容 |
| :--- | :--- |
| `summary.txt` | 三阶段退出码汇总（全 `0`） |
| `phase-a-healthy-and-bypass.json` | Phase A（端口 `3000`，健康中枢 1,649 站）：7/7 检查通过、payload 字节、`inlineAudit`（15 段 / 13 可执行 / `missingHashes: []`）、10 次 `HIT` 延迟分位、双视口截图检查、完整脱敏 `wireLog` |
| `phase-b-unavailable.json` | Phase B（端口 `3001`，超 8192B `NAVHUB_CSP_REPORT_URI`）：真触发 `csp-too-large` → `circuit=open` → `BYPASS-circuit-open` + `wireLog` |
| `phase-c-degraded.json` | Phase C（端口 `3002`，不可达中枢 `127.0.0.1:1` + 清 `.next/cache`）：连续两次 `BYPASS-degraded-catalog` + `circuit=closed` + 完整 `Vary` + `wireLog` |
| `screenshots/home-1920.png` | 1920×1080 全页截图（`200`、`HIT`、`hash` 档、`0` consoleError、`0` cspViolation、无横向溢出） |
| `screenshots/home-390.png` | 390×844 全页截图（`200`、`HIT`、`hash` 档、`0` consoleError、`0` cspViolation、无横向溢出） |
| `seed.log` / `web-phase-*.log` | CI 种子库与三阶段独立端口服务日志 |

## 实测关键指标

- **Payload（`local-recompressed` 口径，`node:zlib` 对解码后响应体重压缩，非 wire `Content-Encoding` 字节）**：`identityBytes=441116`、`gzipBytes=86906`、`brBytes=42339`、`cspHeaderBytes=1980`（`wireContentEncoding: "gzip"`）。
- **内联脚本审计**：`totalInline=15`、`execInlineCount=13`、`ldJsonCount=2`、`ldJsonInvalid=0`、`missingHashes=[]`、`ldJsonLeakedIntoCsp=[]`。
- **10 次连续 `HIT` 延迟（ms）**：`min=4.066`、`p50=5.342`、`p95=8.076`、`max=8.076`、`mean=5.743`。
- **`Vary` 响应头口径备注**：
  - 微缓存直出路径（`MISS`、`HIT`、`HEAD`、`coalesced`、`BYPASS-degraded-catalog`）由 `proxy.ts` 直接返回 `new NextResponse`，线上完整保留 `Vary: Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language, Accept-Encoding`。
  - 个性化/伪造头旁路路径（`cookie-*`、`auth`、`sensitive-query`、`forged-headers-sites`）经 `NextResponse.next()` 交由 Next.js 16.5.3 `invokeRender`，Next.js 管线覆盖 `Vary` 为 `rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding`，但 `Cache-Control: private, no-store, max-age=0, must-revalidate`（及 `sites` 的 `private, no-cache, no-store...`）均已完整保留，严禁任何共享反代缓存串话。
- **CI `NAVHUB_HOME_MIN_BYTES` 说明**：CI `pnpm seed` 导入 1,649 站（健康首页 441,116 B，降级页 ~306,574 B）；仅工作流脚本通过 `NAVHUB_HOME_MIN_BYTES=300000` 适配种子库规模，生产源码默认值仍守 `550_000`。
