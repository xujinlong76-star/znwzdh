/**
 * 共享 JS 地板守卫（P0-2 地板瘦身，2026-12-04）。
 *
 * 事故形状：根布局同步集（layout + providers）里挂着纯装饰动效、全站
 * TooltipProvider、双主题系统与水合后才有意义的悬浮件，每条路由——
 * 包括 /_not-found 这样的最轻页面——都要为它们付约 0.80 MB 首屏 JS
 * （深研实测地板 800,788 B / gzip 256,130 B，budget-s4 前口径）。
 *
 * 本守卫锁住瘦身后的形状，防止后续重构静默改回去：
 *   1. providers.tsx 不得静态 import 流光画布 / 插件主题运行时 /
 *      TooltipProvider / 全局撤销 hook（四者必须动态加载）；
 *   2. layout.tsx 不得静态 import 撤销条 / 浮坞 / 小猫加载器 /
 *      成长感知 / Radix Toaster（五者走 shell-background 的 ssr:false 壳）；
 *   3. 主题系统只剩一套同步实现：theme-provider.tsx 不得 import
 *      next-themes，useTheme 调用方一律从 theme-provider 取；
 *   4. shell-background 的五件动态导出必须保持 ssr:false。
 *
 * R7 证伪：本守卫在瘦身前源码（ad9623556）上必红——旧 providers.tsx
 * 静态 import FluidGlassCanvas/initThemeRuntime/TooltipProvider/
 * useGlobalUndo，旧 layout.tsx 静态 import UndoBar 等五件，
 * 旧 theme-provider.tsx 直接 re-export next-themes。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

function overlaySrcDir(): string {
  const candidates = [resolve(HERE, "..", "src"), resolve(HERE, "..", "..", "web-overlay", "src")];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay src");
  return hit;
}

function staticImportOf(src: string, specifier: string): boolean {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^import\\s[^;]*from\\s*['"]${escaped}['"]`, "m").test(src);
}

describe("共享 JS 地板：根布局同步集不得回涨", () => {
  it("providers.tsx 不静态 import 画布/主题运行时/Tooltip/撤销 hook", () => {
    const src = overlaySource("src/components/providers.tsx");
    for (const spec of [
      "@/components/theme/fluid-glass-canvas",
      "@/lib/plugins/theme-runtime",
      "@/components/ui/tooltip",
      "@/hooks/use-global-undo",
    ]) {
      expect(staticImportOf(src, spec), `providers 不得静态 import ${spec}`).toBe(false);
    }
    // 四者必须以动态形式存在（功能不丢，只是异步）
    expect(src).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\('@\/components\/theme\/fluid-glass-canvas'\)/);
    expect(src).toMatch(/import\('@\/lib\/plugins\/theme-runtime'\)/);
    expect(src).toMatch(/dynamic\(\s*\(\)\s*=>\s*import\('@\/components\/global-undo-runtime'\)/);
  });

  it("layout.tsx 不静态 import 五件悬浮/感知件", () => {
    const src = overlaySource("src/app/layout.tsx");
    for (const spec of [
      "@/components/undo-bar",
      "@/components/global-floating-dock",
      "@/components/xiaomaomao-loader",
      "@/components/growth/growth-tracker",
      "@/components/ui/toaster",
    ]) {
      expect(staticImportOf(src, spec), `layout 不得静态 import ${spec}`).toBe(false);
    }
    expect(staticImportOf(src, "@/components/shell-background")).toBe(true);
  });

  it("shell-background 五件动态导出保持 ssr:false", () => {
    const src = overlaySource("src/components/shell-background.tsx");
    for (const name of ["UndoBar", "GlobalFloatingDock", "XiaomaomaoLoader", "GrowthTracker", "Toaster"]) {
      const block = new RegExp(`export const ${name} = dynamic\\([\\s\\S]*?\\{ ssr: false`);
      expect(block.test(src), `${name} 必须 ssr:false 动态导出`).toBe(true);
    }
  });

  it("主题只剩一套同步实现：overlay 不再 import next-themes", () => {
    const provider = overlaySource("src/components/theme-provider.tsx");
    expect(provider).not.toMatch(/from\s*['"]next-themes['"]/);
    expect(provider).toContain("export function useTheme");
    const srcDir = overlaySrcDir();
    // 唯一例外：src/app/components/theme-provider.tsx 是上游文件的镜像覆盖件——
    // 上游底座同名文件 import "next-themes/dist/types"，0.4.6 起该子路径已移除（TS2307），
    // 本文件改从包根取类型以覆盖它；overlay 内零引用方，运行时主题仍走自研 provider。
    // 例外本身也被锁死：不得 import next-themes/dist 子路径（见本用例末尾断言）。
    const NEXT_THEMES_ALLOWLIST = new Set(["app/components/theme-provider.tsx"]);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = readFileSync(full, "utf8");
          if (/from\s*['"]next-themes['"]/.test(text)) {
            const rel = full.slice(srcDir.length + 1);
            if (!NEXT_THEMES_ALLOWLIST.has(rel)) offenders.push(rel);
          }
        }
      }
    };
    walk(srcDir);
    expect(offenders).toEqual([]);
    // 例外锁死：覆盖件只许从包根 import，不得碰已移除的 dist 子路径（只判行首 import 语句，注释说明不计）。
    expect(overlaySource("src/app/components/theme-provider.tsx")).not.toMatch(/^import\s[^;]*from\s*['"]next-themes\/dist/m);
  });

  it("Tooltip 自带 Provider 兜底（根布局无 Provider 时不崩）", () => {
    const src = overlaySource("src/components/ui/tooltip.tsx");
    expect(src).toContain("TooltipScopeContext");
    expect(src).toMatch(/inScope \? \(/);
  });
});
