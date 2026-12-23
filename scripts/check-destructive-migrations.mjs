#!/usr/bin/env node
/**
 * 破坏性迁移守卫（2026-12-18 安全改造，替代 deploy.yml 旧内联 shell）。
 *
 * 旧逻辑只查 HEAD~1..HEAD 新增迁移文件中的 DROP TABLE|COLUMN，漏检：
 * 多提交 push 中非末提交的迁移、修改/删除既有迁移、DROP INDEX、
 * TRUNCATE、ALTER TABLE ... DROP。本守卫查 base..head 全 diff：
 *
 *   1. 迁移路径（migrations/ 或 drizzle/ 目录下文件）的新增行扫
 *      DROP TABLE|COLUMN|INDEX|VIEW|TRIGGER|DATABASE|SCHEMA、
 *      TRUNCATE、ALTER TABLE ... DROP（同行）。
 *   2. 既有迁移被修改（M）/删除（D）/重命名（R）一律报 finding：
 *      已发布迁移不可变，改它等于改历史，须显式放行。
 *   3. 纯注释行（//、*、-- 开头）不扫，避免注释提及 DROP 误报。
 *
 * CLI：
 *   node scripts/check-destructive-migrations.mjs --base <sha> --head <sha>
 *     [--repo <dir>] [--allow]
 * 有 finding 且未 --allow 时 exit 1 并逐条打印；--allow 仅供
 * workflow_dispatch 显式勾选 allow_destructive_migration 时传入，
 * 打印警告但 exit 0。无 finding exit 0。
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MIGRATION_PATH_RE = /(^|\/)(migrations?|drizzle)\//i;

const DESTRUCTIVE_RES = [
  { kind: "drop-object", re: /\bDROP\s+(TABLE|COLUMN|INDEX|VIEW|TRIGGER|DATABASE|SCHEMA)\b/i },
  { kind: "truncate", re: /\bTRUNCATE\b/i },
  { kind: "alter-drop", re: /\bALTER\s+TABLE\b[^;]*\bDROP\b/i },
];

function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith("//") || t.startsWith("*") || t.startsWith("--") || t.startsWith("/*");
}

/**
 * 由变更条目找破坏性 finding（纯函数）。
 * entries: [{ status: 'A'|'M'|'D'|'R'|..., path, addedLines: string[] }]
 * 返回 [{ path, kind, line? }]。
 */
export function findDestructive(entries) {
  const findings = [];
  for (const e of entries) {
    if (!MIGRATION_PATH_RE.test(e.path)) continue;
    if (e.status === "M" || e.status === "D" || e.status === "R") {
      findings.push({ path: e.path, kind: `existing-migration-${e.status.toLowerCase()}` });
    }
    for (const line of e.addedLines ?? []) {
      if (isCommentLine(line)) continue;
      for (const { kind, re } of DESTRUCTIVE_RES) {
        if (re.test(line)) {
          findings.push({ path: e.path, kind, line: line.trim() });
          break;
        }
      }
    }
  }
  return findings;
}

/**
 * 解析 `git diff base head` 统一 diff 为条目数组：
 * 状态由 new/deleted/rename file mode 行判定（缺省 M），
 * 新增行取 '+' 开头且非 '+++' 的行（去掉首字符）。
 */
export function parseUnifiedDiff(text) {
  const entries = [];
  let cur = null;
  for (const raw of String(text).split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = raw.match(/^diff --git a\/(.+?) b\/(.+)$/);
      cur = { status: "M", path: m ? m[2] : "", addedLines: [] };
      entries.push(cur);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith("new file mode")) cur.status = "A";
    else if (raw.startsWith("deleted file mode")) cur.status = "D";
    else if (raw.startsWith("rename from ")) cur.status = "R";
    else if (raw.startsWith("rename to ")) cur.path = raw.slice("rename to ".length);
    else if (raw.startsWith("+") && !raw.startsWith("+++")) {
      cur.addedLines.push(raw.slice(1));
    }
  }
  return entries.filter((e) => e.path);
}

/** ref 只允许 SHA / 分支名形态，拒绝以 - 开头（防 git 参数注入）。 */
function assertSafeRef(ref, flag) {
  if (!ref || ref.startsWith("-") || !/^[A-Za-z0-9._~^/-]+$/.test(ref)) {
    throw new Error(`check-destructive-migrations: ${flag} 非法 ref: ${JSON.stringify(ref)}`);
  }
  return ref;
}

/**
 * 按部署 target 决定拦截范围：target=web 只部署 web 产物，不跑迁移、
 * 不换 api，迁移 diff 只警告登记不拦截（2026-12-23 Deploy #263：
 * base..head 跨度 9323 文件，web 部署被 api/migration 历史 diff 拦死）；
 * target=api/both/auto（或未指定）含迁移面，仍硬拦。
 */
export function guardDecision(findings, target) {
  if (!findings || findings.length === 0) return { block: false, warn: false };
  if (target === "web") return { block: false, warn: true };
  return { block: true, warn: false };
}

function parseArgs(argv) {
  const args = { allow: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--allow") args.allow = true;
    else if (a === "--base" || a === "--head" || a === "--repo" || a === "--target") {
      args[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`check-destructive-migrations: 未知参数 ${a}`);
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const base = assertSafeRef(args.base, "--base");
  const head = assertSafeRef(args.head, "--head");
  const repo = args.repo ? path.resolve(args.repo) : process.cwd();
  const diff = execFileSync("git", ["-C", repo, "diff", base, head], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const findings = findDestructive(parseUnifiedDiff(diff));
  if (findings.length === 0) {
    console.log(`check-destructive-migrations: OK（${base}..${head} 无破坏性迁移）`);
    return findings;
  }
  const decision = guardDecision(findings, args.target);
  const warnOnly = args.allow || decision.warn;
  for (const f of findings) {
    console.log(
      `::${warnOnly ? "warning" : "error"}::破坏性迁移 ${f.kind} ${f.path}` +
        (f.line ? ` :: ${f.line}` : ""),
    );
  }
  if (decision.warn && !args.allow) {
    console.log(
      "check-destructive-migrations: target=web 不跑迁移，以上仅警告登记；" +
        "api/both 部署前仍须备份评估并显式 allow_destructive_migration。",
    );
    return findings;
  }
  if (!args.allow) {
    console.error(
      "check-destructive-migrations: 阻断。先备份并评估停写窗口；" +
        "确需放行只能在 workflow_dispatch 显式勾选 allow_destructive_migration。",
    );
    process.exit(1);
  }
  console.log("check-destructive-migrations: 已显式放行（--allow），继续。");
  return findings;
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
