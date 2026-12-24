#!/usr/bin/env node
/**
 * 把 CI 作业还原成本地可执行命令。
 *
 * 为什么需要：CI 红了以后，本地复现要手写「先 vendor、再按分片跑」——本轮每次
 * 都是凭记忆拼命令，拼错一次就多等五分钟。作业定义本来就在 ci.yml 里，
 * 应该由脚本读它，而不是靠人记。
 *
 * 用法：
 *   node scripts/repro-ci.mjs --list                      列出作业
 *   node scripts/repro-ci.mjs 测试                          按名字片段匹配并打印命令
 *   node scripts/repro-ci.mjs test-sqlite --run            真正执行
 *   node scripts/repro-ci.mjs test-sqlite --run --shard=2/3  指定分片
 *
 * 安全边界：默认只打印不执行；`--run` 是显式动作。矩阵变量用 `--shard` 注入，
 * 未提供时按矩阵第一项代入（并在输出里标注）。
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const WORKFLOW = ".github/workflows/ci.yml";

/**
 * 极简 YAML 扫描：只认「job → name → run 命令序列」这一层结构。
 * 不引入 yaml 依赖：仓库的门禁脚本要求零依赖，且这里只需要一个子集。
 */
export function parseWorkflow(text) {
  // 行尾归一：ci.yml 是混合行尾（部分行 CRLF），`(.+)$` 会被残留的 \r 卡住
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  const jobs = [];
  let current = null;
  let inSteps = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^jobs:\s*$/.test(line)) {
      inSteps = false;
      continue;
    }
    // 顶层 job：两个空格缩进 + 键名 + 冒号
    const jobMatch = line.match(/^ {2}([a-zA-Z0-9_-]+):\s*$/);
    if (jobMatch) {
      current = { id: jobMatch[1], name: jobMatch[1], runs: [], matrix: [] };
      jobs.push(current);
      inSteps = false;
      continue;
    }
    if (!current) continue;

    // job 名称（第一个 name: 在 steps 之前）
    const nameMatch = line.match(/^ {4}name:\s*(.+)$/);
    if (nameMatch && !inSteps) {
      current.name = nameMatch[1].replace(/^["']|["']$/g, "");
      continue;
    }

    // 矩阵值：shard: [1, 2, 3]
    const matrixMatch = line.match(/^ {8}([a-zA-Z0-9_-]+):\s*\[(.+)\]\s*$/);
    if (matrixMatch) {
      current.matrix.push({ key: matrixMatch[1], values: matrixMatch[2].split(",").map((v) => v.trim()) });
      continue;
    }

    if (/^ {4}steps:\s*$/.test(line)) {
      inSteps = true;
      continue;
    }
    if (!inSteps) continue;

    // 步骤内的 run（含 `run: |` 多行块）
    const runInline = line.match(/^\s*(?:-\s*)?run:\s*(.+)$/);
    if (runInline && runInline[1].trim() !== "|") {
      current.runs.push(runInline[1].trim());
      continue;
    }
    if (runInline && runInline[1].trim() === "|") {
      const indent = (line.match(/^(\s*)/) ?? ["", ""])[1].length + (/-\s*run:/.test(line) ? 2 : 0);
      const block = [];
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j];
        if (next.trim() === "") {
          block.push("");
          continue;
        }
        const nextIndent = (next.match(/^(\s*)/) ?? ["", ""])[1].length;
        if (nextIndent <= indent) break;
        block.push(next.slice(indent + 2));
        i = j;
      }
      current.runs.push(block.join("\n").trim());
    }
  }

  return jobs.filter((j) => j.runs.length > 0);
}

/** 用 --shard 的值替换矩阵占位符（`${{ matrix.shard }}`） */
export function applyMatrix(run, matrix, shard) {
  if (!matrix.length) return run;
  const value = shard ?? matrix[0].values[0];
  return run.replace(/\$\{\{\s*matrix\.[a-zA-Z0-9_-]+\s*\}\}/g, value);
}

