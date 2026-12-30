import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGtagConfigScript, resolveGaId } from "../src/lib/ga-config.ts";

const ROOT = resolve(import.meta.dirname, "../../..");

describe("GA4 GA_ID 校验与 gtag 脚本构建", () => {
  it("接受合法 GA4 衡量 ID 并去除首尾空白（修复 .env 尾随空格静默失效）", () => {
    expect(resolveGaId("G-ABCD1234")).toBe("G-ABCD1234");
    expect(resolveGaId("  G-9XYZ001 \r\n")).toBe("G-9XYZ001");
    expect(buildGtagConfigScript(" G-9XYZ001 ")).toContain("gtag('config', 'G-9XYZ001');");
  });

  it("拒绝空值、非 GA4 前缀、小写与 XSS 注入载荷", () => {
    const bad = [
      undefined,
      null,
      "",
      "   ",
      "UA-123456-1",
      "GTM-ABC123",
      "g-abc123",
      "G-abc123",
      "G-ABC123'><script>alert(1)</script>",
      "G-ABC123';alert(1);//",
      "G-",
    ];
    for (const v of bad) {
      expect(resolveGaId(v), `应拒绝非法值 ${JSON.stringify(v)}`).toBeNull();
      expect(buildGtagConfigScript(v), `非法值不得产出脚本 ${JSON.stringify(v)}`).toBe("");
    }
  });
});

describe("GA4 env 生效路径接线（layout / Dockerfile / compose）", () => {
  it("layout.tsx 使用 resolveGaId + buildGtagConfigScript，且仅在合法 ID 时输出 preconnect 与 gtag", () => {
    const layout = readFileSync(resolve(ROOT, "apps/web-overlay/src/app/layout.tsx"), "utf8");
    expect(layout).toContain("resolveGaId(process.env.GA_ID)");
    expect(layout).toContain("buildGtagConfigScript(gaId)");
    expect(layout).toContain("{gaId ? <link rel=\"preconnect\" href=\"https://www.googletagmanager.com\" /> : null}");
  });

  it("Dockerfile.web 与 docker-compose.yml 均同时接线构建期 build.args 与运行时 environment", () => {
    const dockerfile = readFileSync(resolve(ROOT, "docker/Dockerfile.web"), "utf8");
    const compose = readFileSync(resolve(ROOT, "docker/docker-compose.yml"), "utf8");
    expect(dockerfile).toMatch(/^ARG GA_ID=/m);
    expect(dockerfile).toContain('GA_ID="$GA_ID"');
    const buildArgsSection = compose.slice(compose.indexOf("args:"), compose.indexOf("image: navhub/web:0.1.0"));
    expect(buildArgsSection).toMatch(/^\s+GA_ID:\s*\$\{GA_ID:-\}/m);
    const envSection = compose.slice(compose.indexOf("container_name: navhub-web"), compose.indexOf("container_name: navhub-mcp"));
    expect(envSection).toMatch(/^\s+GA_ID:\s*\$\{GA_ID:-\}/m);
  });
});
