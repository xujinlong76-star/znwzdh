#!/usr/bin/env node
/**
 * Docker smoke runner shared by CI and local verification.
 *
 * The repository workflow keeps its existing docker-smoke job; this script owns the
 * repeatable startup/health/migration assertions so local and CI use identical commands.
 */
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const apiImageIndex = args.indexOf("--api-image");
const webImageIndex = args.indexOf("--web-image");
const apiImage = apiImageIndex >= 0 ? args[apiImageIndex + 1] : "navhub/api:ci";
const webImage = webImageIndex >= 0 ? args[webImageIndex + 1] : "navhub/web:ci";
const runId = `${process.pid}-${Date.now()}`;
const apiName = `navhub-smoke-api-${runId}`;
const webName = `navhub-smoke-web-${runId}`;
const networkName = `navhub-smoke-net-${runId}`;
const volumeName = `navhub-smoke-data-${runId}`;
// 两个一次性容器共享 /data 卷；放在 /tmp 会让第二个容器看不到迁移结果。
const migrationPath = "/data/navhub-smoke-migration.db";

/**
 * 镜像里 NODE_ENV=production（Dockerfile.api / Dockerfile.web 都固化了），因此
 * apps/api/src/config.ts 的 assertSecurityConstraints() 会按生产档位**全部**跑一遍。
 * 这组 env 就是把这些断言逐条显式满足——**不是放宽校验，也不是伪造生产凭据**：
 *   - 每个值每次运行随机生成（R32，见 smokeSecret），只在一次性 runner 里活几秒，
 *     随容器销毁；长度阈值（>=32）是硬要求，随机值固定给 48 位 hex，满足生产档校验；
 *   - 开放模式（不开鉴权）在生产档位必须被「有意识地承认」：显式声明 publicUrl 为回环
 *     并设置 NAVHUB_ALLOW_INSECURE_LOCALHOST=1，否则 config.ts:537 直接 throw；
 *   - 邮件只做日志投递需要显式 opt-in（NAVHUB_MAIL_LOG_TRANSPORT_OK=1），
 *     否则 config.ts:583 以「未配 SMTP」拒绝启动。
 * 少任何一条，冒烟就在「容器根本起不来」这一步红，而不是在做它该做的事（验镜像能跑）。
 */
const SMOKE_SESSION_SECRET = smokeSecret("NAVHUB_SMOKE_SESSION_SECRET", "session-secret");
// 身份签名密钥：生产档 authRequired 默认 true（config.ts:679），api 与 web 必须同值
// （assertIdentitySecurity security-readiness.ts:50-55 / web auth.config.ts）。
const SMOKE_IDENTITY_SECRET = smokeSecret("NAVHUB_SMOKE_IDENTITY_SECRET", "identity-secret");
/**
 * R32：冒烟密钥每次运行随机生成，不再是仓库里的固定值。
 * 优先读环境变量（NAVHUB_SMOKE_*），方便 CI 固定复现一次失败；未提供时
 * randomBytes(24) 生成 48 位 hex（>=32 字符的生产阈值）。值只活在本次进程
 * 与一次性容器里，随容器销毁；绝不写进日志与文件。
 */
function smokeSecret(envName, label) {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  return `ci-docker-smoke-${label}-` + randomBytes(24).toString("hex");
}
const SMOKE_ADMIN_TOKEN = smokeSecret("NAVHUB_SMOKE_ADMIN_TOKEN", "admin-token");
const SMOKE_AUTH_SECRET = smokeSecret("NAVHUB_SMOKE_AUTH_SECRET", "auth-secret");
const apiEnv = [
  `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
  `NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
  `NAVHUB_ADMIN_TOKEN=${SMOKE_ADMIN_TOKEN}`,
  "NAVHUB_PUBLIC_URL=http://localhost:8787",
  "NAVHUB_ALLOW_INSECURE_LOCALHOST=1",
  "NAVHUB_MAIL_LOG_TRANSPORT_OK=1",
];
// 把环境变量键值对转成 docker -e 参数列表
const asEnvArgs = (pairs) => pairs.flatMap((pair) => ["-e", pair]);