/**
 * R15：workflow 解析结果的白名单校验（执行前最后一道关）。
 *
 * 信任边界本来就只有两层：命令只来自仓库自己的 `.github/workflows/ci.yml`
 *（不是任意文件），且只有操作者显式加 `--run` 才执行。但 ci.yml 一旦被改坏
 *（或解析器把块拼错），shell:true 会原样执行任何命令串——所以执行前再按
 *「每段命令的首词」验一次白名单：命中即放行，未命中直接拒掉、不执行。
 *
 * 这是尽力而为的 allowlist，不是沙箱：`node scripts/x.mjs` 里的脚本本身
 * 仍以操作者权限运行；白名单只防「workflow 文本被注入/拼错后多出一条
 * 陌生命令」。将来 ci.yml 新增合法命令（如 `cargo`、`go`），先把首词
 * 加进这里并写明出处，再改 workflow——顺序反了会被这道关拦住。
 */
const WORKFLOW_COMMAND_ALLOWLIST = new Set([
  // 构建/包管理（ci.yml 的全部单行 run 都以这两者开头）
  "pnpm", "node", "npm", "npx",
  "git", "docker",
  // 多行块里的 shell 常用词（实测提取自当前 ci.yml 的 92 条 run）
  "echo", "printf", "cat", "tail", "head", "ls", "grep", "sed", "awk",
  "curl", "rm", "mkdir", "cp", "mv", "chmod", "find", "xargs", "tee",
  "sort", "uniq", "wc", "seq", "date", "sleep", "trap", "wait", "kill",
  "pgrep", "ss", "env", "test", "[", "[[", "true", "false", "cd", "pwd",
  "set", "export", "unset", "nohup", "source", "exit", "return",
]);

/** shell 关键字 / 结构词 / 取反：不是外部命令，首词出现即放行 */
const WORKFLOW_SHELL_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
  "case", "esac", "in", "break", "continue", "{", "}", ")", "((", "]]", "[[",
  "!",
]);

