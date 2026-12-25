#!/usr/bin/env node
/**
 * PR 阶段禁带文档生成物：三份「状态快照型」生成物一旦进了 PR diff，
 * 并行 PR 合并时就会在同一行各写各的，git 无法机械合并（实测 21cbd6c3f：
 * docs/CODEBASE_FILE_INDEX.md、docs/docs-index.json、docs/metrics.json 三份全部 CONFLICT），
 * 每次都要人工解冲突再重生成——同一件事重复三十多次。
 *
 * 根治路线（方案 B2「主干后置生成」的 PR 侧）：PR 里不许带这三份生成物，
 * 合并到 main 后由唯一 job 统一 regen。本脚本就是 PR 侧那道闸。
 *
 * 文件清单来源（按优先级）：
 *   0. --staged（本地 pre-commit 用；读 git diff --cached --name-only --diff-filter=ACMRD，git 不可用则 exit 2）
 *   1. NAVHUB_PR_FILES（换行分隔的路径列表；自测与 CI 注入用）
 *   2. NAVHUB_PR_FILES_FILE（清单文件路径；自测用）
 *   3. GITHUB_EVENT_PATH（pull_request 事件；取 base/head 后 git diff --name-only 算清单）
 * 四者皆无（或事件不是 pull_request）→ 本地非 PR 上下文，跳过（exit 0）。
 *
 * 判据：清单里出现下列任一精确路径 → exit 1：
 *   - docs/CODEBASE_FILE_INDEX.md
 *   - docs/docs-index.json
 *   - docs/metrics.json
 * 必须精确匹配：docs/metrics.json.bak、archive/docs/metrics.json 这类前缀/子串不算。
 *
 * 退出码：0 通过/跳过；1 PR 带了生成物；2 输入源读不了/非法（清单文件不存在、事件 JSON 非法）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = "[pr-generated-artifacts] ";

/** 三份状态快照型文档生成物：任何一份出现在 PR diff 里都判红。 */
export const GENERATED_DOC_PATHS = [
  "docs/CODEBASE_FILE_INDEX.md",
  "docs/docs-index.json",
  "docs/metrics.json",
];

/** 路径归一：反斜杠转正斜杠、去 ./ 前缀、去首尾空白。 */
export function normPath(p) {
  return String(p ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/** 在文件清单里找精确命中的生成物路径（去重、保序）。 */
export function findOffending(files) {
  const wanted = new Set(GENERATED_DOC_PATHS);
  const seen = new Set();
  const out = [];
  for (const raw of files ?? []) {
    const p = normPath(raw);
    if (wanted.has(p) && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

function readFilesFromEvent(eventPath) {
  if (!existsSync(eventPath)) return { error: `事件文件不存在：${eventPath}` };
  let json;
  try {
    json = JSON.parse(readFileSync(eventPath, "utf8"));
  } catch (err) {
    return { error: `事件文件 JSON 非法：${eventPath}（${err.message}）` };
  }
  const pr = json?.pull_request;
  if (!pr) return { skip: true };
  const base = pr?.base?.sha;
  const head = pr?.head?.sha;
  if (!base || !head) return { skip: true };
  try {
    const out = execFileSync("git", ["diff", "--name-only", `${base}...${head}`], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { files: out.split(/\r?\n/) };
  } catch (err) {
    return { skip: true, note: `无法计算 PR diff（${err.message}），跳过` };
  }
}

function readStagedFiles() {
  try {
    const out = execFileSync(
      "git",
      ["diff", "--cached", "--name-only", "--diff-filter=ACMRD"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { files: out.split(/\r?\n/) };
  } catch (err) {
    return { error: `无法读取暂存清单（git diff --cached 失败）：${err.message}` };
  }
}

function main() {
  const staged = process.argv.slice(2).includes("--staged");
  let files;
  if (staged) {
    const r = readStagedFiles();
    if (r.error) {
      console.error(`${P}${r.error}`);
      process.exit(2);
    }
    files = r.files;
  } else if (process.env.NAVHUB_PR_FILES !== undefined) {
    files = String(process.env.NAVHUB_PR_FILES).split(/\r?\n/);
  } else if (process.env.NAVHUB_PR_FILES_FILE) {
    const f = resolve(ROOT, process.env.NAVHUB_PR_FILES_FILE);
    if (!existsSync(f)) {
      console.error(`${P}清单文件不存在：${f}`);
      process.exit(2);
    }
    files = readFileSync(f, "utf8").split(/\r?\n/);
  } else if (process.env.GITHUB_EVENT_PATH) {
    const r = readFilesFromEvent(process.env.GITHUB_EVENT_PATH);
    if (r.error) {
      console.error(`${P}${r.error}`);
      process.exit(2);
    }
    if (r.skip) {
      console.log(`${P}非 PR 上下文或无法取 PR diff${r.note ? "（" + r.note + "）" : ""}，跳过`);
      process.exit(0);
    }
    files = r.files;
  } else {
    console.log(`${P}非 PR 上下文（无 NAVHUB_PR_FILES / GITHUB_EVENT_PATH），跳过`);
    process.exit(0);
  }

  const offending = findOffending(files);
  if (offending.length > 0) {
    console.error(`${P}❌ PR 带了文档生成物（${offending.length} 份）：`);
    for (const p of offending) console.error(`    - ${p}`);
    console.error(`${P}这些是状态快照型生成物，进了 PR 会与并行 PR 必然冲突；请从 PR 移除该文件（合并到 main 后由 regen job 统一重出）。`);
    process.exit(1);
  }
  console.log(`${P}✅ PR 未包含文档生成物（检查 ${files.filter((l) => l.trim()).length} 个路径）`);
  process.exit(0);
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
