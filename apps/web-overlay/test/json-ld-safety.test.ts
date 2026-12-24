/**
 * D-05：JSON-LD 输出必须经 jsonLdScript() 转义。
 *
 * 站点标题等用户可控文本会进 FAQ/结构化数据；裸 JSON.stringify 进
 * <script type="application/ld+json"> 时，标题里的 </script> 能闭合
 * 脚本上下文（存储型 XSS）。规范入口是 lib/seo/json-ld.ts 的
 * jsonLdScript()（转义 <>& 与 U+2028/2029）。本守卫全仓扫描
 * ld+json script 输出，逐处断言走 jsonLdScript。
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { jsonLdScript } from "../src/lib/seo/json-ld";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "..", "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("jsonLdScript 转义", () => {
  it("</script> 与行终止符被转义、JSON.parse 可还原", () => {
    const payload = { name: '</script><script>alert(1)</script>  &<>' };
    const out = jsonLdScript(payload);
    expect(out).not.toContain("</script>");
    expect(out).not.toContain("<script>");
    expect(JSON.parse(out)).toEqual(payload);
  });
});

describe("全仓 ld+json 输出只经 jsonLdScript", () => {
  it("每处 application/ld+json 的 dangerouslySetInnerHTML 都调用 jsonLdScript", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const src = readFileSync(file, "utf8");
      let idx = src.indexOf('type="application/ld+json"');
      while (idx >= 0) {
        // 只查真实输出：script 标签的 dangerouslySetInnerHTML 在其后
        // 400 字符内；注释里提到 ld+json 的文字不算输出。
        const window = src.slice(idx, idx + 400);
        if (window.includes("dangerouslySetInnerHTML") && !window.includes("jsonLdScript(")) {
          offenders.push(file.slice(SRC.length + 1));
        }
        idx = src.indexOf('type="application/ld+json"', idx + 1);
      }
    }
    expect(offenders).toEqual([]);
  });
});
