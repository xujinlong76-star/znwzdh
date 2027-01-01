#!/usr/bin/env node
/**
 * 钩子新鲜度门禁：本机 `.git/hooks/` 里的生成物必须仍是 `scripts/install-git-hooks.mjs`
 * 的产物。判定细节见 scripts/lib/hooks-fresh.mjs。
 *
 * 用法：node scripts/check-hooks-fresh.mjs [--hooks-dir .git/hooks] [--source scripts/install-git-hooks.mjs]
 * 退出码：0 = 与安装清单一致；1 = 模板改了没重装 / 钩子被手改 / 清单缺失。
 *
 * 它只在 pre-commit 里跑（没有钩子目录时无提交可言，直接放行）。
 */
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join, resolve } from "node:path";
import { checkFresh, PREPARE_DOCKERFILES, PREPARE_ENTRY, prepareClosureProblems } from "./lib/hooks-fresh.mjs";

const P = "[hooks-fresh] ";

// 默认钩子目录用 git rev-parse 定位：linked worktree 里 .git 是文件，
// join(cwd, '.git', 'hooks') 会判不存在而静默跳过新鲜度门禁。
let defaultHooksDir = join(process.cwd(), ".git", "hooks");
try {
  defaultHooksDir = resolve(execSync("git rev-parse --git-path hooks", { encoding: "utf-8" }).trim());
} catch {
  // 不在 git 仓库里：沿用旧路径，后面的 existsSync 会跳过。
}

const opts = {
  hooksDir: defaultHooksDir,
  source: join(process.cwd(), "scripts", "install-git-hooks.mjs"),
};
// fail-closed 参数解析：未知/缺值/空值/重复一律红。旧解析静默忽略未知参数，
// 拼错 --hooksdir 时会改查默认钩子目录并报绿，冒充查过指定目录；--hooks-dir
// 缺值时 resolve("") 落到 cwd，同样是查错对象还可能报绿。
const argv = process.argv.slice(2);
const seen = new Set();
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  const eq = arg.indexOf("=");
  const flag = eq === -1 ? arg : arg.slice(0, eq);
  if (flag !== "--hooks-dir" && flag !== "--source") {
    console.error(`${P}❌ 未知参数：${arg}（用法：[--hooks-dir <dir>] [--source <file>]）`);
    process.exit(1);
  }
  if (seen.has(flag)) {
    console.error(`${P}❌ 参数重复：${flag}`);
    process.exit(1);
  }
  seen.add(flag);
  let value = eq === -1 ? argv[i + 1] : arg.slice(eq + 1);
  if (eq === -1) i += 1;
  if (!value || value.startsWith("--")) {
    console.error(`${P}❌ ${flag} 缺少值（用法：${flag} <path> 或 ${flag}=<path>）`);
    process.exit(1);
  }
  if (flag === "--hooks-dir") opts.hooksDir = resolve(value);
  else opts.source = resolve(value);
}

if (!existsSync(opts.hooksDir)) {
  console.log(`${P}没有 ${opts.hooksDir}（不是仓库目录？）——跳过`);
  process.exit(0);
}

const root = process.cwd();
const problems = [];
const checked = [];

// ① 镜像 prepare 阶段：install-git-hooks.mjs 的相对 import 闭包必须被 Dockerfile COPY 覆盖
for (const name of PREPARE_DOCKERFILES) {
  const res = prepareClosureProblems({
    dockerfilePath: name,
    entry: PREPARE_ENTRY,
    // 读仓库内指定路径的文件内容（供钩子新鲜度检查的回调使用）
    readFile: (path) => readFileSync(resolve(root, path), "utf8"),
    // 判断仓库内指定路径是否存在
    exists: (path) => existsSync(resolve(root, path)),
  });
  if (!res.skipped) {
    checked.push(name);
    problems.push(...res.problems);
  }
}

// ② 本机钩子：生成物必须仍是当前模板的产物
const fresh = checkFresh({ hooksDir: opts.hooksDir, sourcePath: opts.source });
problems.push(...fresh.problems);

if (problems.length > 0) {
  console.error(`${P}❌ 钩子链有 ${problems.length} 处问题（安装清单 ${fresh.manifestPath}）：`);
  for (const p of problems) console.error(`   - ${p}`);
  console.error(`${P}常见原因：改了 install-git-hooks.mjs 却没重装（钩子里的新检查一次都不会跑）；`);
  console.error(`${P}或给它加了相对 import 却没同步 Dockerfile 的 COPY（镜像 install 阶段直接起不来）。`);
  process.exit(1);
}

console.log(
  `${P}✅ 钩子与模板同源：pre-commit / pre-push / 选测器 / node 定位 4 个生成物均与安装清单一致；` +
    `镜像 prepare 闭包已覆盖（${checked.join(" / ")}）。`,
);
