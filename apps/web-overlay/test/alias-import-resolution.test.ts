/**
 * 别名导入可解析门禁（@/ → src 下必须真实存在）。
 *
 * 为什么值得一条常驻守卫：next.config.js 里 `typescript.ignoreBuildErrors: false`，
 * 所以一处解析不到的 `@/xxx` 导入不是「编辑器里的一条波浪线」，而是
 * `tsc --noEmit`（scripts/check-frontend-typecheck.mjs，阈值 0）与 `next build`
 * 整站直接失败——部署发不出去、开发环境下该路由 500。
 *
 * 实际事故（2026-12-16 本次深测）：app/admin/navigation/[id]/subcategory/[subId]/page.tsx
 * 从 `@/components/ui/table` 引入 Table 一族组件，但本 vendored 上游快照的
 * components/ui 下从来没有 table.tsx，且这些标识符在 JSX 中一次都没被使用
 * （表格区仍是 TODO 注释）。结果是全站唯一一处 TS2307，卡住整条前端类型门禁。
 * 该 import 已删除；实现表格时请先落地 components/ui/table 再引回。
 *
 * 判定口径（与 tsc 的 paths/`@/*` → ./src/* 一致，不发明第二套规则）：
 *   - 只认 `@/` 前缀（`@scope/pkg` 是第三方包，不在此列）；
 *   - 覆盖静态 import / export-from / 副作用 import / 动态 import()；
 *   - 可解析 = 命中 文件本体、+扩展名、或目录 index.*;
 *   - 事实源（apps/web-overlay/src）与镜像（apps/web/src）**两棵树都要零未解析**：
 *     tsc 读的是镜像，只修事实源会让镜像继续红。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();
const REPO = resolve(ROOT, "..", "..");
const OVERLAY_SRC = join(ROOT, "src");
const MIRROR_SRC = join(REPO, "apps", "web", "src");

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** 静态 import/export-from：语句必须从行首开始，避免把注释里的 "from '@/x'" 误判 */
const STATIC_FROM = /^[ \t]*(?:import|export)[\s\S]*?\bfrom\s*["'](@\/[^"']+)["']/gm;
/** 副作用 import "@/x"（无 from） */
const SIDE_EFFECT = /^[ \t]*import\s*["'](@\/[^"']+)["']/gm;
/** 动态 import("@/x") */
const DYNAMIC = /\bimport\s*\(\s*["'](@\/[^"']+)["']\s*\)/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && CODE_EXT.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

/** `@/a/b` 是否解析到 src 下真实文件（含 +扩展名 与 目录 index.*） */
function resolves(srcDir: string, spec: string): boolean {
  const abs = join(srcDir, spec.slice(2));
  for (const ext of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".css"]) {
    const p = abs + ext;
    if (existsSync(p) && statSync(p).isFile()) return true;
  }
  if (existsSync(abs) && statSync(abs).isFile()) return true;
  if (existsSync(abs) && statSync(abs).isDirectory()) {
    for (const idx of ["index.ts", "index.tsx", "index.js", "index.jsx"]) {
      if (existsSync(join(abs, idx))) return true;
    }
  }
  return false;
}

type Unresolved = { rel: string; line: number; spec: string };

function scan(srcDir: string): { files: number; specs: number; unresolved: Unresolved[] } {
  const files = walk(srcDir);
  const unresolved: Unresolved[] = [];
  let specs = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const re of [STATIC_FROM, SIDE_EFFECT, DYNAMIC]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        specs++;
        if (!resolves(srcDir, m[1])) {
          const rel = file.slice(srcDir.length + 1).replace(/\\/g, "/");
          unresolved.push({ rel, line: text.slice(0, m.index).split("\n").length, spec: m[1] });
        }
      }
    }
  }
  return { files: files.length, specs, unresolved };
}

function report(tree: string, r: { files: number; specs: number; unresolved: Unresolved[] }): string {
  return [
    `[${tree}] 扫描 ${r.files} 个文件、${r.specs} 处 @/ 导入，未解析 ${r.unresolved.length} 处`,
    ...r.unresolved.map((u) => `  ${u.rel}:${u.line} -> ${u.spec}`),
  ].join("\n");
}

describe("@/ 别名导入解析门禁", () => {
  it("overlay 事实源：src 下每条 @/ 导入都能解析到真实文件", () => {
    expect(existsSync(OVERLAY_SRC), "缺少 apps/web-overlay/src").toBe(true);
    const r = scan(OVERLAY_SRC);
    // 守门禁本身别扫空：若 include 口径失效，len 会掉到 0 而测试仍"绿"
    expect(r.files, "扫描到的源文件数异常，疑似 walk 失效").toBeGreaterThan(500);
    expect(r.specs, "扫描到的 @/ 导入数异常，疑似正则失效").toBeGreaterThan(1000);
    expect(r.unresolved, report("overlay", r)).toEqual([]);
  });

  it("apps/web 镜像：src 下每条 @/ 导入都能解析（tsc 读的是镜像）", () => {
    if (!existsSync(MIRROR_SRC)) {
      // 未 vendor / 未 mirror 的干净检出：镜像不存在，跳过（CI 会先 vendor）
      return;
    }
    const r = scan(MIRROR_SRC);
    expect(r.files, "扫描到的镜像源文件数异常，疑似 walk 失效").toBeGreaterThan(500);
    expect(r.unresolved, report("mirror", r)).toEqual([]);
  });
});
