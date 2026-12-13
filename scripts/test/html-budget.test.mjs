/**
 * 验证 scripts/html-budget.mjs 的 --dist 产物模式与 --url 模式。
 *
 * 背景：CI test-web 调 `html-budget.mjs --dist --max-kb=4096`，但脚本此前根本
 * 没有 --dist 模式——无 URL 时直接以「缺少 URL」退出 1，test-web 因此自
 * 10-29 起常驻红（不是页面超标，是调用了一个不存在的模式）。本测试锁死
 * --dist 的语义：扫描预渲染 HTML、取最大者与预算比对；--url 模式保持原样。
 *
 * 隔离：全部用临时目录夹具 + 子进程跑脚本，不碰真实 .next、不起外部服务；
 * --url 成功路径用本机 127.0.0.1 临时 HTTP 服务覆盖。
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("scripts", "html-budget.mjs");

const tmpDirs = [];
function makeTmp() {
  const d = mkdtempSync(join(tmpdir(), "navhub-html-budget-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

function run(args, cwd = resolve(".")) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd });
}

/**
 * 异步版 run：--url 实测需要测试进程内的 HTTP 服务同时响应，spawnSync 会
 * 阻塞事件循环、服务永远接不到请求（子进程 fetch 30 秒超时）。只在该用例用。
 */
function runAsync(args, cwd = resolve(".")) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}

/**
 * 在 dir 下造 name → size 字节的 .html（字节数精确）。
 * 2026-12-12 完整性检查起产物须以 </html> 结尾（截断即 exit 1），
 * 夹具把闭合标签计入 size 内，字节数口径不变。
 */
function seedHtml(dir, files) {
  for (const [name, size] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, "x".repeat(Math.max(0, size - 7)) + "</html>");
  }
}

/** 在 dir 下造 name → 任意内容的 .html（用于植入 provenance 探针；自动补 </html> 结尾）。 */
function seedHtmlContent(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content.endsWith("</html>") ? content : content + "</html>");
  }
}

