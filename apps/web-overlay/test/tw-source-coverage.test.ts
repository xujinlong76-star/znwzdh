import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const SRC = join(WEB, "src");
const STYLES = join(SRC, "styles");
const GLOBALS = join(STYLES, "globals.css");
const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mdx"]);

function walkSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkSources(p, out);
    else if (EXTS.has(name.slice(name.lastIndexOf(".")))) out.push(p);
  }
  return out;
}

function repoRoot(): string | null {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: WEB, encoding: "utf8" });
  if (r.status === 0) return r.stdout.trim();
  if (r.error && "code" in r.error && r.error.code === "ENOENT") return null;
  if (r.stderr?.includes("not a git repository")) return null;
  throw r.error ?? new Error(r.stderr);
}

/** 一次性拿到被 .gitignore 忽略的文件（相对仓库根）。 */
function ignoredFiles(root: string, files: string[]): Set<string> {
  const rel = files.map((f) => relative(root, f).replaceAll("\\", "/"));
  const out = spawnSync("git", ["check-ignore", "-z", "--stdin"], {
    cwd: root,
    input: rel.join("\0") + "\0",
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (out.status !== 0 && out.status !== 1) throw out.error ?? new Error(out.stderr);
  return new Set(
    out.stdout
      .split("\0")
      .filter(Boolean)
      .map((line) => line.replaceAll("\\", "/")),
  );
}

/**
 * 用构建现场的同一引擎（@tailwindcss/oxide，经 @tailwindcss/postcss 解析）
 * 直接计算 globals.css 里 @source 的实际扫描集合。
 *
 * 为什么不用「glob 字符串匹配」做守卫：宽泛通配在语法上匹配一切，
 * 但引擎遍历时会剪掉被 .gitignore 忽略的目录 —— 纯字符串匹配会把
 * 「一条都没扫到」误判为全覆盖（2026-10-20 实测，负向对照为 0 uncovered）。
 */
type Source = { base: string; pattern: string; negated: boolean };
type TailwindNode = {
  compile(css: string, options: { base: string; onDependency: (path: string) => void }): Promise<{ sources: Source[] }>;
  __unstable__loadDesignSystem(css: string, options: { base: string }): Promise<{
    candidatesToCss(classes: string[]): (string | null)[];
  }>;
};
type OxideScanner = {
  Scanner: new (o: {
    sources: Source[];
  }) => {
    files: string[];
    scanFiles(input: { content: string; extension: string }[]): string[];
  };
};

/** 只检查引擎漏扫的特定 .ts；从语法树取字面量，避免把注释里的 grid 或数组的 filter 当样式。 */
function nonUiSource(file: string) {
  const tree = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const literals: string[] = [];
  let hasMarkup = false;
  function visit(node: ts.Node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) ||
        (ts.isIdentifier(node) && node.text === "className")) hasMarkup = true;
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      if (/\bclassName\b|\bclass\s*=/.test(node.text)) hasMarkup = true;
      literals.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return { hasMarkup, content: literals.join("\n") };
}

describe("Tailwind @source 覆盖守卫（引擎级）", () => {
  it("被 gitignore 的源码必须进入扫描集，漏扫的路由和任务数据须自证无 JSX 和工具类", async ({ skip }) => {
    if (!existsSync(SRC)) return skip("未生成 Web 镜像");
    const root = repoRoot();
    if (!root) return skip("无 Git 仓库，无法核实忽略清单");

    const css = readFileSync(GLOBALS, "utf8");
    const files = walkSources(SRC);
    const ignored = ignoredFiles(root, files);
    const fromPlugin = createRequire(createRequire(import.meta.url).resolve("@tailwindcss/postcss"));
    const { Scanner } = fromPlugin("@tailwindcss/oxide") as OxideScanner;
    const tailwind = fromPlugin("@tailwindcss/node") as TailwindNode;
    const { sources } = await tailwind.compile(css, { base: STYLES, onDependency: () => {} });
    expect(sources.length).toBeGreaterThan(0);
    const scanner = new Scanner({ sources });
    const scanned = new Set(scanner.files.map((f) => f.replaceAll("\\", "/")));
    // 用本项目主题实际编译候选，覆盖 bg-primary、变体、任意值和插件类，不维护前缀猜测表。
    const theme = await tailwind.__unstable__loadDesignSystem(css, { base: STYLES });

    const missing: string[] = [];
    for (const file of files) {
      const repoRel = relative(root, file).replaceAll("\\", "/");
      if (!ignored.has(repoRel)) continue; // 未被忽略：自动检测会扫
      if (scanned.has(file.replaceAll("\\", "/"))) continue;
      const rel = relative(WEB, file).replaceAll("\\", "/");
      if (!/^src\/(?:app\/(?:[^/]+\/)*route|lib\/task-intel\/[^/]+)\.ts$/.test(rel)) {
        missing.push(rel);
        continue;
      }

      const { hasMarkup, content } = nonUiSource(file);
      const candidates = new Scanner({ sources: [] }).scanFiles([{ content, extension: "ts" }]);
      const compiled = theme.candidatesToCss(candidates);
      const utilities = candidates.filter((_, i) => compiled[i] !== null);
      expect.soft(hasMarkup, `${rel} 出现 JSX 或 className，请补 @source`).toBe(false);
      expect.soft(utilities, `${rel} 出现 Tailwind 工具类，请补 @source`).toEqual([]);
    }

    expect(
      missing,
      missing.length === 0
        ? ""
        : `以下被 .gitignore 忽略的文件没有被任何 @source 实际扫到，其独有工具类不会生成：\n` +
            missing.slice(0, 20).map((f) => "  - " + f).join("\n") +
            `\n请在 apps/web-overlay/src/styles/globals.css 的 @source 列表中补上其所属目录` +
            `（必须指到被忽略目录内部，父级通配会被剪枝）。`,
    ).toEqual([]);
  });
});
