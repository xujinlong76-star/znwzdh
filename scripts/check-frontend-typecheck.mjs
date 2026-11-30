#!/usr/bin/env node
/**
 * 前端类型门禁棘轮（2026-11-06，round 20）。
 *
 * 背景：`apps/web-overlay/next.config.js` 一直是 `typescript: { ignoreBuildErrors: true }`，
 * 因为该目录曾有 21600+ 既有类型错误（早期记录），后来逐步收敛。
 * 本会话 round 18 复核：`pnpm --filter navsphere exec tsc --noEmit` 已经 **0 error**（连续两次一致）。
 * 也就是说：**现在既有错误为零，可以上闸了**。
 *
 * 为什么是「棘轮」不是「直接关掉 ignoreBuildErrors」：
 *   关掉 ignoreBuildErrors 会让 `next build` 在类型错误时直接失败——这在 CI 里是好事，
 *   但本地/并行会话开发时一次误改就构不出产物，摩擦太大。
 *   先加独立门禁：错误数 > 0 即红，且能逐条打印。等它稳定运行一段时间，再考虑关 ignoreBuildErrors。
 *
 * 口径：
 *   - 跑 `tsc --noEmit`（apps/web 的 tsconfig），数 `error TS` 行；
 *   - 默认基线 0：任何新增错误即 exit 1；
 *   - `--max=N` 可临时放宽（用于「已知要修一批」的过渡期，但必须在台账登记原因）；
 *   - `--json` 输出机器可读；`--list` 打印全部错误行。
 *
 * 用法：
 *   node scripts/check-frontend-typecheck.mjs           # 默认：0 容忍
 *   node scripts/check-frontend-typecheck.mjs --max=3   # 过渡期放宽
 *   node scripts/check-frontend-typecheck.mjs --list    # 打印全部错误
 *   node scripts/check-frontend-typecheck.mjs --json
 *
 * 分片（W1-05，2026-11-30）：全量 tsc 在本机（1.5 核共享）冷跑曾 270 秒超时
 * 跑不完，门禁只在 CI 跑，本地回归靠自觉。`--shard=<名>` 只查一片：
 *   node scripts/check-frontend-typecheck.mjs --shard=lib
 *   node scripts/check-frontend-typecheck.mjs --list-shards
 * 分片表（2026-11-30 实测文件数，`--list-shards` 现场重数）：
 *   app 326 / components 360 / lib 413 / test 688 / rest 约 79
 *   （rest = src 下其余顶层目录 + src 根文件 + scripts/**；src 新增顶层
 *   目录时须同步补进 rest 的 include，否则该目录无人认领——全量仍是 CI 口径）
 * 实现：每次运行按需生成 `apps/web/tsconfig.shard-<名>.json`（extends
 * `./tsconfig.json`，只改 include 与每片独立的 tsBuildInfoFile；apps/web
 * 是生成镜像目录，`*.tsbuildinfo` 在 .gitignore 内，不进版本库），
 * tsc 仍会把被 import 的片外文件拉进程序，但错误按文件归属计入所属片，
 * 本片结论只含本片文件（无文件定位的行计入本片，宁严勿漏）。
 * 环境声明例外：`src/types/*.d.ts`（三份 ambient 模块声明：hello-pangea-dnd、
 * lunar-javascript、next-auth）必须进每个片的程序，否则其他片会误报
 * TS7016（2026-11-30 实测：lib 片初版漏了它，3 条 TS7016 全是假阳性）；
 * 归属仍按文件算，.d.ts 本身的错误只归 rest 片。
 * 注意：分片是本地快路，CI / pre-push 仍跑默认全量口径；五片全绿才等价全量绿。
 *
 * 退出码：0 达标；1 超阈值；2 执行失败（tsc 起不来等）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(ROOT, "apps", "web");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const argv = process.argv.slice(2);
const P = "[frontend-typecheck] ";

// 环境声明例外：src/types 下的三份 ambient .d.ts 必须进每个片的程序
// （否则其他片误报 TS7016）；归属仍按文件算，.d.ts 本身的错误只归 rest 片。
const SHARED_INCLUDE = ["src/types/**/*.d.ts"];

// 分片表：include（相对 apps/web）与错误归属前缀。rest 的 roots 为 null，
// 表示“不属于其余四片的文件”（见下文 ownsError）。
const SHARDS = [
  {
    name: "app",
    label: "src/app（路由与页面）",
    include: ["src/app/**/*.ts", "src/app/**/*.tsx"],
    roots: ["src/app/"],
  },
  {
    name: "components",
    label: "src/components（组件）",
    include: ["src/components/**/*.ts", "src/components/**/*.tsx"],
    roots: ["src/components/"],
  },
  {
    name: "lib",
    label: "src/lib（库代码）",
    include: ["src/lib/**/*.ts", "src/lib/**/*.tsx"],
    roots: ["src/lib/"],
  },
  {
    name: "test",
    label: "test（前端测试）",
    include: ["test/**/*.ts", "test/**/*.tsx"],
    roots: ["test/"],
  },
  {
    name: "rest",
    label: "其余（contexts/hooks/registry/services/types/src 根文件/scripts）",
    include: [
      "src/contexts/**/*.ts",
      "src/contexts/**/*.tsx",
      "src/hooks/**/*.ts",
      "src/hooks/**/*.tsx",
      "src/registry/**/*.ts",
      "src/registry/**/*.tsx",
      "src/services/**/*.ts",
      "src/services/**/*.tsx",
      "src/types/**/*.ts",
      "src/types/**/*.tsx",
      "src/navsphere/**/*.ts",
      "src/navsphere/**/*.tsx",
      "src/styles/**/*.ts",
      "src/styles/**/*.tsx",
      "src/*.ts",
      "src/*.tsx",
      "scripts/**/*.ts",
      "scripts/**/*.tsx",
    ],
    roots: null,
  },
];