export function assertAllowedWorkflowCommand(cmd) {
  // 同块内定义的 shell 函数（port_owner/purge_caches/is_shell）：调用它们
  // 与调用白名单命令等价——定义与调用都在同一份受信 workflow 文本里。
  const definedFunctions = new Set();
  for (const m of cmd.matchAll(/^([A-Za-z_][A-Za-z0-9_-]*)\(\)\s*\{/gm)) {
    definedFunctions.add(m[1]);
  }
  for (const rawSeg of splitShellSegments(cmd)) {
    const seg = rawSeg.trim();
    if (!seg || seg.startsWith("#")) continue;
    // 函数定义（port_owner() { …）不是命令
    if (/^[A-Za-z_][A-Za-z0-9_-]*\(\)/.test(seg)) continue;
    // 剥掉前导 VAR=… 赋值（值可能是 $(...) / 引号串 / 裸词），剩下的才是命令
    const rest = peelLeadingAssignments(seg);
    if (!rest) continue; // 纯赋值段（ready=0、rc=$?、MCP_PID=$!）
    const first = rest.split(/\s+/)[0];
    if (WORKFLOW_SHELL_KEYWORDS.has(first)) continue;
    if (definedFunctions.has(first)) continue;
    if (!first || !WORKFLOW_COMMAND_ALLOWLIST.has(first)) {
      throw new Error(
        `repro-ci：workflow 命令不在白名单内，拒绝执行：${JSON.stringify(first ?? seg)}\n` +
          `命令：${cmd.split("\n")[0]}\n` +
          `如确需新增命令，先把首词加进 scripts/repro-ci.mjs 的 WORKFLOW_COMMAND_ALLOWLIST 并写明出处。`,
      );
    }
  }
}

/**
 * 按顶层 shell 连接符（; && || | 换行 单独 &）切段。
 * 引号内、反斜杠转义后、`$(...)` 命令替换内的连接符不切分——
 * 否则 `grep -E "sitemap|robots"` 会被从引号里的 | 处切断而误判。
 */
function splitShellSegments(cmd) {
  const segs = [];
  let cur = "";
  let i = 0;
  let sq = false;
  let dq = false;
  let esc = false;
  let dollarParen = 0;
  const push = () => {
    segs.push(cur);
    cur = "";
  };
  while (i < cmd.length) {
    const c = cmd[i] ?? "";
    if (esc) {
      cur += c;
      esc = false;
      i++;
      continue;
    }
    if (c === "#" && !sq && !dq) {
      // 行内注释：# 前是行首/空白/连接符时，到行尾都是注释，直接丢掉。
      // 不满足该条件（如 $#、"${x#y}"）时 # 是普通字符，继续走正常分支。
      const prev = i === 0 ? "" : cmd[i - 1];
      if (prev === "" || /[\s;|&()]/.test(prev)) {
        while (i < cmd.length && cmd[i] !== "\n") i++;
        continue;
      }
    }
    // 行尾反斜杠是续行：直接丢掉（不进任何一段），否则 "\" 会独自成段被误判
    if (c === "\\" && !sq && !dq) {
      const next = cmd[i + 1];
      if (next === "\n") {
        i += 2;
        continue;
      }
      if (next === "\r" && cmd[i + 2] === "\n") {
        i += 3;
        continue;
      }
    }
    if (c === "\\" && !sq) {
      cur += c;
      esc = true;
      i++;
      continue;
    }
    if (c === "'" && !dq) {
      sq = !sq;
      cur += c;
      i++;
      continue;
    }
    if (c === '"' && !sq) {
      dq = !dq;
      cur += c;
      i++;
      continue;
    }
    if (!sq && !dq) {
      if (c === "$" && cmd[i + 1] === "(") {
        dollarParen++;
        cur += "$(";
        i += 2;
        continue;
      }
      if (c === "(" && dollarParen > 0) {
        dollarParen++;
        cur += c;
        i++;
        continue;
      }
      if (c === ")" && dollarParen > 0) {
        dollarParen--;
        cur += c;
        i++;
        continue;
      }
      if (dollarParen === 0) {
        if (c === ";" || c === "\n" || c === "\r") {
          push();
          i++;
          continue;
        }
        if (c === "&" && cmd[i + 1] === "&") {
          push();
          i += 2;
          continue;
        }
        if (c === "|" && cmd[i + 1] === "|") {
          push();
          i += 2;
          continue;
        }
        if (c === "|") {
          push();
          i++;
          continue;
        }
        // 单独 & 才是后台符：2>&1 / >&2 里的 & 前面是 > 或数字，不是分隔符
        if (c === "&") {
          const prev = i === 0 ? "" : cmd[i - 1];
          const next = cmd[i + 1] ?? "";
          if ((prev === "" || /[\s;|)]/.test(prev)) && (next === "" || /[\s;|]/.test(next))) {
            push();
            i++;
            continue;
          }
        }
      }
    }
    cur += c;
    i++;
  }
  push();
  return segs;
}

