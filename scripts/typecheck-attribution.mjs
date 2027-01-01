#!/usr/bin/env node
/**
 * 类型错误归因：把 `tsc` 的「文件:行」映射回**是谁的提交**引入的。
 *
 * 为什么需要：CI 只给一行「tsc 失败」，58 个错误横跨 8 个文件时，没人知道该找谁。
 * 多会话并行时尤其致命——本轮就出现过「A 的提交让 B 的 CI 红」，双方都在猜。
 *
 * 做法：解析 tsc 输出 → 对每个错误行 `git blame` → 按提交聚合。
 * 注意 blame 的语义是「这一行最后被谁改过」，不等于「谁引入了错误」：
 * 类型错误的根因常在上游（改了接口没改调用方），所以输出里同时给
 * 「错误行所在提交」与「该文件最近一次提交」，供人工判断。
 *
 * 用法：
 *   node scripts/typecheck-attribution.mjs
 *   node scripts/typecheck-attribution.mjs --cmd="pnpm -w exec tsc --noEmit"
 *   node scripts/typecheck-attribution.mjs --json
 *
 * 参数 fail-closed：只接受 --json 与 --cmd=<命令>（各至多一次）；未知参数、
 * 空格形式 --cmd xxx、重复参数都退出 2，不回落默认命令。命令执行失败且
 * 输出无可解析 TS 错误时退出 1，不报「无错误」——tsc 崩溃/子命令拼错此前
 * 会被吞成假绿。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/** 解析 tsc 输出：`path(l,c): error TSxxxx: msg` */
export function parseTscOutput(text) {
  const errors = [];
  const re = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.+)$/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    errors.push({ file: m[1].replace(/\\/g, "/"), line: Number(m[2]), col: Number(m[3]), code: m[4], message: m[5] });
  }
  return errors;
}

/** 从 `git blame --line-porcelain` 输出解析 行号 → { sha, author, summary } */
export function parseBlame(text) {
  const map = new Map();
  let sha = null;
  let author = "";
  let summary = "";
  let currentLine = 0;
  for (const raw of text.split("\n")) {
    // 接受 7~40 位：真实 git 输出 40 位，但测试/短 sha 场景也要能解析
    const header = raw.match(/^([0-9a-f]{7,40}) \d+ (\d+)/);
    if (header) {
      sha = header[1];
      currentLine = Number(header[2]);
      continue;
    }
    if (raw.startsWith("author ")) author = raw.slice(7);
    else if (raw.startsWith("summary ")) summary = raw.slice(8);
    else if (raw.startsWith("\t")) {
      if (sha) map.set(currentLine, { sha, author, summary });
    }
  }
  return map;
}


/**
 * 把 tsc 的相对路径映射到**真实源文件**。
 *
 * tsc 在 apps/web 下运行，输出 `src/components/x.tsx`；但 apps/web 是 vendor 出来的
 * 镜像（gitignore），对它 blame 只会得到 vendor 提交。真正的作者信息在
 * apps/web-overlay/ 里，所以优先映射到 overlay。
 */
export function resolveTrackedPath(file, exists = existsSync) {
  const candidates = [];
  if (file.startsWith("apps/")) candidates.push(file);
  candidates.push(`apps/web-overlay/${file}`, `apps/web/${file}`, file);
  return candidates.find((c) => exists(c)) ?? file;
}

// 对单个文件跑 git blame：未入库文件直接返回空映射，不产“no such path”噪声。
function blameFile(file) {
  // 未入库文件直接跳过：对它们 blame 只会得到 "no such path in HEAD" 的噪声
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", file], { stdio: "ignore" });
  } catch {
    return new Map();
  }
  try {
    const out = execFileSync("git", ["blame", "--line-porcelain", "--", file], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return parseBlame(out);
  } catch {
    return new Map();
  }
}

// 提交号截前 7 位；未跟踪文件记“(未跟踪)”。
function shortSha(sha) {
  return sha ? sha.slice(0, 7) : "(未跟踪)";
}

