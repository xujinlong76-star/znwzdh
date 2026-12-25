/**
 * SWR 下沉 admin 守卫（W8-SWR-A-1225，A 单只写 SWR 部分；toast 统一留 B 单）。
 *
 * 背景：useSWR 消费者全在 app/admin 子树（navigation/videos 共 5 文件），
 * 但 SWRConfig 曾挂在根 components/providers.tsx，公开路由的根 chunk
 * 因此背着 swr。本守卫锁住下沉后的形状：
 *   1. 根 providers.tsx 不得 import swr / 出现 SWRConfig；
 *   2. AdminLayoutClient 必须挂 SWRConfig，且三口径与原根配置一致
 *      （provider: () => new Map()、revalidateOnFocus: false、
 *      revalidateOnReconnect: false），缓存隔离语义不变；
 *   3. 全 src 扫描：import 'swr' 只允许出现在 app/admin 子树。
 *
 * R7 证伪：下沉前源码（main 38363734）上必红——根 providers.tsx:5
 * `import { SWRConfig } from 'swr'` 且 AdminLayoutClient 零 SWR。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayPath(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return hit;
}

function overlaySource(rel: string): string {
  return readFileSync(overlayPath(rel), "utf8");
}

describe("SWR 下沉 admin：公开路由不背 swr", () => {
  it("根 providers.tsx 无 swr import、无 SWRConfig", () => {
    const src = overlaySource("src/components/providers.tsx");
    expect(src, "根 providers 不得 import swr").not.toMatch(/from\s*['"]swr['"]/);
    expect(src, "根 providers 不得出现 SWRConfig").not.toContain("SWRConfig");
  });

  it("AdminLayoutClient 挂 SWRConfig 且三口径与原根配置一致", () => {
    const src = overlaySource("src/app/admin/AdminLayoutClient.tsx");
    expect(src).toMatch(/import\s*\{\s*SWRConfig\s*\}\s*from\s*['"]swr['"]/);
    expect(src).toContain("<SWRConfig");
    expect(src).toMatch(/provider:\s*\(\)\s*=>\s*new Map\(\)/);
    expect(src).toMatch(/revalidateOnFocus:\s*false/);
    expect(src).toMatch(/revalidateOnReconnect:\s*false/);
  });

  it("全 src 扫描：import 'swr' 只剩 app/admin 子树", () => {
    const srcDir = overlayPath("src");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) {
          const rel = relative(srcDir, p).replaceAll("\\", "/");
          if (rel.startsWith("app/admin/")) continue;
          if (/from\s*['"]swr['"]/.test(readFileSync(p, "utf8"))) offenders.push(rel);
        }
      }
    };
    walk(srcDir);
    expect(offenders, "admin 子树外不得 import swr").toEqual([]);
  });
});
