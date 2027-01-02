/**
 * `scripts/clean-taxonomy-url-key.mjs` 去重键守卫。
 *
 * 通用去重会硬删判重后到者（含标签/关系），键若丢 query/port，
 * `youtube.com/watch?v=A` 与 `?v=B`、不同端口同路径会被误判重复删除。
 * 口径与 packages/store 去重规则一致：query 不同不是重复。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error 纯 JS 模块无类型声明
import { getCanonicalUrlKey } from "./clean-taxonomy-url-key.mjs";

describe("真重复仍同键", () => {
  it.each([
    ["https://www.example.com/", "https://example.com"],
    ["http://example.com/app/", "https://example.com/app"],
    ["https://example.com/app#section", "https://example.com/app"],
    ["example.com/app", "https://example.com/app"],
    ["https://example.com:443/app", "https://example.com/app"],
  ])("%s ≡ %s", (a, b) => {
    expect(getCanonicalUrlKey(a)).toBe(getCanonicalUrlKey(b));
  });
});

describe("query/port 不同不得同键（防硬删误杀）", () => {
  it.each([
    ["https://youtube.com/watch?v=A", "https://youtube.com/watch?v=B"],
    ["https://example.com:3000/app", "https://example.com:8080/app"],
    ["https://example.com/app?id=1", "https://example.com/app"],
    ["https://example.com:8443/app", "https://example.com/app"],
  ])("%s ≢ %s", (a, b) => {
    expect(getCanonicalUrlKey(a)).not.toBe(getCanonicalUrlKey(b));
  });
});