describe("html-budget --dist 产物模式", () => {
  it("最大者未超预算时退出 0，--json 报文件数与最大文件", () => {
    const dir = makeTmp();
    seedHtml(dir, { "index.html": 1024, "videos.html": 2048, "tags.html": 512 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.mode).toBe("dist");
    expect(out.files).toBe(3);
    expect(out.maxFile).toBe("videos.html");
    expect(out.maxBytes).toBe(2048);
    expect(out.maxKb).toBe(2);
    expect(out.ok).toBe(true);
  });

  it("最大者超预算时退出 1，最大文件仍报出", () => {
    const dir = makeTmp();
    seedHtml(dir, { "big.html": 3 * 1024, "small.html": 100 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=2", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.maxFile).toBe("big.html");
    expect(out.maxKb).toBe(3);
  });

  it("只量 .html：非 html 文件不计入", () => {
    const dir = makeTmp();
    seedHtml(dir, { "a.html": 100 });
    writeFileSync(join(dir, "huge.rsc"), "x".repeat(10 * 1024 * 1024));
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=1", "--json"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).files).toBe(1);
  });

  it("子目录递归扫描", () => {
    const dir = makeTmp();
    seedHtml(dir, { "sub/deep.html": 3000, "top.html": 100 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.files).toBe(2);
    expect(out.maxFile).toBe(join("sub", "deep.html"));
  });

  it("目录不存在时退出 1 且明确报错，不静默放行", () => {
    const r = run(["--dist", "--dist=/definitely/not/here", "--max-kb=4096"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("找不到预渲染产物目录");
  });

  it("目录下无 .html 时退出 1 且明确报错", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "note.txt"), "nothing here");
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("未找到任何 .html");
  });

  it("裸 --dist 在仓库根默认解析 apps/web/.next/server/app", () => {
    // 用临时目录伪装成仓库根：只建默认候选路径，cwd 指过去。
    const root = makeTmp();
    const appDir = join(root, "apps", "web", ".next", "server", "app");
    seedHtml(appDir, { "videos.html": 1024 });
    const r = run(["--dist", "--max-kb=4096", "--json"], root);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.files).toBe(1);
    expect(out.maxFile).toBe("videos.html");
  });

  it("--max-kb 非正数时退出 1", () => {
    const dir = makeTmp();
    seedHtml(dir, { "a.html": 10 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=0"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--max-kb 必须是正数");
  });
});

describe("html-budget --dist 数据来源判据（provenance）", () => {
  it("① 含 degradedCatalog\":true + 小体积 → EXIT=0、输出含 ⚠、verdict=degraded", () => {
    const dir = makeTmp();
    seedHtmlContent(dir, {
      "index.html": 'xx"degradedCatalog":true' + "x".repeat(512),
    });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(true);
    expect(out.provenance.verdict).toBe("degraded");
    expect(out.provenance.degradedFlag).toBe(true);
    // 非 --json 模式必须多打一行 ⚠ 说明数据贫化。
    const plain = run(["--dist", `--dist=${dir}`, "--max-kb=4096"]);
    expect(plain.stdout).toContain("⚠");
    expect(plain.stdout).toContain("数据贫化/不可判定构建");
  });

  it("② 同上加 --require-live-data → EXIT=1", () => {
    const dir = makeTmp();
    seedHtmlContent(dir, {
      "index.html": 'xx"degradedCatalog":true' + "x".repeat(512),
    });
    const r = run([
      "--dist",
      `--dist=${dir}`,
      "--max-kb=4096",
      "--require-live-data",
      "--json",
    ]);
    expect(r.status).toBe(1);
    const plain = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--require-live-data"]);
    expect(plain.stdout).toContain("--require-live-data 要求真实数据构建");
  });

  it("③ 含 1200 个 hubId 且无 degradedFlag → verdict=live、无 ⚠", () => {
    const dir = makeTmp();
    const sites = Array.from({ length: 1200 }, () => '"hubId":"nav-x"').join(",");
    seedHtmlContent(dir, { "index.html": sites });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.provenance.verdict).toBe("live");
    expect(out.provenance.sites).toBe(1200);
    expect(out.provenance.degradedFlag).toBe(false);
    const plain = run(["--dist", `--dist=${dir}`, "--max-kb=4096"]);
    expect(plain.stdout).not.toContain("⚠");
  });

  it("④ 无任何探针 → verdict=unknown、EXIT=0", () => {
    const dir = makeTmp();
    seedHtml(dir, { "a.html": 512, "b.html": 256 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.provenance.verdict).toBe("unknown");
    expect(out.provenance.sites).toBe(0);
    expect(out.ok).toBe(true);
    const plain = run(["--dist", `--dist=${dir}`, "--max-kb=4096"]);
    expect(plain.stdout).toContain("⚠");
  });

  it("⑤ live 且超预算 → EXIT=1（体积优先）", () => {
    const dir = makeTmp();
    const sites = Array.from({ length: 1200 }, () => '"hubId":"nav-x"').join(",");
    seedHtmlContent(dir, { "big.html": sites + "x".repeat(8 * 1024) });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=1", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.provenance.verdict).toBe("live");
    expect(out.ok).toBe(false);
  });

  it("⑦ RSC flight 转义形态（\\\"hubId\\\":\\\"）同样能数到站点与兜底标记", () => {
    // 真实 next build 产物是 RSC flight 流：内部引号被序列化成 \"，
    // 裸字面量 "hubId":" 数不到。夹具须按产物真实形态写，否则守卫会伪绿。
    const dir = makeTmp();
    const sites = Array.from({ length: 1200 }, () => '\\"hubId\\":\\"nav-x\\"').join(",");
    seedHtmlContent(
      dir,
      { "index.html": sites + ',\\"degradedCatalog\\":true' },
    );
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.provenance.sites).toBe(1200);
    expect(out.provenance.degradedFlag).toBe(true);
    // 兜底标记优先：即便站点数够，仍判 degraded。
    expect(out.provenance.verdict).toBe("degraded");
  });

  it("⑥ --min-sites 自定义阈值：站点数低于阈值判 degraded", () => {
    const dir = makeTmp();
    const sites = Array.from({ length: 50 }, () => '"hubId":"nav-x"').join(",");
    seedHtmlContent(dir, { "index.html": sites });
    const r = run([
      "--dist",
      `--dist=${dir}`,
      "--max-kb=4096",
      "--min-sites=100",
      "--json",
    ]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.provenance.verdict).toBe("degraded");
    expect(out.provenance.minSites).toBe(100);
  });
});

describe("html-budget 完整性（2026-12-12 截断事故）", () => {
  it("产物不以 </html> 结尾 → 退出 1 且 incomplete 点名", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "x".repeat(1024));
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).incomplete).toEqual(["index.html"]);
  });

  // 2026-12-13 PR #643 CI：Cache Components + nonce 档全站 ƒ 动态渲染，
  // 138 份产物 137 份 0 B .html + 同名 postponed .meta（PPR 壳占位），
  // 旧口径全判截断。合法壳须放行，但判据不能降：无壳证据的 0 B 仍红、
  // 壳载荷（.meta）超预算仍红。
  it("0 B .html + postponed .meta = 合法 PPR 壳占位，退出 0 且计数报出", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "");
    writeFileSync(join(dir, "index.meta"), '{"status":200,"postponed":"686:[0,{}]"}');
    seedHtml(dir, { "_global-error.html": 512 });
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(true);
    expect(out.incomplete).toEqual([]);
    expect(out.postponedShells).toBe(1);
    expect(out.maxShellFile).toBe("index.meta");
  });

  it("0 B .html 无 .meta → 仍判截断退出 1", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "");
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).incomplete).toEqual(["index.html"]);
  });

  it("0 B .html + 无 postponed 的 .meta → 仍判截断退出 1", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "");
    writeFileSync(join(dir, "index.meta"), '{"status":200}');
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).incomplete).toEqual(["index.html"]);
  });

  it("PPR 壳载荷（postponed .meta）超预算 → 退出 1，预算不因形态迁移落空", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "");
    writeFileSync(
      join(dir, "index.meta"),
      `{"postponed":"${"x".repeat(3 * 1024)}"}`,
    );
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=1", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.incomplete).toEqual([]);
    expect(out.maxShellBytes).toBeGreaterThan(1024);
  });
});

