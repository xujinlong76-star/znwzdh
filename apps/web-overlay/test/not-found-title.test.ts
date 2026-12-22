/**
 * 404 页标题守卫：框架 404（app/not-found.tsx）必须有自己的标题，
 * 不能回退成纯站名；与 proxy 闸 lib/not-found-html.ts 的
 * 「页面未找到 · 58q8导航」同口径。
 *
 * metadata 只能在服务端组件导出，所以 not-found.tsx 是服务端壳，
 * 客户端 hooks 逻辑在同目录 not-found-client.tsx（'use client'）。
 * 这里守住三件事：壳导出 metadata 且不带 'use client'、客户端件
 * 存在且保留 mounted/pathname 占位屏蔽逻辑、两路标题文案一致。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..", "src", "app");
const LIB = resolve(HERE, "..", "src", "lib");

function readApp(rel: string): string {
  const full = join(APP, ...rel.split("/"));
  expect(existsSync(full), `缺少文件 src/app/${rel}`).toBe(true);
  return readFileSync(full, "utf8");
}

describe("404 页标题（not-found metadata）", () => {
  it("not-found.tsx 是服务端壳并导出 metadata title「页面未找到」", () => {
    const src = readApp("not-found.tsx");
    expect(src).not.toMatch(/^['"]use client['"]/m);
    expect(src).toMatch(/export\s+const\s+metadata\b/);
    expect(src).toMatch(/title:\s*['"]页面未找到['"]/);
    // 标题里不拼站名，站名由根 layout 的 title.template 统一追加
    expect(src).not.toMatch(/title:\s*['"][^'"]*(58q8|NavHub|NavSphere)/);
  });

  it("not-found.tsx 只渲染客户端件 NotFoundClient", () => {
    const src = readApp("not-found.tsx");
    expect(src).toMatch(/from\s+['"]\.\/not-found-client['"]/);
    expect(src).toContain("<NotFoundClient />");
  });

  it("not-found-client.tsx 保留客户端 hooks 与占位路径屏蔽逻辑", () => {
    const src = readApp("not-found-client.tsx");
    expect(src).toMatch(/^['"]use client['"]/);
    expect(src).toMatch(/export\s+function\s+NotFoundClient\b/);
    expect(src).toContain("usePathname()");
    expect(src).toContain("mounted && rawPathname && rawPathname !== '/_not-found'");
    expect(src).toContain("<NotFoundView missingPath={pathname} />");
  });

  it("与 proxy 闸 not-found-html.ts 的标题文案一致", () => {
    const html = readFileSync(join(LIB, "not-found-html.ts"), "utf8");
    expect(html).toContain("<title>页面未找到 · 58q8导航</title>");
  });
});
