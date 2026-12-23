import { describe, expect, it } from "vitest";
import { parseDeclaredIconUrls } from "../src/routes/assets.ts";

describe("parseDeclaredIconUrls", () => {
  it("解析 icon/apple-touch-icon 声明并按位图优先排序", () => {
    const html = `<link rel="stylesheet" href="/a.css">
      <link rel="icon" type="image/svg+xml" href="/favicon.svg">
      <link href="/assets/icon-192.png" rel="apple-touch-icon">
      <link rel='shortcut icon' href='https://cdn.example.com/f.ico'>`;
    expect(parseDeclaredIconUrls(html, "https://example.com/")).toEqual([
      "https://example.com/assets/icon-192.png",
      "https://cdn.example.com/f.ico",
    ]);
  });
  it("无声明返回空", () => {
    expect(parseDeclaredIconUrls("<html></html>", "https://example.com/")).toEqual([]);
  });
});
