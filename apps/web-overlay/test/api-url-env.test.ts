/**
 * NEXT_PUBLIC_API_URL 命名雷（2026-12-14）：中枢地址是服务端专用配置，
 * NEXT_PUBLIC_ 前缀一旦被 client 代码引用会被构建期内联进浏览器包
 * （内网 http://api:8787 泄露 + 浏览器直连内网）。新名 NAVHUB_API_URL
 * 优先，旧名仅作兼容回落；Docker 构建期只设新名。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  readFileSync(new URL("../../../" + rel, import.meta.url), "utf8");

const CODE_FILES = [
  "apps/web-overlay/src/app/api/health/route.ts",
  "apps/web-overlay/src/app/api/hub/[...path]/route.ts",
  "apps/web-overlay/src/app/api/me/[[...path]]/route.ts",
  "apps/web-overlay/src/app/api/search/route.ts",
  "apps/web-overlay/src/app/api/submissions/[number]/route.ts",
  "apps/web-overlay/src/app/api/submissions/route.ts",
  "apps/web-overlay/src/app/s/[code]/route.ts",
  "apps/web-overlay/src/lib/server/hub-session-check.ts",
  "apps/web-overlay/src/lib/server/me-overview.ts",
  "apps/web-overlay/src/lib/server/hub.ts",
  "apps/web-overlay/src/lib/github.ts",
  "apps/web-overlay/src/lib/hub-read-proxy.ts",
];

describe("NAVHUB_API_URL 优先、旧名回落", () => {
  it("全部引用点走 hubBaseUrl 唯一入口，不再直读 env", () => {
    // 2026-12-18 上游地址统一解析（lib/hub-base-url）：12 个引用点已全迁
    // hubBaseUrl()，各自手写回落链已删；旧锚点（文件内新名在旧名之前）
    // 随之失效。意图不变且更严：引用点不许直读任一名字，优先级只在
    // 唯一入口一处钉住——新名在旧名之前。
    for (const f of CODE_FILES) {
      const src = read(f);
      expect(src, f).toContain("hubBaseUrl()");
      expect(src, f).not.toContain("process.env.NAVHUB_API_URL");
      expect(src, f).not.toContain("process.env.NEXT_PUBLIC_API_URL");
    }
    const hubBase = read("apps/web-overlay/src/lib/hub-base-url.ts");
    const navhub = hubBase.indexOf("'NAVHUB_API_URL'");
    const legacy = hubBase.indexOf("'NEXT_PUBLIC_API_URL'");
    expect(navhub).toBeGreaterThanOrEqual(0);
    expect(legacy).toBeGreaterThan(navhub);
  });

  it("Docker 构建期只设新名；slim 补 CSP nonce ARG 与 web 对齐", () => {
    for (const f of ["docker/Dockerfile.web", "docker/Dockerfile.web.slim"]) {
      const src = read(f);
      expect(src, f).toContain("NAVHUB_API_URL=http://api:8787");
      expect(src, f).not.toContain("NEXT_PUBLIC_API_URL=http://api:8787");
      expect(src, f).toContain("ARG NAVHUB_CSP_NONCE=");
    }
  });
});
