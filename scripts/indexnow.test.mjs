import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(new URL("./indexnow.mjs", import.meta.url));
const TEST_KEY = "testkey1234567890";

// 本地假站点 + 假 IndexNow 端点：/indexnow-key.txt 返回 key、/sitemap.xml 返回
// 同源 loc、POST /indexnow 记录提交体。keyAt 决定 key 放在哪个路径，
// 用于证明脚本只认运行时路由 /indexnow-key.txt，不再走构建期 /{key}.txt。
function startStub(keyAt) {
  const submissions = [];
  const server = createServer((req, res) => {
    const port = server.address().port;
    if (req.method === "POST" && req.url === "/indexnow") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        submissions.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok");
      });
      return;
    }
    if (req.url === keyAt) {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(TEST_KEY);
      return;
    }
    if (req.url === "/sitemap.xml") {
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        `<?xml version="1.0"?><urlset><url><loc>http://127.0.0.1:${port}/</loc></url></urlset>`,
      );
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, port: server.address().port, submissions }),
    );
  });
}

async function runIndexnow(port) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath], {
      timeout: 30_000,
      env: {
        ...process.env,
        NAVHUB_SITE_URL: `http://127.0.0.1:${port}`,
        NAVHUB_INDEXNOW_KEY: TEST_KEY,
        INDEXNOW_ENDPOINT: `http://127.0.0.1:${port}/indexnow`,
      },
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("scripts/indexnow.mjs keyLocation 口径", () => {
  it("key 在 /indexnow-key.txt 时校验通过，提交体 keyLocation 指向该路由", async () => {
    const { server, port, submissions } = await startStub("/indexnow-key.txt");
    try {
      const result = await runIndexnow(port);
      expect(result.code).toBe(0);
      expect(submissions).toHaveLength(1);
      expect(submissions[0].keyLocation).toBe(`http://127.0.0.1:${port}/indexnow-key.txt`);
      expect(submissions[0].urlList).toEqual([`http://127.0.0.1:${port}/`]);
    } finally {
      server.close();
    }
  });

  it("key 只在构建期 /{key}.txt 时校验失败退出 1，不提交", async () => {
    const { server, port, submissions } = await startStub(`/${TEST_KEY}.txt`);
    try {
      const result = await runIndexnow(port);
      expect(result.code).toBe(1);
      expect(submissions).toHaveLength(0);
      expect(result.stderr).toContain("NAVHUB_INDEXNOW_KEY");
      expect(result.stderr).not.toContain(TEST_KEY);
    } finally {
      server.close();
    }
  });
});
