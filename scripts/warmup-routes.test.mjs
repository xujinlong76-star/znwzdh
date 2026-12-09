import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
// 注意：URL.pathname 在 Windows 上是 "/C:/..." 形式，node 找不到模块；
// 必须用 fileURLToPath 转成本地路径。
const scriptPath = fileURLToPath(new URL("./warmup-routes.mjs", import.meta.url));

function startStub() {
  const server = createServer((req, res) => {
    if (req.url === "/boom") {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>ok</body></html>");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

async function runWarmup(args) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [scriptPath, ...args], { timeout: 30_000 });
    return { code: 0, stdout, stderr: "" };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("scripts/warmup-routes.mjs", () => {
  it("全部路由 200 时退出 0，并逐条打出 OK", async () => {
    const { server, port } = await startStub();
    try {
      const { code, stdout } = await runWarmup([
        "--base",
        `http://127.0.0.1:${port}`,
        "--routes",
        "/,/sites,/hot",
      ]);
      expect(code).toBe(0);
      expect(stdout).toContain("3/3 成功");
      expect(stdout).toMatch(/OK\s+200\s+\d+ms \//);
      expect(stdout).toMatch(/OK\s+200\s+\d+ms \/sites/);
      expect(stdout).toMatch(/OK\s+200\s+\d+ms \/hot/);
    } finally {
      server.close();
    }
  });

  it("任一路由非 2xx 时退出 1，并标出 FAIL", async () => {
    const { server, port } = await startStub();
    try {
      const { code, stdout } = await runWarmup([
        "--base",
        `http://127.0.0.1:${port}`,
        "--routes",
        "/,/boom",
      ]);
      expect(code).toBe(1);
      expect(stdout).toContain("1/2 成功");
      expect(stdout).toMatch(/FAIL 500\s+\d+ms \/boom/);
    } finally {
      server.close();
    }
  });

  it("--help 退出 0；未知参数退出 2", async () => {
    const help = await runWarmup(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("node scripts/warmup-routes.mjs");
    const bogus = await runWarmup(["--bogus"]);
    expect(bogus.code).toBe(2);
  });
});