// 跑 tsc 命令并取回全部输出：有错误时退出码非 0，但 stdout/stderr 仍含完整报错。
function runTsc(cmd) {
  // R15：--cmd= 是操作者自己的 CLI 参数（受信来源：调用者本人），
  // 但语义是「执行一段 shell 命令串」，仍保留 shell:true；执行前验首词
  // 白名单——只允许 tsc 入口（pnpm/node/npx/tsc），陌生命令直接拒掉。
  assertAllowedTscCommand(cmd);
  try {
    // 命令可能带空格参数，用 shell 执行
    const output = execFileSync(cmd, { shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { output, status: 0 };
  } catch (error) {
    // tsc 有错误时退出码非 0，但 stdout/stderr 仍含完整输出；status 一并带回，
    // 供调用方区分「有类型错误」与「命令本身失败」（后者无错误行时不得报无错误）
    return { output: `${error?.stdout ?? ""}${error?.stderr ?? ""}`, status: error?.status ?? 1 };
  }
}

/** tsc 命令首词白名单（R15）：缺省值是 pnpm；--cmd= 只能换成同类入口。 */
const TSC_COMMAND_ALLOWLIST = new Set(["pnpm", "node", "npx", "tsc"]);

function assertAllowedTscCommand(cmd) {
  const first = String(cmd ?? "").trim().split(/\s+/)[0] ?? "";
  if (!TSC_COMMAND_ALLOWLIST.has(first)) {
    throw new Error(
      `typecheck-attribution：--cmd= 不在白名单内，拒绝执行：${JSON.stringify(first)}（只允许 pnpm/node/npx/tsc 开头的 tsc 调用）`,
    );
  }
}

/** 严格解析参数：只认 --json 与 --cmd=<命令>，各至多一次，其余一律抛错。 */
export function parseAttributionArgs(argv) {
  let json = false;
  let cmd = null;
  for (const arg of argv) {
    if (arg === "--json") {
      if (json) throw new Error("typecheck-attribution：参数重复：--json");
      json = true;
    } else if (arg.startsWith("--cmd=")) {
      if (cmd !== null) throw new Error("typecheck-attribution：参数重复：--cmd=");
      cmd = arg.slice("--cmd=".length);
      if (!cmd.trim()) throw new Error("typecheck-attribution：--cmd= 不能为空");
    } else {
      throw new Error(
        `typecheck-attribution：未知参数：${arg}（只接受 --json / --cmd=<命令>，空格形式 --cmd xxx 不支持）`,
      );
    }
  }
  return { json, cmd: cmd ?? "pnpm --filter navsphere exec tsc --noEmit" };
}

/** 命令失败且无可解析 TS 错误 = 执行本身坏了（崩溃/拼错），不得判「无错误」。 */
export function isTscRunFailure(status, errorCount) {
  return status !== 0 && errorCount === 0;
}

// 类型错误归因入口：跑 tsc，把每个错误按行 blame 到提交作者，分组打印。
function main() {
  let parsed;
  try {
    parsed = parseAttributionArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const { json, cmd } = parsed;

  const { output, status } = runTsc(cmd);
  const errors = parseTscOutput(output).filter((e) => !e.file.includes(".next-"));

  if (isTscRunFailure(status, errors.length)) {
    console.error(
      `❌ 类型检查命令执行失败（退出码 ${status}）且输出无可解析 TS 错误，拒绝报「无错误」。命令：${cmd}`,
    );
    if (output.trim()) console.error(output.trim().slice(0, 2000));
    process.exit(1);
  }

  if (errors.length === 0) {
    console.log("✅ 类型检查：无错误，无需归因");
    return;
  }

  const blameCache = new Map();
  const groups = new Map();
  for (const err of errors) {
    // 归因到真实源（overlay），而不是 gitignore 的镜像
    err.file = resolveTrackedPath(err.file);
    if (!blameCache.has(err.file)) blameCache.set(err.file, blameFile(err.file));
    const info = blameCache.get(err.file)?.get(err.line) ?? null;
    const key = info?.sha ?? "(未跟踪)";
    if (!groups.has(key)) {
      groups.set(key, { sha: key, author: info?.author ?? "-", summary: info?.summary ?? "-", files: new Map(), count: 0 });
    }
    const g = groups.get(key);
    g.count++;
    g.files.set(err.file, (g.files.get(err.file) ?? 0) + 1);
  }

  const rows = [...groups.values()].sort((a, b) => b.count - a.count);

  if (json) {
    console.log(JSON.stringify({ total: errors.length, groups: rows.map((r) => ({ ...r, files: [...r.files.entries()] })) }, null, 2));
    return;
  }

  console.log(`类型错误 ${errors.length} 个，按「错误行所在提交」归因：\n`);
  for (const r of rows) {
    console.log(`${shortSha(r.sha)}  ${String(r.count).padStart(3)} 个  ${r.author}`);
    console.log(`         ${r.summary}`);
    for (const [file, n] of [...r.files.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`         · ${file}  (${n})`);
    }
    console.log();
  }
  console.log("提示：blame 指向「该行最后被谁改过」，根因可能在上游接口变更——");
  console.log("      若某组作者与你的改动无关，优先检查该组里是否改了被广泛引用的类型。");
}

const invokedDirectly =
  process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href;
if (invokedDirectly) main();
