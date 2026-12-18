import { describe, expect, it } from "vitest";
import {
  addCatalogueLinks,
  internalURL,
  measureMarketDocument,
  previewOrigin,
  readPublishedSlugs,
  requireExactSlugs,
} from "./check-marketplace-preview.mjs";

const origin = "http://127.0.0.1:3000";
const budget = { maxBytes: 1_150_000, maxFlightBytes: 700_000 };
const html = (flight = "样例", extra = "") => Buffer.from(
  `<html><body>${extra}<script>self.__next_f.push([1,${JSON.stringify(flight)}])</script></body></html>`,
);
const apiPage = (offset: number, total: number) => ({
  offset,
  limit: 100,
  total,
  items: Array.from({ length: Math.min(total - offset, 100) }, (_, i) => ({
    slug: `plugin-${offset + i}`,
    status: "published",
  })),
});

describe("isolated marketplace preview gate", () => {
  it("only accepts explicit HTTP loopback origins and clean same-origin links", () => {
    expect(previewOrigin(origin)).toBe(origin);
    expect(previewOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    expect(previewOrigin("http://[::1]:3000/")).toBe("http://[::1]:3000");
    for (const unsafe of [
      "https://example.test",
      "http://local.test",
      "http://localhost.example.test",
      "http://127.0.0.1:3000/marketplace",
      "http://user@127.0.0.1:3000",
      "http://127.0.0.1:3000/?q=1",
    ]) expect(() => previewOrigin(unsafe)).toThrow();
    expect(internalURL("/marketplace", origin).href).toBe(origin + "/marketplace");
    for (const href of ["//example.test/marketplace", "/marketplace?q=1", "/marketplace#x"]) {
      expect(() => internalURL(href, origin)).toThrow("same-origin");
    }
  });

  it("measures HTML bytes and decoded nonempty embedded Flight", () => {
    const raw = html("样例\n");
    expect(measureMarketDocument(raw, budget)).toMatchObject({
      htmlBytes: raw.length,
      flightBytes: Buffer.byteLength("样例\n"),
      gzipBytes: expect.any(Number),
    });
    expect(() => measureMarketDocument(html(""), budget)).toThrow("no embedded Flight");
    expect(() => measureMarketDocument(raw.subarray(0, raw.length - 10), budget)).toThrow("incomplete");
    expect(() => measureMarketDocument(raw, { ...budget, maxBytes: 10 })).toThrow("HTML");
    expect(() => measureMarketDocument(raw, { ...budget, maxFlightBytes: 3 })).toThrow("Flight");
  });

  it("rejects a large gzip document independently of HTML and Flight budgets", () => {
    let state = 173;
    const contents = Buffer.alloc(200_000);
    for (let i = 0; i < contents.length; i++) {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      contents[i] = state >>> 24;
    }
    const raw = html("tiny", contents.toString("base64"));
    expect(raw.length).toBeLessThan(budget.maxBytes);
    expect(() => measureMarketDocument(raw, budget)).toThrow(/gzip HTML .* > 120000 B/);
  });

  it("exhausts the independent API list and requires enough published seeds", async () => {
    const offsets: number[] = [];
    const result = await readPublishedSlugs(async (offset: number) => {
      offsets.push(offset);
      return apiPage(offset, 108);
    });
    expect(offsets).toEqual([0, 100]);
    expect(result.size).toBe(108);
    expect(result.has("plugin-107")).toBe(true);
    await expect(readPublishedSlugs(async () => apiPage(0, 48))).rejects.toThrow("at least 49");
    await expect(readPublishedSlugs(async (offset: number) => apiPage(offset, offset ? 110 : 108))).rejects.toThrow("unstable");
    await expect(readPublishedSlugs(async () => ({ ...apiPage(0, 49), items: [] }))).rejects.toThrow("incomplete");
  });

  it("rejects unpublished, duplicate, cross-origin, and un-followable detail links", async () => {
    const page = apiPage(0, 49);
    page.items[0].status = "draft";
    await expect(readPublishedSlugs(async () => page)).rejects.toThrow("unpublished");
    page.items[0] = page.items[1];
    await expect(readPublishedSlugs(async () => page)).rejects.toThrow("duplicate");
    const found = new Set<string>();
    addCatalogueLinks(found, [{ href: "/marketplace/%E6%A8%A1%E6%9D%BF", rel: null }], origin);
    expect([...found]).toEqual(["模板"]);
    expect(() => addCatalogueLinks(found, [{ href: "/marketplace/%E6%A8%A1%E6%9D%BF", rel: null }], origin)).toThrow("duplicate");
    expect(() => addCatalogueLinks(found, [{ href: "//example.test/marketplace/tools", rel: null }], origin)).toThrow("same-origin");
    expect(() => addCatalogueLinks(found, [{ href: "/marketplace/categories/all/1", rel: null }], origin)).toThrow("not a plugin detail");
    expect(() => addCatalogueLinks(found, [{ href: "/marketplace/hidden", rel: "nofollow" }], origin)).toThrow("nofollow");
  });

  it("requires the exact detail link set, not just a matching count", () => {
    expect(() => requireExactSlugs(new Set(["one", "two"]), new Set(["one", "other"]))).toThrow(
      "missing 1: [two]; extra 1: [other]",
    );
    expect(() => requireExactSlugs(new Set(["one", "two"]), new Set(["two", "one"]))).not.toThrow();
  });
});