describe("html-budget --url 模式（回归：未被 --dist 改动）", () => {
  it("既无 --dist 又无 URL 时仍报缺少 URL、退出 1", () => {
    const r = run(["--max-kb=4096"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("缺少 URL");
  });

  it("本机 HTTP 服务：体量在预算内退出 0，超预算退出 1", async () => {
    const body = "y".repeat(1493) + "</html>";
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(body);
    });
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    try {
      const url = `http://127.0.0.1:${server.address().port}/`;
      const okRun = await runAsync([`--url=${url}`, "--max-kb=4096", "--json"]);
      expect(okRun.status).toBe(0);
      expect(JSON.parse(okRun.stdout).kb).toBeCloseTo(1.5, 1);
      const overRun = await runAsync([`--url=${url}`, "--max-kb=1", "--json"]);
      expect(overRun.status).toBe(1);
      expect(JSON.parse(overRun.stdout).ok).toBe(false);
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  });

  it("截断产物（不以 </html> 结尾）退出 1 并点名文件（2026-12-12 事故守卫）", () => {
    const dir = makeTmp();
    writeFileSync(join(dir, "index.html"), "x".repeat(1024));
    const r = run(["--dist", `--dist=${dir}`, "--max-kb=4096", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.incomplete).toEqual(["index.html"]);
  });
});
