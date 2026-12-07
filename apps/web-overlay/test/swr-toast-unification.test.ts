/**
 * §1.2 SWR 下沉 + Toast 统一守卫（前端升级 Wave 1，2026-12-07）。
 *
 * 钉死的形状：
 *   1. SWR 只在 admin 子树出现：根 providers 不得 import swr / 挂 SWRConfig，
 *      SWRConfig 由 admin 布局链（AdminLayoutClient）挂载，配置口径与下沉前
 *      一致（provider 新 Map、revalidateOnFocus/Reconnect 关）。
 *   2. Toast 只剩 Sonner 一条通道：layout 不再挂 Radix Toaster，
 *      shell-background 不再导出 Toaster，ui/toast.tsx 与 ui/toaster.tsx
 *      已删除，package.json 不再有 @radix-ui/react-toast。
 *   3. use-toast 是转发 sonner 的薄适配层：destructive 走 error 通道并
 *      触发 assertive 播报区（B12 语义保留），其余走默认通道；
 *      SonnerToaster 挂 closeButton 且有 assertive 播报区。
 *
 * R7 证伪：本守卫在 §1.2 修复前源码上必红——旧 providers 静态 import
 * SWRConfig、旧 layout 挂 Radix Toaster、旧 use-toast 是 Radix 状态仓库
 * （不 import sonner）、ui/toast.tsx 与 react-toast 依赖都在。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayPath(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return hit;
}

function overlaySource(rel: string): string {
  return readFileSync(overlayPath(rel), "utf8");
}

function overlayExists(rel: string): boolean {
  try {
    overlayPath(rel);
    return true;
  } catch {
    return false;
  }
}

describe("§1.2 SWR 下沉：公开路由根 chunk 不带 swr", () => {
  it("根 providers 不 import swr、不挂 SWRConfig", () => {
    const src = overlaySource("src/components/providers.tsx");
    expect(src).not.toMatch(/from\s*['"]swr['"]/);
    // 注释里可提及下沉去向；禁止的是 JSX 挂载
    expect(src).not.toMatch(/<SWRConfig[\s>]/);
  });

  it("SWRConfig 在 admin 布局链挂载且口径不变", () => {
    const client = overlaySource("src/app/admin/AdminLayoutClient.tsx");
    expect(client).toMatch(/import\s*\{\s*SWRConfig\s*\}\s*from\s*['"]swr['"]/);
    expect(client).toContain("provider: () => new Map()");
    expect(client).toContain("revalidateOnFocus: false");
    expect(client).toContain("revalidateOnReconnect: false");
  });

  it("swr 的 import 只剩 admin 子树文件", () => {
    const { readdirSync } = require("node:fs") as typeof import("node:fs");
    const srcDir = overlayPath("src");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = readFileSync(full, "utf8");
          if (/from\s*['"]swr['"]/.test(text)) offenders.push(full.slice(srcDir.length + 1).replace(/\\/g, "/"));
        }
      }
    };
    walk(srcDir);
    expect(offenders.length).toBeGreaterThan(0);
    for (const file of offenders) {
      expect(file.startsWith("app/admin/"), `swr import 越界：${file}`).toBe(true);
    }
  });
});

describe("§1.2 Toast 统一：只剩 Sonner 一条通道", () => {
  it("layout 不再挂 Radix Toaster，shell-background 不再导出 Toaster", () => {
    const layout = overlaySource("src/app/layout.tsx");
    expect(layout).not.toContain("<Toaster");
    expect(layout).not.toMatch(/^\s*Toaster,\s*$/m);
    const shell = overlaySource("src/components/shell-background.tsx");
    expect(shell).not.toContain("ui/toaster");
    expect(shell).not.toMatch(/export const Toaster/);
  });

  it("Radix toast 组件与依赖已退役", () => {
    expect(overlayExists("src/components/ui/toast.tsx")).toBe(false);
    expect(overlayExists("src/components/ui/toaster.tsx")).toBe(false);
    expect(overlayExists("src/registry/new-york/ui/toast.tsx")).toBe(false);
    expect(overlayExists("src/registry/new-york/ui/toaster.tsx")).toBe(false);
    const pkg = overlaySource("package.json");
    expect(pkg).not.toContain("@radix-ui/react-toast");
  });

  it("use-toast 是转发 sonner 的薄适配层，destructive 走 error+assertive", () => {
    const adapter = overlaySource("src/components/ui/use-toast.ts");
    expect(adapter).toMatch(/from\s*['"]sonner['"]/);
    expect(adapter).toContain("sonnerToast.error");
    expect(adapter).toContain("navhub-toast-assertive");
    expect(adapter).not.toContain("@radix-ui/react-toast");
    // 旧 Radix 状态仓库的标志不得残留
    expect(adapter).not.toContain("ADD_TOAST");
  });

  it("SonnerToaster 挂 closeButton 且有 assertive 播报区", () => {
    const providers = overlaySource("src/components/providers.tsx");
    expect(providers).toContain("closeButton");
    expect(providers).toContain('id="navhub-toast-assertive"');
    expect(providers).toContain('aria-live="assertive"');
  });
});
