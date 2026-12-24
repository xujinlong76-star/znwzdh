import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const BASH = process.platform === "win32" && existsSync(GIT_BASH) ? GIT_BASH : "bash";

// 战略轮185（2026-12-24）：仓库版 deploy-atomic.sh 此前无 readiness 门禁，
// 与服务器版（180s 超时）分叉；workflow 失败步抓 `logs` 又被 forced-command
// 白名单拒绝，boot 分段日志进不了 Actions。本守卫锁住：门禁在仓库版、
// 超时先 dump 容器日志、deploy 与 rollback 两路都等 readiness。
const script = readFileSync(new URL("./ops/deploy-atomic.sh", import.meta.url), "utf8");

function extractFunctions() {
  const start = script.indexOf("dump_container_logs() {");
  const end = script.indexOf("\npurge_nginx_cache() {");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return script.slice(start, end);
}

function runWaitReady({ curlExit, timeoutSec }) {
  const harness = `
set -uo pipefail
curl() { return ${curlExit}; }
docker() { echo "stub-container-log $*"; }
sleep() { :; }
${extractFunctions()}
DEPLOY_READY_TIMEOUT_SEC=${timeoutSec} wait_ready api
echo "wait_ready exit=$?"
`;
  // wait_ready 的超时 ERROR 行走 stderr（>&2），dump 走 stdout；两路都捕获，
  // 否则超时断言找不到 ERROR 行（轮次186 CI 实测红灯根因）。
  const res = spawnSync(BASH, ["-c", harness], { encoding: "utf8", timeout: 30_000 });
  expect(res.error).toBeUndefined();
  expect(res.status).toBe(0);
  return `${res.stdout ?? ""}${res.stderr ?? ""}`;
}

describe("deploy-atomic readiness 门禁", () => {
  it("deploy 与 rollback 两路都按 api→web 顺序等 readiness，超时默认 180s", () => {
    expect(script).toContain("wait_ready api");
    expect(script).toContain("wait_ready web");
    expect(script).toContain('DEPLOY_READY_TIMEOUT_SEC:-180');
    expect(script).toContain("http://127.0.0.1:8787/api/ready");
    expect(script).toContain("http://127.0.0.1:3000/api/health");
    expect(script).not.toContain('docker compose up -d --force-recreate --no-deps api web');
  });

  it("readiness 成功即放行，不 dump 日志", () => {
    const out = runWaitReady({ curlExit: 0, timeoutSec: 180 });
    expect(out).toContain("Local readiness OK: api");
    expect(out).toContain("wait_ready exit=0");
    expect(out).not.toContain("stub-container-log");
  });

  it("readiness 超时先 dump api/web 容器日志再失败退出", () => {
    const out = runWaitReady({ curlExit: 1, timeoutSec: 1 });
    expect(out).toContain("Local readiness timeout for api");
    expect(out).toContain("stub-container-log compose logs --tail=200 api");
    expect(out).toContain("stub-container-log compose logs --tail=100 web");
    expect(out).toContain("wait_ready exit=1");
  });
});
