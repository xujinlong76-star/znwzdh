#!/usr/bin/env node
/**
 * 增量部署计划生成器（2026-12-18，CI/CD 优化 B 路径第一步）。
 *
 * 只出计划、不部署：给定 base/head 两 SHA，用 `git diff --name-status`
 * 解析变更，分类后输出 JSON manifest，供人工/后续门禁核对增量同步面。
 * 不连接服务器、不引用任何 secrets、不执行同步。生产部署仍走宝塔增量
 * 同步 + 双域名 200 门禁 + 回滚（见 docs/CI-CD-PIPELINE.md）。
 *
 * 分类规则（classifyPath，顺序即优先级）：
 *   test       路径含 test/tests/__tests__/e2e 目录段，或 *.test.* / *.spec.*
 *   ci         .github/ 下全部（工作流与 CI 配置，不进生产同步面）
 *   docs       docs/ 下全部，或任意 *.md / *.mdx
 *   production 运行时文件：apps/、packages/、scripts/（非测试），以及根
 *              package.json / pnpm-lock.yaml / pnpm-workspace.yaml / .npmrc
 *   other      其余（.gitignore 等仓库杂项）
 *
 * requires 推导：
 *   web       production 命中 apps/web、apps/web-overlay、packages/ 或根依赖文件
 *   api       production 命中 apps/api、packages/ 或根依赖文件
 *   migration 任意路径命中 drizzle / migration(s) / schema（部署前须评估
 *             备份与停写窗口，不随普通增量同步直接上）
 *
 * 安全守卫：路径含 `..` 段、绝对路径（/ 或盘符）、空路径一律拒绝并抛错，
 * 不产出计划；删除文件单列 deletions 且每条 manualConfirm: true，增量
 * 同步前必须人工确认（防误删，呼应「只上传修改代码、禁整树覆盖」定则）。
 *
 * CLI：
 *   node scripts/deploy-plan.mjs --base <sha> --head <sha> [--repo <dir>] [--out <file>]
 * 不带 --out 时 manifest 打印到 stdout；带 --out 时写入该文件并打印摘要行。
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT_PRODUCTION = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
]);

/** 路径穿越守卫：只接受仓库相对 POSIX 路径，违规抛错。 */
export function assertSafePath(p) {
  if (typeof p !== "string" || p.length === 0) {
    throw new Error(`deploy-plan: 空路径拒绝`);
  }
  if (p.includes("\0") || p.includes("\\")) {
    throw new Error(`deploy-plan: 路径含非法字符拒绝: ${JSON.stringify(p)}`);
  }
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) {
    throw new Error(`deploy-plan: 绝对路径拒绝: ${p}`);
  }
  if (p.split("/").includes("..")) {
    throw new Error(`deploy-plan: 路径穿越拒绝: ${p}`);
  }
  return p;
}

/** 变更文件分类，规则见文件头注释。 */
export function classifyPath(p) {
  assertSafePath(p);
  if (
    /(^|\/)(test|tests|__tests__|e2e)\//.test(p) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)
  ) {
    return "test";
  }
  if (p.startsWith(".github/")) return "ci";
  if (p.startsWith("docs/") || /\.mdx?$/.test(p)) return "docs";
  if (
    p.startsWith("apps/") ||
    p.startsWith("packages/") ||
    p.startsWith("scripts/") ||
    ROOT_PRODUCTION.has(p)
  ) {
    return "production";
  }
  return "other";
}

/**
 * 解析 `git diff --name-status` 输出。
 * 普通行：`M\tpath`；重命名/复制行：`R100\told\tnew`（取新路径，保留 oldPath）。
 */
export function parseNameStatus(text) {
  const entries = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const status = parts[0].trim().charAt(0);
    if (status === "R" || status === "C") {
      if (parts.length < 3) throw new Error(`deploy-plan: 无法解析行: ${line}`);
      entries.push({
        status,
        path: assertSafePath(parts[2]),
        oldPath: assertSafePath(parts[1]),
      });
    } else {
      if (parts.length < 2) throw new Error(`deploy-plan: 无法解析行: ${line}`);
      entries.push({ status, path: assertSafePath(parts[1]) });
    }
  }
  return entries;
}