// --- 分阶段自描述（只加可观察性，不改任何判据/阈值/步骤语义）---
// GitHub Actions 工作流注解：::error title=TITLE::MESSAGE —— 进 check-runs
// annotations，无 token 时匿名可读，是 CI 失败定因的唯一跨机通道。
let currentStage = "setup";
let stageStartedAt = Date.now();
// 标记冒烟阶段：打印上一阶段耗时并切换当前阶段
function markStage(name) {
  const now = Date.now();
  console.log(`[docker-smoke] stage=${currentStage} elapsed=${now - stageStartedAt}ms`);
  currentStage = name;
  stageStartedAt = now;
}
// 输出 GitHub Actions 错误注解（::error，消息按注解格式转义）
function annotateError(stage, message) {
  // GitHub 注解转义：% → %25、\r → %0D、\n → %0A（否则消息里的换行会截断注解）
  const escaped = String(message).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  console.error(`::error title=docker-smoke·${stage}::${escaped}`);
}

// 同步跑一条命令并透传输出；失败抛错（allowFailure 时不抛），返回结果与合并文本
function run(command, commandArgs, { allowFailure = false, input } = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: process.cwd(),
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
    // docker logs / migrate / schema 的输出在 CI runner 上可超过 Node 的
    // 1MB 默认 maxBuffer，触发 ENOBUFS（run 47272389609 STEP 5 实证：
    // spawnSync docker ENOBUFS）。显式放宽到 64MB：仍是有界防护，足以
    // 容纳一次性冒烟的全部输出，又不至于无限缓冲吞内存。
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  if (result.error && !allowFailure) throw result.error;
  if (!allowFailure && result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} failed (${result.status ?? "signal"})`);
  }
  return { ...result, text: stdout + stderr };
}

// 跑一条 docker 命令
function docker(...commandArgs) {
  return run("docker", commandArgs);
}

// 清理冒烟容器、网络与数据卷（失败不抛错）
function cleanup() {
  for (const name of [webName, apiName]) {
    run("docker", ["rm", "-f", name], { allowFailure: true });
  }
  run("docker", ["network", "rm", networkName], { allowFailure: true });
  run("docker", ["volume", "rm", volumeName], { allowFailure: true });
}

// 等容器健康：状态 healthy 且 curl 探针通才返回；中途退出或超时抛错
function waitForHealth(name, url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const inspected = run("docker", ["inspect", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}", name], { allowFailure: true });
    const state = inspected.text.trim();
    if (state.startsWith("exited") || state.startsWith("dead")) {
      throw new Error(`${name} stopped before becoming healthy: ${state}`);
    }
    const probe = run("docker", ["exec", name, "curl", "-fsS", "--max-time", "5", url], { allowFailure: true });
    if (probe.status === 0 && state.endsWith("healthy")) {
      console.log(`[docker-smoke] ${name} healthy: ${url}`);
      return;
    }
    last = `${state}; HTTP probe status=${probe.status ?? "signal"}`;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  throw new Error(`${name} did not become healthy within ${timeoutMs}ms (${last})`);
}

// 校验健康接口返回的 JSON：ok/status 须为 true 或 ok
function assertHealthPayload(text, label) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`${label} did not return JSON: ${text.slice(0, 300)}`);
  }
  const ok = payload?.ok ?? payload?.status;
  if (ok !== true && ok !== "ok") {
    throw new Error(`${label} reported not-ready: ${JSON.stringify(payload)}`);
  }
}

try {
  markStage("setup");
  docker("network", "create", networkName);
  docker("volume", "create", volumeName);
  markStage("api-start");
  docker(
    "run", "-d", "--name", apiName,
    "--network", networkName,
    "--network-alias", "api",
    "--mount", `source=${volumeName},target=/data`,
    ...asEnvArgs(apiEnv),
    "-e", "NAVHUB_SEED_ON_START=0",
    apiImage,
  );
  waitForHealth(apiName, "http://127.0.0.1:8787/api/ready");

  const ready = docker("exec", apiName, "curl", "-fsS", "http://127.0.0.1:8787/api/ready").text.trim();
  assertHealthPayload(ready, "API /api/ready");

  markStage("web-start");
  docker(
    "run", "-d", "--name", webName,
    "--network", networkName,
    "-e", "NAVHUB_STORAGE_BASE_URL=http://api:8787",
    // web 侧只校验 secret 存在（apps/web-overlay/src/lib/auth.config.ts:77），
    // 仍与 api 用同一份，免得两容器签名密钥不一致。
    "-e", `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
    "-e", `NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
    "-e", `AUTH_SECRET=${SMOKE_AUTH_SECRET}`,
    webImage,
  );
  waitForHealth(webName, "http://127.0.0.1:3000/");
  markStage("homepage");
  const home = docker("exec", webName, "curl", "-fsS", "--max-time", "10", "http://127.0.0.1:3000/").text;
  if (!home.includes("<html")) throw new Error("Web homepage did not return HTML");
  // 200 不等于完整（2026-12-12 首页 resume 截断在 1.5MiB）：断言文档尾部。
  if (!/<\/html>\s*$/i.test(home)) throw new Error(`Web homepage truncated: ${Buffer.byteLength(home)} bytes, no closing </html>`);

  // A second, isolated SQLite database proves the image can apply migrations from an
  // empty file. The entrypoint deliberately skips seeding for an explicit command.
  markStage("migrate");
  const migrated = docker(
    "run", "--rm",
    "--network", networkName,
    "--mount", `source=${volumeName},target=/data`,
    // 镜像内 NODE_ENV=production；migrate.ts 调 loadConfig()，而 loadConfig 内部
    // 就会跑 assertSecurityConstraints（config.ts:734）——生产档要求 admin token
    // （:470）与邮件 opt-in（:583）。本地生产档实测：缺任一即抛错退出 1，
    // 补全后 EXIT=0。identity secret 不需要（migrate 不调 buildServer，
    // assertIdentitySecurity 不触发）。
    "-e", `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
    "-e", `NAVHUB_ADMIN_TOKEN=${SMOKE_ADMIN_TOKEN}`,
    "-e", "NAVHUB_MAIL_LOG_TRANSPORT_OK=1",
    "-e", `NAVHUB_SQLITE_PATH=${migrationPath}`,
    apiImage,
    "node", "apps/api/src/migrate.ts",
  );
  if (!/migrat|迁移|schema|表/i.test(migrated.text)) {
    console.log("[docker-smoke] migrate command exited 0 without a matching log line; verifying schema next");
  }
  markStage("schema");
  const schema = docker(
    "run", "--rm",
    "--mount", `source=${volumeName},target=/data`,
    "-e", `NAVHUB_SQLITE_PATH=${migrationPath}`,
    apiImage,
    "node", "-e",
    "const {createRequire}=require('node:module');" +
      "const Database=createRequire('/app/packages/store/package.json')('better-sqlite3');" +
      "const db=new Database(process.env.NAVHUB_SQLITE_PATH,{readonly:true});" +
      "const n=db.prepare(\"select count(*) n from sqlite_master where type='table' and name not like 'sqlite_%'\").get().n;" +
      "if(!n)throw new Error('migration produced no tables');console.log('tables='+n);db.close();",
  );
  if (!/tables=[1-9]\d*/.test(schema.text)) throw new Error("migration schema verification failed");
  markStage("done");
  console.log("[docker-smoke] API ready + Web home + empty-database migration passed");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  annotateError(currentStage, message);
  console.error(`[docker-smoke] ${message}`);
  for (const name of [apiName, webName]) {
    const logs = run("docker", ["logs", "--tail", "120", name], { allowFailure: true });
    if (logs.text) console.error(`[docker-smoke] logs for ${name}:\n${logs.text}`);
  }
  process.exitCode = 1;
} finally {
  cleanup();
}
