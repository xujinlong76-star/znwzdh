#!/usr/bin/env node
/**
 * Live marketplace release gate. Run against an isolated, seeded next start
 * preview; do not point it at production. No browser JS or write requests.
 * gzip is a deterministic recompression of the decoded document (level 6),
 * not a timing, transfer-size or production CDN assertion.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { measureFlightBytes } from "./lib/html-flight.mjs";

const MARKET = "/marketplace";
const CATALOG = MARKET + "/categories/all/";
const PAGE_SIZE = 24;
const API_LIMIT = 100;
const MIN_PUBLISHED = 49;
const MAX_PUBLISHED = 24 * 249; // Keep the out-of-range probe inside the valid numeric range.
const MAX_GZIP_BYTES = 120_000;
const REQUEST_MS = 15_000;
const GATE_MS = 120_000;

export function previewOrigin(value) {
  const url = new URL(value ?? "invalid");
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("--url must be an HTTP loopback origin (localhost, 127.0.0.1, or [::1])");
  }
  return url.origin;
}

export function internalURL(value, origin) {
  if (typeof value !== "string" || !value.trim()) throw new Error("missing link href");
  const url = new URL(value, origin);
  if (url.origin !== origin || url.username || url.password || url.search || url.hash) {
    throw new Error(`expected a clean same-origin link, got ${value}`);
  }
  return url;
}

export function measureMarketDocument(raw, budget) {
  const { maxBytes, maxFlightBytes } = budget;
  if (![maxBytes, maxFlightBytes].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("invalid /marketplace HTML or Flight budget");
  }
  if (raw.length > maxBytes) throw new Error(`HTML ${raw.length} B > ${maxBytes} B`);
  const html = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  if (!/<\/html>\s*$/i.test(html)) throw new Error("marketplace HTML incomplete");
  const { bytes: flightBytes, chunks } = measureFlightBytes(html);
  if (chunks === 0 || flightBytes === 0) throw new Error("marketplace has no embedded Flight");
  if (flightBytes > maxFlightBytes) throw new Error(`Flight ${flightBytes} B > ${maxFlightBytes} B`);
  const gzipBytes = gzipSync(raw, { level: 6 }).length;
  if (gzipBytes > MAX_GZIP_BYTES) throw new Error(`gzip HTML ${gzipBytes} B > ${MAX_GZIP_BYTES} B`);
  return { htmlBytes: raw.length, flightBytes, gzipBytes };
}

async function responseBody(response, expectedType, maxBytes) {
  if (response.status !== 200) throw new Error(`${response.url}: HTTP ${response.status}; expected 200`);
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== expectedType || !response.body) throw new Error(`${response.url}: expected ${expectedType} body`);
  const reader = response.body.getReader();
  const parts = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(parts, bytes);
      bytes += value.length;
      if (bytes > maxBytes) throw new Error(`${response.url}: decoded body exceeds ${maxBytes} B`);
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readPublishedSlugs(readPage) {
  const slugs = new Set();
  let total;
  for (let offset = 0; total === undefined || offset < total; offset += API_LIMIT) {
    const data = await readPage(offset);
    if (!data || !Number.isSafeInteger(data.total) || !Array.isArray(data.items)
        || data.limit !== API_LIMIT || data.offset !== offset) {
      throw new Error(`malformed published inventory at offset ${offset}`);
    }
    total ??= data.total;
    if (total < MIN_PUBLISHED || total > MAX_PUBLISHED || data.total !== total) {
      throw new Error(`invalid or unstable published total ${data.total}; need at least ${MIN_PUBLISHED} and at most ${MAX_PUBLISHED}`);
    }
    if (data.items.length !== Math.min(API_LIMIT, total - offset)) {
      throw new Error(`incomplete published inventory at offset ${offset}`);
    }
    for (const item of data.items) {
      const { slug, status } = item ?? {};
      if (status !== "published" || typeof slug !== "string" || !slug || slug === "." || slug === ".." || slugs.has(slug)) {
        throw new Error(`invalid, unpublished, or duplicate slug in published inventory at offset ${offset}`);
      }
      slugs.add(slug);
    }
  }
  return slugs;
}

function detailSlug(href, origin) {
  const url = internalURL(href, origin);
  const match = /^\/marketplace\/([^/]+)$/.exec(url.pathname);
  if (!match) throw new Error(`not a plugin detail link: ${href}`);
  const slug = decodeURIComponent(match[1]);
  if (url.pathname !== `${MARKET}/${encodeURIComponent(slug)}`) {
    throw new Error(`noncanonical plugin detail link: ${href}`);
  }
  return slug;
}

export function addCatalogueLinks(found, hrefs, origin) {
  for (const { href, rel } of hrefs) {
    if (isNofollow(rel)) throw new Error(`nofollow detail link: ${href}`);
    const slug = detailSlug(href, origin);
    if (found.has(slug)) throw new Error(`duplicate catalogue detail link: ${slug}`);
    found.add(slug);
  }
}

export function requireExactSlugs(expected, found) {
  const missing = [...expected].filter((slug) => !found.has(slug));
  const extra = [...found].filter((slug) => !expected.has(slug));
  if (missing.length || extra.length) {
    throw new Error(`catalogue does not match published inventory; missing ${missing.length}: [${missing.slice(0, 10).join(", ")}]; extra ${extra.length}: [${extra.slice(0, 10).join(", ")}]`);
  }
}

const isNofollow = (value) => /(?:^|\s)nofollow(?:\s|$)/i.test(value ?? "");
const directivesBlockCrawl = (value) => (value ?? "").split(",")
  .some((directive) => /^\s*(?:[\w-]+:\s*)?(?:noindex|nofollow|none)\s*$/i.test(directive));

async function checkIndexability(page, response, target, timeout) {
  const canonical = page.locator("link[rel~='canonical']");
  if (await canonical.count() !== 1
      || internalURL(await canonical.evaluate((link) => link.href, undefined, { timeout: timeout() }), target.origin).href !== target.href) {
    throw new Error(`missing or incorrect canonical: ${target.pathname}`);
  }
  if (await page.locator("meta[http-equiv='refresh' i]").count()) throw new Error(`HTML refresh on ${target.pathname}`);
  const robots = await page.locator("meta[name='robots' i], meta[name='googlebot' i], meta[name='bingbot' i]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("content")));
  if (robots.some(directivesBlockCrawl) || directivesBlockCrawl((await response.allHeaders())["x-robots-tag"])) {
    throw new Error(`robots directives block crawl or indexing: ${target.pathname}`);
  }
}

async function visibleLinkHref(link, path, origin, timeout) {
  if (await link.count() !== 1) throw new Error(`expected one visible HTML link to ${path}`);
  const rel = await link.getAttribute("rel", { timeout: timeout() });
  const href = await link.evaluate((anchor) => anchor.href, undefined, { timeout: timeout() });
  const url = internalURL(href, origin);
  if (isNofollow(rel) || url.pathname !== path) {
    throw new Error(`expected followable link to ${path}, got ${href}`);
  }
  return url;
}

async function crawlCatalogue(origin, expected, executablePath, timeout) {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ executablePath, timeout: timeout(), args: ["--no-proxy-server"] });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" });
    const routeErrors = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      // CSS matters for visibility. Do not retrieve pictures, media or external assets.
      if (new URL(request.url()).origin !== origin || request.method() !== "GET"
          || !["document", "stylesheet"].includes(request.resourceType())) {
        await route.abort();
        return;
      }
      let response;
      try {
        response = await route.fetch({ maxRedirects: 0, timeout: timeout() });
        const status = response.status();
        if ((status >= 300 && status < 400) || (request.resourceType() === "stylesheet" && !response.ok())) {
          routeErrors.push(`${new URL(request.url()).pathname}: HTTP ${status}`);
          await route.abort();
        } else await route.fulfill({ response });
      } catch (error) {
        routeErrors.push(`${new URL(request.url()).pathname}: ${error.message}`);
        await route.abort().catch(() => {});
      } finally {
        await response?.dispose();
      }
    });
    const page = await context.newPage();
    const go = async (target, status) => {
      const response = await page.goto(target.href, { waitUntil: "load", timeout: timeout() });
      if (routeErrors.length) throw new Error(`preview request failed: ${routeErrors.join("; ")}`);
      if (!response || response.status() !== status || response.url() !== target.href || page.url() !== target.href) {
        throw new Error(`${target.pathname}: expected direct HTTP ${status}; got ${response?.status()} at ${page.url()}`);
      }
      return response;
    };
    const home = new URL(MARKET, origin);
    await checkIndexability(page, await go(home, 200), home, timeout);
    const htmlAnchor = page.locator("a[href]:visible");
    const anchor = (scope, name) => scope.getByRole("link", { name, exact: true }).and(htmlAnchor);
    let target = await visibleLinkHref(anchor(page, "分页浏览全部插件"), CATALOG + "1", origin, timeout);
    const pages = [];
    const found = new Set();
    const last = Math.ceil(expected.size / PAGE_SIZE);
    for (let number = 1; number <= last; number++) {
      await checkIndexability(page, await go(target, 200), target, timeout);
      const main = page.getByRole("main").filter({ has: page.getByRole("heading", { name: "全部插件目录", exact: true }) });
      if (await main.count() !== 1) throw new Error(`${target.pathname}: visible catalogue heading missing without JavaScript`);
      const links = await main.locator("ul a[href]:visible").evaluateAll((nodes) =>
        nodes.map((node) => ({ href: node.href, rel: node.getAttribute("rel") })));
      const count = Math.min(PAGE_SIZE, expected.size - (number - 1) * PAGE_SIZE);
      if (links.length !== count) throw new Error(`${target.pathname}: expected ${count} visible detail links; got ${links.length}`);
      addCatalogueLinks(found, links, origin);
      pages.push(links.length);
      const next = anchor(main, "下一页");
      if (number < last) target = await visibleLinkHref(next, CATALOG + (number + 1), origin, timeout);
      else if (await next.count() !== 0) throw new Error("last catalogue page unexpectedly links to a next page");
    }
    requireExactSlugs(expected, found);
    await go(new URL(CATALOG + (last + 1), origin), 404);
    return { published: expected.size, detailLinksPerPage: pages, outOfRangeStatus: 404 };
  } finally {
    await browser.close();
  }
}

async function run(args) {
  const values = new Map();
  for (const arg of args) {
    const match = /^--(url|chromium)=(.+)$/.exec(arg);
    if (!match || values.has(match[1])) throw new Error("usage: node scripts/check-marketplace-preview.mjs --url=http://127.0.0.1:3000 [--chromium=/path]");
    values.set(match[1], match[2]);
  }
  const origin = previewOrigin(values.get("url"));
  const budget = JSON.parse(readFileSync(new URL("./page-payload-budget.json", import.meta.url), "utf8")).routes[MARKET];
  const deadline = performance.now() + GATE_MS;
  const timeout = () => {
    const ms = Math.floor(deadline - performance.now());
    if (ms < 1) throw new Error("marketplace preview gate exceeded its time limit");
    return Math.min(REQUEST_MS, ms);
  };
  const get = (path, type) => fetch(new URL(path, origin), {
    headers: { accept: type },
    redirect: "error",
    signal: AbortSignal.timeout(timeout()),
  });
  const raw = await responseBody(await get(MARKET, "text/html"), "text/html", budget.maxBytes);
  const payload = measureMarketDocument(raw, budget);
  console.log(`✓ marketplace payload: HTML ${payload.htmlBytes}/${budget.maxBytes} B; Flight ${payload.flightBytes}/${budget.maxFlightBytes} B; gzip ${payload.gzipBytes}/${MAX_GZIP_BYTES} B`);
  const slugs = await readPublishedSlugs(async (offset) => {
    const type = "application/json";
    const path = `/api/hub/plugins?sort=new&limit=${API_LIMIT}&offset=${offset}`;
    return JSON.parse(await responseBody(await get(path, type), type, 16_000_000));
  });
  const crawl = await crawlCatalogue(origin, slugs, values.get("chromium"), timeout);
  console.log(`✓ no-JS catalogue: ${crawl.published} published detail links [${crawl.detailLinksPerPage}]; canonicals valid; out-of-range HTTP ${crawl.outOfRangeStatus}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`✖ marketplace preview: ${error.message}`);
    process.exitCode = 1;
  });
}
