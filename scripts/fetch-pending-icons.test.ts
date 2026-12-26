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
type Route = { status?: number; type?: string; body?: Buffer | string };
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
    res.writeHead(route.status ?? 200, { "content-type": route.type ?? "text/html; charset=utf-8" });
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
  sites: { id: string; title: string; url: string; alsoDefault?: boolean }[],
  duplicateGroups: { sha256: string; files: string[] }[] = [],
): string {
  const root = join(dir, name);
  const navDir = join(root, "apps/web-overlay/src/navsphere/content");
  const apiDir = join(root, "apps/api/src");
  const scriptsDir = join(root, "scripts");
  const brandDir = join(root, "apps/web-overlay/public/brand-icons");
  for (const d of [navDir, apiDir, scriptsDir, brandDir]) mkdirSync(d, { recursive: true });
  const navJson = (list: typeof sites) =>
    JSON.stringify(
      { navigationItems: [{ id: "cat", title: "类", items: list.map((s) => ({ id: s.id, title: s.title, href: s.url, enabled: true })) }] },
      null,
      2,
    ) + "\n";
  writeFileSync(join(navDir, "navigation.json"), navJson(sites), "utf8");
  writeFileSync(join(navDir, "navigation-default.json"), navJson(sites.filter((s) => s.alsoDefault)), "utf8");
  writeFileSync(join(apiDir, "seed-data.json"), JSON.stringify({ categories: [], sites: [], collections: [] }, null, 2) + "\n", "utf8");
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
});
