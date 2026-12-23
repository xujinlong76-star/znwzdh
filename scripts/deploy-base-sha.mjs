#!/usr/bin/env node
/**
 * 部署基底 SHA 归一化与门禁比对（2026-12-24，Deploy #318 run
 * 51391771106 实错）。
 *
 * 实错：base_sha 入参给短 SHA 4bfe8e98，仓库变量 DEPLOY_BASE_SHA
 * 为全 SHA 4bfe8e9872e6540de4f3a4114d2e88a77db0003d，实为同一
 * 提交，deploy.yml 内联 shell 裸字符串比对误阻断真部署。
 *
 * 规则（只归一化形态，不放宽真门禁）：
 *   - 入参/变量只接受 7–40 位十六进制 SHA（大小写不限），分支名、
 *     过短、含其它字符一律拒绝；
 *   - 经 `git rev-parse --verify <sha>^{commit}` 解析为全 SHA，
 *     无法解析（仓库无此提交）或短 SHA 歧义一律拒绝，不猜测放行；
 *   - 解析结果必须是入参的前缀扩展（防剥离到别的提交）；
 *   - 门禁比对解析后的两个全 SHA，异提交仍阻断。
 *
 * CLI（deploy.yml plan 判定 base 后归一化输出；deploy 基底门禁比对）：
 *   node scripts/deploy-base-sha.mjs --normalize <sha> [--repo <dir>]
 *   node scripts/deploy-base-sha.mjs --check --plan-base <sha> --var-base <sha> [--repo <dir>]
 * --normalize 成功打印全 SHA；--check 一致打印一行通过信息，
 * 不一致/非法/无法解析打印 ::error:: 并 exit 1。
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SHA_RE = /^[0-9a-fA-F]{7,40}$/;

/** 默认解析器：git rev-parse --verify，失败抛错（歧义信息原样带出）。 */
export function gitResolveCommit(sha, repo = process.cwd()) {
  try {
    return execFileSync(
      "git",
      ["-C", repo, "rev-parse", "--verify", `${sha}^{commit}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  } catch (err) {
    const detail = String(err.stderr || err.message || "").trim();
    throw new Error(detail || `git rev-parse 失败: ${sha}`);
  }
}

/**
 * 把短/全 SHA 归一化为全 SHA（小写）。resolve 可注入以便测试；
 * 默认走当前仓库 git 解析。非法形态、无法解析、歧义、解析结果
 * 非入参前缀扩展，一律抛错。
 */
export function normalizeBaseSha(value, resolve = (s) => gitResolveCommit(s)) {
  const sha = typeof value === "string" ? value.trim() : "";
  if (!SHA_RE.test(sha)) {
    throw new Error(
      `deploy-base-sha: 非法 SHA（须 7–40 位十六进制）: ${JSON.stringify(value)}`,
    );
  }
  let full;
  try {
    full = String(resolve(sha)).trim().toLowerCase();
  } catch (err) {
    const msg = String(err?.message || err);
    if (/ambiguous/i.test(msg)) {
      throw new Error(`deploy-base-sha: 短 SHA 歧义，阻断: ${sha}（${msg}）`);
    }
    throw new Error(`deploy-base-sha: 无法解析 SHA，阻断: ${sha}（${msg}）`);
  }
  if (!/^[0-9a-f]{40}$/.test(full) || !full.startsWith(sha.toLowerCase())) {
    throw new Error(
      `deploy-base-sha: 解析结果 ${full} 不是入参 ${sha} 的同一提交，阻断`,
    );
  }
  return full;
}

/**
 * 基底门禁比对：plan 侧 base 与变量 DEPLOY_BASE_SHA 各自归一化后
 * 比对全 SHA。一致返回 { planBase, varBase }（均为全 SHA）；
 * 变量未设、任一侧非法/无法解析/歧义、异提交，一律抛错阻断。
 */
export function checkBaseMatch({ planBase, varBase }, resolve) {
  if (typeof varBase !== "string" || varBase.trim() === "") {
    throw new Error(
      "deploy-base-sha: DEPLOY_BASE_SHA 未设，基底未确认，阻断",
    );
  }
  const planFull = normalizeBaseSha(planBase, resolve);
  const varFull = normalizeBaseSha(varBase, resolve);
  if (planFull !== varFull) {
    throw new Error(
      `deploy-base-sha: base_sha（${planFull}）与已确认基底 ` +
        `DEPLOY_BASE_SHA（${varFull}）不一致，阻断`,
    );
  }
  return { planBase: planFull, varBase: varFull };
}

function parseArgs(argv) {
  const args = { mode: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--normalize") {
      args.mode = "normalize";
      args.value = argv[i + 1];
      i += 1;
    } else if (a === "--check") {
      args.mode = "check";
    } else if (a === "--plan-base" || a === "--var-base" || a === "--repo") {
      args[a.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`deploy-base-sha: 未知参数 ${a}`);
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const repo = args.repo ? path.resolve(args.repo) : process.cwd();
  const resolve = (s) => gitResolveCommit(s, repo);
  if (args.mode === "normalize") {
    const full = normalizeBaseSha(args.value, resolve);
    console.log(full);
    return full;
  }
  if (args.mode === "check") {
    const { planBase } = checkBaseMatch(
      { planBase: args["plan-base"], varBase: args["var-base"] },
      resolve,
    );
    console.log(`基底门禁通过：base=${planBase}`);
    return planBase;
  }
  throw new Error(
    "deploy-base-sha: 用法 --normalize <sha> 或 --check --plan-base <sha> --var-base <sha>",
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main();
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