/**
 * 解析 `git diff --name-status -z` 输出：字段 NUL 分隔、路径原样不转义。
 * git 默认 core.quotepath=true 时非 ASCII 路径输出为带引号的八进制转义串
 * （如 "apps/.../\351\246\226...test.ts"），含反斜杠会被 assertSafePath
 * 拒绝，2026-12-23 Deploy run 51287514195 plan 作业因此失败；-z 模式
 * 路径字节原样输出，中文文件名可正常解析。普通行：`M\0path\0`；
 * 重命名/复制行：`R100\0old\0new\0`。
 */
export function parseNameStatusZ(text) {
  const fields = String(text).split("\0");
  const entries = [];
  let i = 0;
  while (i < fields.length) {
    const token = fields[i];
    i += 1;
    if (!token) continue;
    const status = token.trim().charAt(0);
    if (status === "R" || status === "C") {
      const oldPath = fields[i];
      const newPath = fields[i + 1];
      i += 2;
      if (oldPath === undefined || newPath === undefined) {
        throw new Error(`deploy-plan: 无法解析 -z 重命名行: ${token}`);
      }
      entries.push({
        status,
        path: assertSafePath(newPath),
        oldPath: assertSafePath(oldPath),
      });
    } else {
      const p = fields[i];
      i += 1;
      if (p === undefined) {
        throw new Error(`deploy-plan: 无法解析 -z 行: ${token}`);
      }
      entries.push({ status, path: assertSafePath(p) });
    }
  }
  return entries;
}

const MIGRATION_RE = /(^|\/)(drizzle|migrations?)\/|(^|\/)schema[^/]*\.(ts|sql)$/i;

/** 由变更条目组装 manifest（纯函数，不读 git、不写文件）。 */
export function buildManifest({ base, head, entries }) {
  const files = entries.map((e) => {
    const file = {
      status: e.status,
      path: assertSafePath(e.path),
      class: classifyPath(e.path),
    };
    if (e.oldPath) file.oldPath = assertSafePath(e.oldPath);
    return file;
  });

  const deletions = files
    .filter((f) => f.status === "D")
    .map((f) => ({ ...f, manualConfirm: true }));

  const summary = {
    total: files.length,
    production: 0,
    docs: 0,
    test: 0,
    ci: 0,
    other: 0,
    deletions: deletions.length,
  };
  for (const f of files) summary[f.class] += 1;

  const prod = files.filter((f) => f.class === "production");
  const rootDeps = prod.some((f) => ROOT_PRODUCTION.has(f.path));
  const shared = prod.some((f) => f.path.startsWith("packages/"));
  const requires = {
    web:
      rootDeps ||
      shared ||
      prod.some(
        (f) =>
          f.path.startsWith("apps/web/") ||
          f.path.startsWith("apps/web-overlay/"),
      ),
    api:
      rootDeps || shared || prod.some((f) => f.path.startsWith("apps/api/")),
    migration: files.some((f) => MIGRATION_RE.test(f.path)),
  };

  return { base, head, files, deletions, summary, requires };
}

/** ref 只允许 SHA / 分支名形态，拒绝以 - 开头（防 git 参数注入）。 */
function assertSafeRef(ref, flag) {
  if (!ref || ref.startsWith("-") || !/^[A-Za-z0-9._~^/-]+$/.test(ref)) {
    throw new Error(`deploy-plan: ${flag} 非法 ref: ${JSON.stringify(ref)}`);
  }
  return ref;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--base" || a === "--head" || a === "--repo" || a === "--out") {
      args[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`deploy-plan: 未知参数 ${a}`);
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const base = assertSafeRef(args.base, "--base");
  const head = assertSafeRef(args.head, "--head");
  const repo = args.repo ? path.resolve(args.repo) : process.cwd();
  // -z：路径原样 NUL 分隔，避免 core.quotepath 把中文文件名转义成
  // 八进制串被路径守卫拒绝（Deploy run 51287514195 实错）；同时显式
  // -c core.quotepath=false 双保险，任一层失效另一层仍给出原样路径。
  const diff = execFileSync(
    "git",
    [
      "-C",
      repo,
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      "-z",
      base,
      head,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const manifest = buildManifest({
    base,
    head,
    entries: parseNameStatusZ(diff),
  });
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (args.out) {
    writeFileSync(path.resolve(args.out), json);
    console.log(
      `deploy-plan: ${manifest.summary.total} files ` +
        `(production ${manifest.summary.production}, deletions ${manifest.summary.deletions}) ` +
        `requires web=${manifest.requires.web} api=${manifest.requires.api} ` +
        `migration=${manifest.requires.migration} -> ${args.out}`,
    );
  } else {
    process.stdout.write(json);
  }
  return manifest;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
