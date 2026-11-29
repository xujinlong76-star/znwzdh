#!/usr/bin/env node
/**
 * Docker smoke runner shared by CI and local verification.
 *
 * The repository workflow keeps its existing docker-smoke job; this script owns the
 * repeatable startup/health/migration assertions so local and CI use identical commands.
 */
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
 *   - 每个值都带 ci-docker-smoke 前缀、只在一次性 runner 里活几秒，随容器销毁；
 *   - 长度阈值（>=32）是硬要求，原来那串 ci-docker-smoke-session-secret 只有 30 字符，
 *     光是这一条就让 api 容器起不来（报「生产环境必须设置 NAVHUB_SESSION_SECRET」）；
 *   - 开放模式（不开鉴权）在生产档位必须被「有意识地承认」：显式声明 publicUrl 为回环
 *     并设置 NAVHUB_ALLOW_INSECURE_LOCALHOST=1，否则 config.ts:537 直接 throw；
 *   - 邮件只做日志投递需要显式 opt-in（NAVHUB_MAIL_LOG_TRANSPORT_OK=1），
 *     否则 config.ts:583 以「未配 SMTP」拒绝启动。
 * 少任何一条，冒烟就在「容器根本起不来」这一步红，而不是在做它该做的事（验镜像能跑）。
 */
const SMOKE_SESSION_SECRET = "ci-docker-smoke-session-secret-0123456789abcdef";
// 身份签名密钥：镜像里 NODE_ENV=production，config.ts 默认开鉴权
//（NAVHUB_AUTH_REQUIRED 未设时跟随 isProd=true），security-readiness.ts
// 要求鉴权开启时必须配 ≥32 字符的 NAVHUB_IDENTITY_SECRET，否则 api 容器
// 启动即 throw（main CI docker-smoke 实测：exited unhealthy）。
// 与 NAVHUB_SESSION_SECRET 同款做法：一次性固定串、只活在冒烟容器里。
// 不走「关鉴权 + NAVHUB_ALLOW_UNSIGNED_IDENTITY=1」——那会把生产鉴权路径
// 从冒烟覆盖里拿掉；也不走仓库 secrets：gh secret list 确认仓库未配
// NAVHUB_IDENTITY_SECRET，且冒烟不需要真实密钥。
// api 与 web 必须用同一值：web 代理（identity-signature.ts）用它给身份
// 签 HMAC，中枢用它验签，两边不一致会 401。
const SMOKE_IDENTITY_SECRET = "ci-docker-smoke-identity-secret-0123456789abcdef";
const apiEnv = [
  `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
  `NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
  "NAVHUB_ADMIN_TOKEN=ci-docker-smoke-admin-token-0123456789abcdef",
  "NAVHUB_PUBLIC_URL=http://localhost:8787",
  "NAVHUB_ALLOW_INSECURE_LOCALHOST=1",
  "NAVHUB_MAIL_LOG_TRANSPORT_OK=1",
];
const asEnvArgs = (pairs) => pairs.flatMap((pair) => ["-e", pair]);

function run(command, commandArgs, { allowFailure = false, input } = {}) {
  const result = spawnSync(command, commandArgs, {
    cwd: process.cwd(),
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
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

function docker(...commandArgs) {
  return run("docker", commandArgs);
}

function cleanup() {
  for (const name of [webName, apiName]) {
    run("docker", ["rm", "-f", name], { allowFailure: true });
  }
  run("docker", ["network", "rm", networkName], { allowFailure: true });
  run("docker", ["volume", "rm", volumeName], { allowFailure: true });
}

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
  docker("network", "create", networkName);
  docker("volume", "create", volumeName);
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

  docker(
    "run", "-d", "--name", webName,
    "--network", networkName,
    "-e", "NAVHUB_STORAGE_BASE_URL=http://api:8787",
    // web 侧只校验 secret 存在（apps/web-overlay/src/lib/auth.config.ts:77），
    // 仍与 api 用同一份，免得两容器签名密钥不一致。
    "-e", `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
    // 身份签名密钥必须与 api 同值：web 代理（identity-signature.ts）用它
    // 给 userId/anonId 签 HMAC，中枢验签；不一致则签名校验 401。
    "-e", `NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
    "-e", "AUTH_SECRET=ci-docker-smoke-auth-secret-0123456789abcdef",
    webImage,
  );
  waitForHealth(webName, "http://127.0.0.1:3000/");
  const home = docker("exec", webName, "curl", "-fsS", "--max-time", "10", "http://127.0.0.1:3000/").text;
  if (!home.includes("<html")) throw new Error("Web homepage did not return HTML");

  // A second, isolated SQLite database proves the image can apply migrations from an
  // empty file. The entrypoint deliberately skips seeding for an explicit command.
  const migrated = docker(
    "run", "--rm",
    "--network", networkName,
    "--mount", `source=${volumeName},target=/data`,
    // migrate 只调 loadConfig()，不跑 assertSecurityConstraints；给最小集即可，
    // 不把开放模式声明与邮件 opt-in 带进这个一次性迁移容器。
    "-e", `NAVHUB_SESSION_SECRET=${SMOKE_SESSION_SECRET}`,
    "-e", `NAVHUB_SQLITE_PATH=${migrationPath}`,
    apiImage,
    "node", "apps/api/src/migrate.ts",
  );
  if (!/migrat|迁移|schema|表/i.test(migrated.text)) {
    console.log("[docker-smoke] migrate command exited 0 without a matching log line; verifying schema next");
  }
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
  console.log("[docker-smoke] API ready + Web home + empty-database migration passed");
} catch (error) {
  console.error(`[docker-smoke] ${error instanceof Error ? error.message : String(error)}`);
  for (const name of [apiName, webName]) {
    const logs = run("docker", ["logs", "--tail", "120", name], { allowFailure: true });
    if (logs.text) console.error(`[docker-smoke] logs for ${name}:\n${logs.text}`);
  }
  process.exitCode = 1;
} finally {
  cleanup();
}