function globToRegExp(glob) {
  // 只够本表用的最小 glob 转正则：**/ 跨目录、** 任意、* 单层、? 单字符。
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(out + "$");
}

function shardFileCount(shard) {
  // 按 include glob 现场计数：遍历 apps/web（跳过 node_modules/.next*/public），
  // 命中任一 glob 的 .ts/.tsx 文件计 1。rest 的 src/*.ts 只命中直接子文件。
  const patterns = shard.include.map(globToRegExp);
  let n = 0;
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "public" || entry.name.startsWith(".next")) continue;
      const full = join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, relPath);
      else if (/\.(ts|tsx)$/.test(entry.name) && patterns.some((re) => re.test(relPath))) n += 1;
    }
  };
  walk(WEB, "");
  return n;
}

const shardArg = argv.find((a) => a.startsWith("--shard="));
const shardName = shardArg ? shardArg.slice("--shard=".length) : "";
const shard = shardName ? SHARDS.find((s) => s.name === shardName) : null;
if (shardName && !shard) {
  console.error(P + `--shard 未知分片：${shardName}（可选：${SHARDS.map((s) => s.name).join(" / ")}）`);
  process.exit(2);
}

if (argv.includes("--list-shards")) {
  for (const s of SHARDS) {
    console.log(`${s.name}\t${shardFileCount(s)} 个文件\t${s.label}`);
  }
  console.log("全量：默认口径（不带 --shard），CI / pre-push 仍跑全量。");
  process.exit(0);
}

const maxArg = argv.find((a) => a.startsWith("--max="));
const maxErrors = maxArg ? Number(maxArg.slice(6)) : 0;
if (!Number.isFinite(maxErrors) || maxErrors < 0) {
  console.error(P + "--max 需要一个 >=0 的数字");
  process.exit(2);
}

if (!existsSync(TSC)) {
  console.error(P + "找不到 tsc：" + TSC);
  process.exit(2);
}
if (!existsSync(join(WEB, "tsconfig.json"))) {
  console.error(P + "找不到 apps/web/tsconfig.json");
  process.exit(2);
}

// 分片：按需生成片 tsconfig（extends 基础配置，只收窄 include；每片独立的
// tsBuildInfoFile 让重复跑走增量）。生成物在 apps/web 内（生成镜像目录，
// 不进版本库），vendor 重建会清掉，下次运行再生成即可。
let tsconfigPath = join(WEB, "tsconfig.json");
if (shard) {
  tsconfigPath = join(WEB, `tsconfig.shard-${shard.name}.json`);
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        extends: "./tsconfig.json",
        compilerOptions: { tsBuildInfoFile: `./tsconfig.shard-${shard.name}.tsbuildinfo` },
        include: [...SHARED_INCLUDE, ...shard.include],
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(P + `分片 ${shard.name}：${shard.label}`);
}

let raw = "";
let exitCode = 0;
try {
  raw = execFileSync(process.execPath, [TSC, "--noEmit", "-p", tsconfigPath], {
    cwd: WEB,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (err) {
  // tsc 有类型错误时退出码非 0，错误信息在 stdout/stderr 里
  raw = String(err.stdout ?? "") + String(err.stderr ?? "");
  exitCode = typeof err.status === "number" ? err.status : 1;
}

const allErrorLines = raw
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => /error TS\d+/.test(l));

// 分片归属：错误行形如 `src/app/page.tsx(12,3): error TS2322 …`（cwd=apps/web
// 故为相对路径）；无文件定位的行不丢弃，计入本片（宁严勿漏）。rest 片认领
// 不属于其余四片的文件；其余片只认领自家前缀。被 import 拉进程序的片外
// 文件错误归其所属片，不计入本片。
function ownsError(line) {
  if (!shard) return true;
  const m = line.match(/^([^(]+)\(\d+,\d+\): error TS\d+/);
  if (!m) return true;
  const file = m[1].replace(/\\/g, "/").replace(/^.*apps\/web\//, "");
  if (shard.roots) return shard.roots.some((r) => file.startsWith(r));
  const otherRoots = SHARDS.filter((s) => s.roots).flatMap((s) => s.roots);
  return !otherRoots.some((r) => file.startsWith(r));
}
const errorLines = allErrorLines.filter(ownsError);
if (shard && allErrorLines.length !== errorLines.length) {
  console.log(
    P + `分片 ${shard.name}：tsc 共报 ${allErrorLines.length} 行，其中 ${allErrorLines.length - errorLines.length} 行属其他片，已归属到所属片`,
  );
}

const count = errorLines.length;

if (argv.includes("--json")) {
  console.log(
    JSON.stringify(
      { ok: count <= maxErrors, count, maxErrors, ...(shard ? { shard: shard.name } : {}), errors: errorLines },
      null,
      2,
    ),
  );
}

if (argv.includes("--list") || count > maxErrors) {
  for (const line of errorLines) console.error(P + line);
}

if (count > maxErrors) {
  console.error(P + `❌ 前端类型错误 ${count} 个，超过阈值 ${maxErrors}${shard ? `（分片 ${shard.name}）` : ""}`);
  console.error(P + "修法：按上面逐条修复；临时放宽用 --max=N（但需在有记录处写明原因）");
  process.exit(1);
}

console.log(P + `✅ 前端 tsc 通过：错误 ${count} 个（阈值 ${maxErrors}${shard ? `，分片 ${shard.name}` : ""}）`);
if (exitCode !== 0 && count === 0) {
  console.error(P + "⚠️ tsc 退出码非 0 但没解析到 error TS 行，可能输出格式变了");
  process.exit(2);
}
process.exit(0);
