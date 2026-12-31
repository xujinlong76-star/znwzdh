/**
 * 图标批量补抓管线（scripts/fetch-pending-icons.mjs）的本地 fixture 自测。
 *
 * 背景（2026-12-26 审计）：pendingQueue 153 站无批量抓取管线，只有 5 站探针。
 * 本管线在电脑侧实抓（VM 禁直连新主机），所以判定逻辑必须先在本地 fixture
 * 上证明：抓取顺序（link icon → /favicon.* → manifest）、魔数/尺寸校验、
 * sha256 撞占位组拒绝、失败逐站分类回填、--dry-run 默认不抓不写。
 * 全部请求只打 127.0.0.1 的 fixture 服务器（--allow-private 显式放行），
 * 第三方 favicon 服务候选必须在发请求前就被跳过（用不可达域名证明没抓）。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/fetch-pending-icons.mjs");

// ---- 最小图片构造（魔数 + 尺寸头真实，CRC 正确）----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(width: number, height: number, tag: string): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("tEXt", Buffer.from(`tag\0${tag}`, "latin1")),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
function makeIco(size: number, tag: string): Buffer {
  const png = makePng(size, size, tag);
  const head = Buffer.alloc(6 + 16);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // type=icon
  head.writeUInt16LE(1, 4); // count
  head[6] = size >= 256 ? 0 : size;
  head[7] = size >= 256 ? 0 : size;
  head.writeUInt16LE(1, 10); // planes
  head.writeUInt16LE(32, 12); // bit count
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(head.length, 18);
  return Buffer.concat([head, png]);
}
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

// ---- fixture 站点服务器 ----
type Route = { status?: number; type?: string; body?: Buffer | string; location?: string };
const servers: Server[] = [];
const hitCounts = new Map<string, number>();

async function startSite(name: string, routes: Record<string, Route>): Promise<string> {
  const server = createServer((req, res) => {
    hitCounts.set(name, (hitCounts.get(name) ?? 0) + 1);
    const route = routes[req.url ?? "/"];
    if (!route) {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<html>not found</html>");
      return;
    }
    res.writeHead(route.status ?? 200, {
      "content-type": route.type ?? "text/html; charset=utf-8",
      ...(route.location ? { location: route.location } : {}),
    });
    res.end(route.body ?? "");
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("fixture server 无端口");
  return `http://127.0.0.1:${addr.port}/`;
}

function runScript(args: string[]): Promise<{ status: number; out: string }> {
  return new Promise((resolvePromise) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) => {
      const status = error && typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 0;
      resolvePromise({ status, out: `${stdout}${stderr}` });
    });
  });
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "fetch-pending-icons-"));
});
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r()))));
  rmSync(dir, { recursive: true, force: true });
});

type QueueEntry = { source: string; id: string; title: string; url: string; reason: string };

function fixtureRoot(
  name: string,
  sites: {
    id: string;
    title: string;
    url: string;
    alsoDefault?: boolean;
    icon?: string | null;
    defaultIcon?: string | null;
    seedIcon?: string | null;
  }[],
  duplicateGroups: { sha256: string; files: string[] }[] = [],
): string {
  const root = join(dir, name);
  const navDir = join(root, "apps/web-overlay/src/navsphere/content");
  const apiDir = join(root, "apps/api/src");
  const scriptsDir = join(root, "scripts");
  const brandDir = join(root, "apps/web-overlay/public/brand-icons");
  for (const d of [navDir, apiDir, scriptsDir, brandDir]) mkdirSync(d, { recursive: true });
  const navJson = (list: typeof sites, iconOf: (s: (typeof sites)[number]) => string | null | undefined) =>
    JSON.stringify(
      {
        navigationItems: [
          {
            id: "cat",
            title: "类",
            items: list.map((s) => ({
              id: s.id,
              title: s.title,
              href: s.url,
              ...(iconOf(s) !== undefined ? { icon: iconOf(s) } : {}),
              enabled: true,
            })),
          },
        ],
      },
      null,
      2,
    ) + "\n";
  writeFileSync(join(navDir, "navigation.json"), navJson(sites, (s) => s.icon), "utf8");
  writeFileSync(
    join(navDir, "navigation-default.json"),
    navJson(sites.filter((s) => s.alsoDefault), (s) => s.defaultIcon ?? s.icon),
    "utf8",
  );
  writeFileSync(
    join(apiDir, "seed-data.json"),
    JSON.stringify(
      {
        categories: [],
        sites: sites
          .filter((s) => s.seedIcon !== undefined)
          .map((s) => ({ url: s.url, title: s.title, icon: s.seedIcon })),
        collections: [],
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  const pendingQueue: QueueEntry[] = [];
  for (const s of sites) {
    pendingQueue.push({ source: "navigation", id: s.id, title: s.title, url: s.url, reason: "待取" });
    if (s.alsoDefault) pendingQueue.push({ source: "navigation-default", id: s.id, title: s.title, url: s.url, reason: "待取" });
  }
  writeFileSync(
    join(scriptsDir, "icon-coverage-baseline.json"),
    JSON.stringify(
      {
        maxMissing: sites.length,
        maxMissingDefault: sites.filter((s) => s.alsoDefault).length,
        maxRemote: 0,
        pendingQueue,
        duplicateIcons: { maxDuplicateFiles: duplicateGroups.reduce((n, g) => n + g.files.length, 0), groups: duplicateGroups },
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  return root;
}

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}
function navIcon(root: string, file: string, id: string): string | undefined {
  const nav = readJson(join(root, "apps/web-overlay/src/navsphere/content", file));
  let icon: string | undefined;
  const walk = (items: { id?: string; icon?: string; items?: unknown[]; subCategories?: unknown[] }[]) => {
    for (const it of items ?? []) {
      if (it.id === id) icon = it.icon;
      walk((it.items ?? []) as never[]);
      walk((it.subCategories ?? []) as never[]);
    }
  };
  walk(nav.navigationItems);
  return icon;
}

describe("fetch-pending-icons", () => {
  it("--dry-run 默认：只出计划，不抓取、不写文件，navigation/default 同站去重", async () => {
    const url = await startSite("dry", { "/": { body: "<html></html>" } });
    const root = fixtureRoot("dry", [{ id: "nav-dry", title: "干跑站", url, alsoDefault: true }]);
    const before = hitCounts.get("dry") ?? 0;
    const { status, out } = await runScript(["--root", root, "--json"]);
    expect(status).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.mode).toBe("dry-run");
    expect(report.plan).toHaveLength(1); // 两源同 URL 只抓一次
    expect(report.plan[0].entries).toHaveLength(2);
    expect(hitCounts.get("dry") ?? 0).toBe(before); // 没发请求
    expect(readdirSync(join(root, "apps/web-overlay/public/brand-icons"))).toEqual([]);
    expect(navIcon(root, "navigation.json", "nav-dry")).toBeUndefined();
  });

  it("--apply：link icon 取最大尺寸落盘并回写两源，favicon/manifest 兜底顺序生效", async () => {
    const big = makePng(180, 180, "link-big");
    const small = makePng(32, 32, "link-small");
    const linkUrl = await startSite("link", {
      "/": {
        body: `<html><head>
          <link rel="icon" sizes="32x32" href="/icon-32.png">
          <link rel="apple-touch-icon" sizes="180x180" href="/icon-180.png">
        </head></html>`,
      },
      "/icon-32.png": { type: "image/png", body: small },
      "/icon-180.png": { type: "image/png", body: big },
    });
    const ico = makeIco(48, "favicon-ico");
    const faviconUrl = await startSite("favicon", {
      "/": { body: "<html><head><title>无声明</title></head></html>" },
      "/favicon.ico": { type: "image/x-icon", body: ico },
    });
    const manifestIcon = makePng(192, 192, "manifest-192");
    const manifestUrl = await startSite("manifest", {
      "/": { body: `<html><head><link rel="manifest" href="/app.webmanifest"></head></html>` },
      "/app.webmanifest": {
        type: "application/manifest+json",
        body: JSON.stringify({ icons: [{ src: "/m-192.png", sizes: "192x192", type: "image/png" }] }),
      },
      "/m-192.png": { type: "image/png", body: manifestIcon },
    });
    const root = fixtureRoot("apply-ok", [
      { id: "nav-link", title: "Link站", url: linkUrl, alsoDefault: true },
      { id: "nav-favicon", title: "Favicon站", url: faviconUrl },
      { id: "nav-manifest", title: "Manifest站", url: manifestUrl },
    ]);
    const resultsPath = join(root, "results.json");
    const { status, out } = await runScript([
      "--root", root, "--apply", "--allow-private", "--concurrency=1", "--json", `--results=${resultsPath}`,
    ]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.summary).toMatchObject({ total: 3, ok: 3, failed: 0 });
    const byId = new Map(report.results.map((r: { id: string }) => [r.id, r]));
    expect(byId.get("nav-link")).toMatchObject({ status: "ok", via: "link-icon", width: 180, height: 180 });
    expect(byId.get("nav-favicon")).toMatchObject({ status: "ok", via: "favicon-probe", format: "ico", width: 48 });
    expect(byId.get("nav-manifest")).toMatchObject({ status: "ok", via: "manifest", width: 192 });
    // 落盘字节 = 选中的那张（180 而非 32）
    const linkIcon = navIcon(root, "navigation.json", "nav-link");
    expect(linkIcon).toMatch(/^\/brand-icons\/.+\.png$/);
    const saved = readFileSync(join(root, "apps/web-overlay/public", `.${linkIcon}`));
    expect(sha256(saved)).toBe(sha256(big));
    // 两源同补
    expect(navIcon(root, "navigation-default.json", "nav-link")).toBe(linkIcon);
    expect(existsSync(resultsPath)).toBe(true);
  });

  it("--apply 失败分类：占位撞组/403/无声明/假图片/太小/第三方服务，逐站回填理由且不落盘", async () => {
    const placeholder = makePng(64, 64, "placeholder");
    const placeholderUrl = await startSite("placeholder", {
      "/": { body: `<html><head><link rel="icon" href="/p.png"></head></html>` },
      "/p.png": { type: "image/png", body: placeholder },
    });
    const forbiddenUrl = await startSite("forbidden", { "/": { status: 403, body: "forbidden" } });
    const noIconUrl = await startSite("noicon", { "/": { body: "<html><head></head></html>" } });
    const invalidUrl = await startSite("invalid", {
      "/": { body: `<html><head><link rel="icon" href="/fake.png"></head></html>` },
      "/fake.png": { type: "image/png", body: "<html>这不是图片</html>" },
    });
    const tinyUrl = await startSite("tiny", {
      "/": { body: `<html><head><link rel="icon" sizes="8x8" href="/tiny.png"></head></html>` },
      "/tiny.png": { type: "image/png", body: makePng(8, 8, "tiny") },
    });
    const thirdPartyUrl = await startSite("thirdparty", {
      "/": {
        body: `<html><head><link rel="icon" href="https://www.google.com/s2/favicons?domain=example.com&sz=128"></head></html>`,
      },
    });
    const root = fixtureRoot(
      "apply-fail",
      [
        { id: "nav-placeholder", title: "占位站", url: placeholderUrl },
        { id: "nav-forbidden", title: "403站", url: forbiddenUrl },
        { id: "nav-noicon", title: "无声明站", url: noIconUrl },
        { id: "nav-invalid", title: "假图站", url: invalidUrl },
        { id: "nav-tiny", title: "太小站", url: tinyUrl },
        { id: "nav-third", title: "第三方站", url: thirdPartyUrl },
      ],
      [{ sha256: sha256(placeholder), files: ["placeholder-a.png", "placeholder-b.png"] }],
    );
    const { status, out } = await runScript(["--root", root, "--apply", "--allow-private", "--concurrency=1", "--json"]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.summary).toMatchObject({ total: 6, ok: 0, failed: 6 });
    const byId = new Map(report.results.map((r: { id: string }) => [r.id, r]));
    expect(byId.get("nav-placeholder")).toMatchObject({ status: "failed", failure: "placeholder-duplicate" });
    expect(byId.get("nav-forbidden")).toMatchObject({ status: "failed", failure: "http-403" });
    expect(byId.get("nav-noicon")).toMatchObject({ status: "failed", failure: "no-icon-declared" });
    expect(byId.get("nav-invalid")).toMatchObject({ status: "failed", failure: "invalid-image" });
    expect(byId.get("nav-tiny")).toMatchObject({ status: "failed", failure: "too-small" });
    expect(byId.get("nav-third")).toMatchObject({ status: "failed", failure: "no-icon-declared" });
    // 不落盘、不回写 icon
    expect(readdirSync(join(root, "apps/web-overlay/public/brand-icons"))).toEqual([]);
    for (const id of byId.keys()) expect(navIcon(root, "navigation.json", id)).toBeUndefined();
    // 失败分类回填 pendingQueue 理由
    const baseline = readJson(join(root, "scripts/icon-coverage-baseline.json"));
    const reasonOf = (id: string) => baseline.pendingQueue.find((q: QueueEntry) => q.id === id)?.reason ?? "";
    expect(reasonOf("nav-placeholder")).toContain("placeholder-duplicate");
    expect(reasonOf("nav-forbidden")).toContain("http-403");
    expect(reasonOf("nav-noicon")).toContain("no-icon-declared");
  });

  it("--apply 同批两站抓到同一字节：第二站按占位拒绝（防新增同内容组）", async () => {
    const same = makePng(64, 64, "same-bytes");
    const mk = (name: string) =>
      startSite(name, {
        "/": { body: `<html><head><link rel="icon" href="/i.png"></head></html>` },
        "/i.png": { type: "image/png", body: same },
      });
    const urlA = await mk("batch-a");
    const urlB = await mk("batch-b");
    const root = fixtureRoot("apply-batch", [
      { id: "nav-a", title: "甲站", url: urlA },
      { id: "nav-b", title: "乙站", url: urlB },
    ]);
    const { status, out } = await runScript(["--root", root, "--apply", "--allow-private", "--concurrency=1", "--json"]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    const byId = new Map(report.results.map((r: { id: string }) => [r.id, r]));
    expect(byId.get("nav-a")).toMatchObject({ status: "ok" });
    expect(byId.get("nav-b")).toMatchObject({ status: "failed", failure: "placeholder-duplicate" });
  });

  // ---- 2026-12-26 独立复核 NOT VERIFIED@eeba243a 返修守卫（先在旧码证红）----
  it("ISSUE-1 无 --allow-private 时 IPv6 私网字面量队列 URL 全判 blocked-private", async () => {
    const urls = [
      "http://[::1]:9/",
      "http://[::]:9/",
      "http://[fd00::1]:9/",
      "http://[fe80::1]:9/",
      "http://[fe81::1]:9/", // fe80::/10 不止 fe80: 前缀
      "http://[febf::1]:9/", // fe80::/10 上界
      "http://[ff02::1]:9/", // 组播 ff00::/8
      "http://[::ffff:127.0.0.1]:9/", // IPv4-mapped 回环（URL 规范化为 ::ffff:7f00:1）
      "http://[::ffff:10.0.0.1]:9/",
    ];
    const root = fixtureRoot(
      "ipv6-private",
      urls.map((url, i) => ({ id: `nav-v6-${i}`, title: `V6站${i}`, url })),
    );
    const { status, out } = await runScript([
      "--root", root, "--apply", "--concurrency=8", "--timeout-ms=1000", "--json",
    ]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.summary).toMatchObject({ total: urls.length, ok: 0, failed: urls.length });
    for (const r of report.results) {
      expect(r, JSON.stringify(r)).toMatchObject({ status: "failed", failure: "blocked-private" });
    }
    expect(readdirSync(join(root, "apps/web-overlay/public/brand-icons"))).toEqual([]);
  });

  it("ISSUE-1 重定向逐跳复检：放行首跳 fixture、302 到 [::1] 仍拦", async () => {
    const url = await startSite("redir-v6", {
      "/": { status: 302, location: "http://[::1]:9/" },
    });
    const port = new URL(url).port;
    const root = fixtureRoot("redir-v6", [{ id: "nav-redir", title: "重定向站", url }]);
    const before = hitCounts.get("redir-v6") ?? 0;
    const { status, out } = await runScript([
      "--root", root, "--apply", `--allow-private=127.0.0.1:${port}`, "--timeout-ms=1000", "--json",
    ]);
    expect(status, out).toBe(0);
    expect(hitCounts.get("redir-v6") ?? 0).toBeGreaterThan(before); // 首跳确实抓了
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.results[0]).toMatchObject({ status: "failed", failure: "blocked-private" });
    expect(report.results[0].detail).toContain("::1");
  });

  it("ISSUE-2 第三方 favicon 裸域名（无子域名）也在请求前跳过", async () => {
    // ftp 形让旧码在协议检查处即失败、不发真实请求；新码按 hostname 判域先跳过。
    const mk = (name: string, href: string) =>
      startSite(name, { "/": { body: `<html><head><link rel="icon" href="${href}"></head></html>` } });
    const root = fixtureRoot("third-bare", [
      { id: "nav-g", title: "裸Google", url: await mk("bare-g", "ftp://google.com/s2/favicons?domain=example.com") },
      { id: "nav-d", title: "裸DDG", url: await mk("bare-d", "ftp://duckduckgo.com/ip3/example.com.ico") },
      { id: "nav-h", title: "裸Horse", url: await mk("bare-h", "ftp://icon.horse/icon/example.com") },
      // https 裸域名形：修复后请求前跳过、不发真实请求（旧码会实抓，故只在修后加）
      { id: "nav-g2", title: "裸GoogleHttps", url: await mk("bare-g2", "https://google.com/s2/favicons?domain=example.com&sz=128") },
      { id: "nav-d2", title: "裸DDGHttps", url: await mk("bare-d2", "https://duckduckgo.com/ip3/example.com.ico") },
    ]);
    const { status, out } = await runScript(["--root", root, "--apply", "--allow-private", "--concurrency=1", "--json"]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    for (const r of report.results) {
      expect(r, JSON.stringify(r)).toMatchObject({ status: "failed", failure: "no-icon-declared" });
      expect(r.notes.join(" ")).toContain("跳过第三方");
    }
  });

  it("ISSUE-3 SVG 清洗：foreignObject/iframe/实体编码 javascript:/use 外链全拒，干净 SVG 放行", async () => {
    const svg = (inner: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64">${inner}</svg>`;
    const mk = (name: string, body: string) =>
      startSite(name, {
        "/": { body: `<html><head><link rel="icon" sizes="64x64" href="/i.svg"></head></html>` },
        "/i.svg": { type: "image/svg+xml", body },
      });
    const root = fixtureRoot("svg-unsafe", [
      { id: "nav-fo", title: "foreignObject站", url: await mk("svg-fo", svg(`<foreignObject width="64" height="64"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>`)) },
      { id: "nav-iframe", title: "iframe站", url: await mk("svg-iframe", svg(`<iframe src="https://example.invalid/"></iframe>`)) },
      { id: "nav-entity", title: "实体编码站", url: await mk("svg-entity", svg(`<a xlink:href="&#106;avascript:alert(1)"><circle cx="32" cy="32" r="30"/></a>`)) },
      { id: "nav-use", title: "use外链站", url: await mk("svg-use", svg(`<use href="https://example.invalid/x.svg#y"/>`)) },
      { id: "nav-clean", title: "干净SVG站", url: await mk("svg-clean", svg(`<circle cx="32" cy="32" r="30" fill="#123456"/>`)) },
    ]);
    const { status, out } = await runScript(["--root", root, "--apply", "--allow-private", "--concurrency=1", "--json"]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    const byId = new Map(report.results.map((r: { id: string }) => [r.id, r]));
    for (const id of ["nav-fo", "nav-iframe", "nav-entity", "nav-use"]) {
      expect(byId.get(id), id).toMatchObject({ status: "failed", failure: "invalid-image" });
    }
    expect(byId.get("nav-clean")).toMatchObject({ status: "ok", format: "svg" });
  });

  it("参数护栏：--dry-run 与 --apply 同传报错；--allow-private 无 --root 报错；基线缺 duplicateIcons 报错", async () => {
    const url = await startSite("guard-flags", { "/": { body: "<html></html>" } });
    const root = fixtureRoot("guard-flags", [{ id: "nav-guard", title: "护栏站", url }]);
    const conflict = await runScript(["--root", root, "--dry-run", "--apply", "--allow-private"]);
    expect(conflict.status, conflict.out).toBe(2);
    expect(conflict.out).toMatch(/dry-run.*apply|不能同时/);
    const noRoot = await runScript(["--allow-private", "--dry-run"]);
    expect(noRoot.status, noRoot.out).toBe(2);
    expect(noRoot.out).toContain("--allow-private");
    const baselinePath = join(root, "scripts/icon-coverage-baseline.json");
    const baseline = readJson(baselinePath);
    delete baseline.duplicateIcons;
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    const missing = await runScript(["--root", root, "--json"]);
    expect(missing.status, missing.out).toBe(2);
    expect(missing.out).toContain("duplicateIcons");
  });

  // ---- 2026-12-29 B 类 61 站前置：--targets 显式清单 + 远端裸覆盖（先在旧码证红）----
  it("--targets：不在 pendingQueue 的远端裸 favicon 站可抓，覆盖回写两源+seed，清单同 URL 合并", async () => {
    const icon = makePng(128, 128, "targets-raw");
    const url = await startSite("targets-raw", {
      "/": { body: `<html><head><link rel="icon" sizes="128x128" href="/logo.png"></head></html>` },
      "/logo.png": { type: "image/png", body: icon },
    });
    const rawIcon = `${url}favicon.ico`; // http://127.0.0.1:<port>/favicon.ico 远端裸形
    const root = fixtureRoot("targets-raw", [
      { id: "nav-raw", title: "远端裸站", url, alsoDefault: true, icon: rawIcon, seedIcon: rawIcon },
    ]);
    // 证明不靠队列：清空 pendingQueue，清单入口仍能成批
    const baselinePath = join(root, "scripts/icon-coverage-baseline.json");
    const baseline = readJson(baselinePath);
    baseline.pendingQueue = [];
    writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    // 同 URL 拆两条清单（两源各一条）须合并为一站只抓一次；seed 未列须自动同改
    const targetsPath = join(root, "targets.json");
    writeFileSync(
      targetsPath,
      JSON.stringify([
        { title: "远端裸站", url, entries: [{ source: "navigation", id: "nav-raw" }] },
        { title: "远端裸站", url, entries: [{ source: "navigation-default", id: "nav-raw" }] },
      ]),
      "utf8",
    );
    const dry = await runScript(["--root", root, `--targets=${targetsPath}`, "--json"]);
    expect(dry.status, dry.out).toBe(0);
    const dryReport = JSON.parse(dry.out.slice(dry.out.indexOf("{")));
    expect(dryReport.planSource).toBe("targets");
    expect(dryReport.plan).toHaveLength(1);
    expect(dryReport.plan[0].entries).toHaveLength(3); // navigation + navigation-default + 自动 seed-data
    const { status, out } = await runScript([
      "--root", root, `--targets=${targetsPath}`, "--apply", "--allow-private", "--concurrency=1", "--json",
    ]);
    expect(status, out).toBe(0);
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.summary).toMatchObject({ total: 1, ok: 1, failed: 0 });
    expect(report.summary.patched).toMatchObject({ navigation: 1, navigationDefault: 1, seedData: 1 });
    const saved = navIcon(root, "navigation.json", "nav-raw");
    expect(saved).toMatch(/^\/brand-icons\/.+\.png$/);
    expect(navIcon(root, "navigation-default.json", "nav-raw")).toBe(saved);
    const seed = readJson(join(root, "apps/api/src/seed-data.json"));
    expect(seed.sites[0].icon).toBe(saved);
  });

  it("--targets：普通远程/本地/带查询串 favicon 的已有 icon 不覆盖，预检 exit 2 且不抓不写", async () => {
    const url = await startSite("targets-keep", {
      "/": { body: `<html><head><link rel="icon" href="/logo.png"></head></html>` },
      "/logo.png": { type: "image/png", body: makePng(128, 128, "targets-keep") },
    });
    const cases: { name: string; icon: string }[] = [
      { name: "remote", icon: "https://cdn.example.com/assets/logo.png" },
      { name: "local", icon: "/brand-icons/existing.png" },
      { name: "query", icon: `${url}favicon.ico?v=2` },
      { name: "subpath", icon: `${url}static/favicon.ico` },
    ];
    for (const c of cases) {
      const root = fixtureRoot(`targets-keep-${c.name}`, [
        { id: `nav-${c.name}`, title: "已有图标站", url, icon: c.icon },
      ]);
      const targetsPath = join(root, "targets.json");
      writeFileSync(
        targetsPath,
        JSON.stringify([{ title: "已有图标站", url, entries: [{ source: "navigation", id: `nav-${c.name}` }] }]),
        "utf8",
      );
      const before = hitCounts.get("targets-keep") ?? 0;
      const { status, out } = await runScript([
        "--root", root, `--targets=${targetsPath}`, "--apply", "--allow-private", "--json",
      ]);
      expect(status, `${c.name}: ${out}`).toBe(2);
      expect(out).toContain("不覆盖");
      expect(hitCounts.get("targets-keep") ?? 0).toBe(before); // 预检在抓取前
      expect(navIcon(root, "navigation.json", `nav-${c.name}`)).toBe(c.icon);
      expect(readdirSync(join(root, "apps/web-overlay/public/brand-icons"))).toEqual([]);
    }
  });

  it("--targets 清单校验：空清单/坏 JSON/未知 source/条目不存在/与 --only 冲突全 exit 2", async () => {
    const url = await startSite("targets-bad", { "/": { body: "<html></html>" } });
    const root = fixtureRoot("targets-bad", [{ id: "nav-bad", title: "校验站", url, icon: null }]);
    const write = (name: string, text: string) => {
      const p = join(root, name);
      writeFileSync(p, text, "utf8");
      return p;
    };
    const empty = await runScript(["--root", root, `--targets=${write("empty.json", "[]")}`, "--json"]);
    expect(empty.status, empty.out).toBe(2);
    const broken = await runScript(["--root", root, `--targets=${write("broken.json", "{oops")}`, "--json"]);
    expect(broken.status, broken.out).toBe(2);
    const badSource = await runScript([
      "--root", root,
      `--targets=${write("src.json", JSON.stringify([{ title: "校验站", url, entries: [{ source: "elsewhere", id: "nav-bad" }] }]))}`,
      "--json",
    ]);
    expect(badSource.status, badSource.out).toBe(2);
    expect(badSource.out).toContain("source");
    const ghost = await runScript([
      "--root", root,
      `--targets=${write("ghost.json", JSON.stringify([{ title: "校验站", url, entries: [{ source: "navigation", id: "nav-ghost" }] }]))}`,
      "--json",
    ]);
    expect(ghost.status, ghost.out).toBe(2);
    expect(ghost.out).toContain("nav-ghost");
    const good = write(
      "good.json",
      JSON.stringify([{ title: "校验站", url, entries: [{ source: "navigation", id: "nav-bad" }] }]),
    );
    const conflict = await runScript(["--root", root, `--targets=${good}`, "--only=校验站", "--json"]);
    expect(conflict.status, conflict.out).toBe(2);
    expect(conflict.out).toContain("--targets");
    const missingFile = await runScript(["--root", root, `--targets=${join(root, "nope.json")}`, "--json"]);
    expect(missingFile.status, missingFile.out).toBe(2);
  });

  // ---- 2026-12-29 复核 ISSUE1-3 返修守卫（先在 bf7cfcac 证红：href 不一致放行/裸传退化/seed 静默跳过）----
  it("--targets 返修：href 与清单 url 不一致预检 exit 2、--targets 裸传报错、seed 非远端裸跳过留痕", async () => {
    const url = await startSite("targets-fix", { "/": { body: "<html></html>" } });
    const other = await startSite("targets-fix-other", { "/": { body: "<html></html>" } });
    const rawIcon = `${url}favicon.ico`;
    const root = fixtureRoot("targets-fix", [
      { id: "nav-fix", title: "返修站", url, icon: rawIcon, seedIcon: "/brand-icons/existing.png" },
    ]);
    const write = (name: string, u: string) => {
      const p = join(root, name);
      writeFileSync(p, JSON.stringify([{ title: "返修站", url: u, entries: [{ source: "navigation", id: "nav-fix" }] }]), "utf8");
      return p;
    };
    // ISSUE1：id 指向 A 站、清单 url 是 B 站 -> 预检拦（防 B 图回写 A 条目）；仅尾斜杠差异放行
    const mismatch = await runScript(["--root", root, `--targets=${write("mismatch.json", other)}`, "--json"]);
    expect(mismatch.status, mismatch.out).toBe(2);
    expect(mismatch.out).toContain("href");
    const slashOnly = await runScript(["--root", root, `--targets=${write("slash.json", url.replace(/\/$/, ""))}`, "--json"]);
    expect(slashOnly.status, slashOnly.out).toBe(0);
    // ISSUE2：裸传不退化队列模式
    for (const args of [
      ["--root", root, "--json", "--targets"],
      ["--root", root, "--targets", "--json"],
      ["--root", root, "--targets=", "--json"],
    ]) {
      const bare = await runScript(args);
      expect(bare.status, bare.out).toBe(2);
      expect(bare.out).toContain("--targets");
    }
    // ISSUE3：seed 同 URL 非远端裸 -> 不自动同改且 dry-run 留痕
    const dry = await runScript(["--root", root, `--targets=${write("good.json", url)}`, "--json"]);
    expect(dry.status, dry.out).toBe(0);
    const report = JSON.parse(dry.out.slice(dry.out.indexOf("{")));
    expect(report.plan[0].seedSkipped).toBe("/brand-icons/existing.png");
    expect(report.plan[0].entries.some((e: { source: string }) => e.source === "seed-data")).toBe(false);
    const text = await runScript(["--root", root, `--targets=${write("good2.json", url)}`]);
    expect(text.out).toContain("未自动同改");
  });
});
