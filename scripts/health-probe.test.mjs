import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { evaluateHealth, redactProbeUrl } from "./health-probe.mjs";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(new URL("./health-probe.mjs", import.meta.url));

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
      timeout: 15_000,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("health-probe CLI 契约", () => {
  it("--help 只打用法、不探活（不输出探活事件 JSON）", async () => {
    const r = await runCli(["--help", "--url", "http://127.0.0.1:9/health"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("用法:");
    expect(r.stdout).not.toContain("health_probe");
  });

  it("未知参数退出 2 且无栈（不冒充健康告警退出 1）", async () => {
    const r = await runCli(["--bad-flag"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("未知参数");
    expect(r.stderr).not.toContain("at parseArgs");
  });

  it("事件 url 脱敏：userinfo/query token 不进日志与告警 issue", async () => {
    const r = await runCli([
      "--url",
      "https://user:secretpass@127.0.0.1:9/health?token=abc123#frag",
      "--retries",
      "1",
      "--timeout-ms",
      "100",
      "--interval-ms",
      "0",
    ]);
    expect(r.code).toBe(1);
    expect(r.stdout).not.toContain("secretpass");
    expect(r.stdout).not.toContain("abc123");
    expect(JSON.parse(r.stdout).url).toBe("https://127.0.0.1:9/health");
  });

  it("redactProbeUrl 只留 origin+path，非法 URL 不原样回显", () => {
    expect(redactProbeUrl("https://www.58q8.com/api/health?x=1")).toBe(
      "https://www.58q8.com/api/health",
    );
    expect(redactProbeUrl("not a url with secret")).toBe("(invalid-url)");
  });

  it("build sha 脏值不得靠前缀匹配蒙混过关", () => {
    const body = { ok: true, status: "ok", build: { sha: "fb588b6evil" } };
    expect(evaluateHealth({ httpStatus: 200, body }, { expectedBuildSha: "fb588b6" })).toEqual({
      ok: false,
      reason: "build_sha_malformed",
    });
    const good = { ok: true, status: "ok", build: { sha: "fb588b6eeb2f" } };
    expect(evaluateHealth({ httpStatus: 200, body: good }, { expectedBuildSha: "fb588b6" }).ok).toBe(
      true,
    );
  });
});
