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
function startStub(keyAt, mode = "urlset") {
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
      if (mode === "index" || mode === "index-broken-shard") {
        // index 形态：<loc> 是子片地址；broken 模式第二片指向不存在路径
        const second = mode === "index" ? "/sitemap-b.xml" : "/sitemap-missing.xml";
        res.end(
          `<?xml version="1.0"?><sitemapindex>` +
            `<sitemap><loc>http://127.0.0.1:${port}/sitemap-a.xml</loc></sitemap>` +
            `<sitemap><loc>http://127.0.0.1:${port}${second}</loc></sitemap>` +
            `</sitemapindex>`,
        );
      } else {
        res.end(
          `<?xml version="1.0"?><urlset><url><loc>http://127.0.0.1:${port}/</loc></url></urlset>`,
        );
      }
      return;
    }
    if (req.url === "/sitemap-a.xml" || req.url === "/sitemap-b.xml") {
      const page = req.url === "/sitemap-a.xml" ? "/a" : "/b";
      res.writeHead(200, { "content-type": "application/xml" });
      res.end(
        `<?xml version="1.0"?><urlset><url><loc>http://127.0.0.1:${port}${page}</loc></url></urlset>`,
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

async function runIndexnow(port, extraArgs = []) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...extraArgs], {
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

describe("scripts/indexnow.mjs sitemap index 展开", () => {
  it("根 sitemap 为 index 时展开子片，提交页面 URL 而非子片 URL", async () => {
    const { server, port, submissions } = await startStub("/indexnow-key.txt", "index");
    try {
      const result = await runIndexnow(port);
      expect(result.code).toBe(0);
      expect(submissions).toHaveLength(1);
      expect(submissions[0].urlList).toEqual([
        `http://127.0.0.1:${port}/a`,
        `http://127.0.0.1:${port}/b`,
      ]);
    } finally {
      server.close();
    }
  });

  it("子片抓取失败时整轮退出 1 且不提交（不部分推送报成功）", async () => {
    const { server, port, submissions } = await startStub(
      "/indexnow-key.txt",
      "index-broken-shard",
    );
    try {
      const result = await runIndexnow(port);
      expect(result.code).toBe(1);
      expect(submissions).toHaveLength(0);
      expect(result.stderr).toContain("sitemap-missing.xml");
    } finally {
      server.close();
    }
  });
});

describe("scripts/indexnow.mjs 参数 fail-closed", () => {
  it("--dryrun 拼错退出 1 且不提交（不绕过 dry-run 刹车真推送）", async () => {
    const { server, port, submissions } = await startStub("/indexnow-key.txt");
    try {
      const result = await runIndexnow(port, ["--dryrun"]);
      expect(result.code).toBe(1);
      expect(submissions).toHaveLength(0);
      expect(result.stderr).toContain("未知参数");
    } finally {
      server.close();
    }
  });

  it("--help 只打印用法退出 0，不提交", async () => {
    const { server, port, submissions } = await startStub("/indexnow-key.txt");
    try {
      const result = await runIndexnow(port, ["--help"]);
      expect(result.code).toBe(0);
      expect(submissions).toHaveLength(0);
      expect(result.stdout).toContain("用法");
    } finally {
      server.close();
    }
  });

  it("--base 空格形式退出 1，不回落 env 域名误推", async () => {
    const { server, port, submissions } = await startStub("/indexnow-key.txt");
    try {
      const result = await runIndexnow(port, ["--base", `http://127.0.0.1:${port}`]);
      expect(result.code).toBe(1);
      expect(submissions).toHaveLength(0);
      expect(result.stderr).toContain("未知参数");
    } finally {
      server.close();
    }
  });
});