/** 剥掉段首连续的 VAR=值赋值，返回剩余命令文本（纯赋值段返回 ""）。 */
function peelLeadingAssignments(seg) {
  let s = seg.trim();
  for (;;) {
    const m = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(s);
    if (!m) return s;
    s = s.slice(m[0].length);
    if (s.startsWith("$(")) {
      // 平衡括号的命令替换：值里可能含空格与管道
      let depth = 0;
      let j = 0;
      for (; j < s.length; j++) {
        if (s[j] === "(") depth++;
        else if (s[j] === ")") {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
      }
      s = s.slice(j);
    } else if (s[0] === '"' || s[0] === "'") {
      const quote = s[0];
      let j = 1;
      while (j < s.length && s[j] !== quote) j++;
      s = s.slice(Math.min(j + 1, s.length));
    } else {
      const bare = /^[^\s]*/.exec(s);
      s = s.slice(bare ? bare[0].length : 0);
    }
    s = s.trimStart();
  }
}

// 打印用法并以退出码 2 结束；message 非空时先打印错误原因。
function usage(message) {
  if (message) console.error("❌ " + message);
  console.error("用法：node scripts/repro-ci.mjs [--list] [<作业名或片段>] [--run] [--shard=i/n]");
  process.exit(2);
}

// 本地复现 CI 作业：--list 列出 workflow 里可复现的作业，传作业名或片段定位，--run 真跑，--shard 取分片。
function main() {
  const argv = process.argv.slice(2);
  const listOnly = argv.includes("--list");
  const shouldRun = argv.includes("--run");
  const shardArg = argv.find((a) => a.startsWith("--shard="));
  // 允许 --shard=2 或 --shard=2/3：矩阵变量本身只是分子（`${{ matrix.shard }}/3`），
  // 直接传 2/3 会拼成 `--shard=2/3/3`，所以这里取分子。
  const shard = shardArg ? shardArg.slice("--shard=".length).split("/")[0] : null;
  const keyword = argv.find((a) => !a.startsWith("--"));

  const jobs = parseWorkflow(readFileSync(WORKFLOW, "utf8"));
  if (jobs.length === 0) usage(`未能从 ${WORKFLOW} 解析出任何作业（格式变了？）`);

  if (listOnly || !keyword) {
    console.log(`可复现的作业（${jobs.length}）：`);
    for (const j of jobs) {
      const matrix = j.matrix.length ? `  矩阵: ${j.matrix.map((m) => `${m.key}=[${m.values.join(",")}]`).join(", ")}` : "";
      console.log(`  ${j.id.padEnd(22)} ${j.name}${matrix}`);
    }
    if (!keyword) console.log("\n用法：node scripts/repro-ci.mjs <作业 id 或名称片段> [--run]");
    return;
  }

  const matched = jobs.filter((j) => j.id.includes(keyword) || j.name.includes(keyword));
  if (matched.length === 0) usage(`没有匹配「${keyword}」的作业，用 --list 查看`);
  if (matched.length > 1) {
    console.error(`❌ 匹配到 ${matched.length} 个作业，请更精确：`);
    for (const j of matched) console.error(`   ${j.id}  ${j.name}`);
    process.exit(2);
  }

  const job = matched[0];
  const commands = job.runs.map((r) => applyMatrix(r, job.matrix, shard));

  console.log(`# 作业：${job.name}（${job.id}）`);
  if (job.matrix.length && !shard) {
    console.log(`# 矩阵未指定，按第一项代入：${job.matrix[0].key}=${job.matrix[0].values[0]}（可用 --shard=2/3 覆盖）`);
  }
  for (const cmd of commands) {
    console.log("\n" + cmd);
  }

  if (!shouldRun) {
    console.log("\n# 以上为待执行命令。加 --run 才会真正执行。");
    return;
  }

  for (const cmd of commands) {
    console.log(`\n▶ ${cmd.split("\n")[0]}${cmd.includes("\n") ? " …" : ""}`);
    // 只接受受信来源：仓库自己的 ci.yml（见文件头安全边界）+ 操作者显式 --run；
    // 执行前先过白名单：ci.yml 被改坏/解析拼错时，未知命令直接拒掉、不进 shell。
    try {
      assertAllowedWorkflowCommand(cmd);
    } catch (err) {
      console.error(`\n❌ ${err.message}`);
      process.exit(2);
    }
    const res = spawnSync(cmd, { shell: true, stdio: "inherit" });
    if ((res.status ?? 1) !== 0) {
      console.error(`\n❌ 该步骤失败（exit ${res.status}），后续步骤不再执行。`);
      process.exit(res.status ?? 1);
    }
  }
  console.log("\n✅ 该作业的全部步骤已在本机跑完。");
}

const invokedDirectly =
  process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href;
if (invokedDirectly) main();
