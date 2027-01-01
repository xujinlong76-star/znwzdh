import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 内容 JSON 的**严格**合法性守卫。
 *
 * 为什么 `JSON.parse` 不够：JSON 规范允许字符串里出现孤立代理码位
 * （`"\ud83d"` 单独一个高位代理），`JSON.parse` 会照收不误。但 Turbopack
 * 读 JSON 走的是 Rust 侧的 serde，**serde 拒绝孤立代理**，报：
 *
 *     Error: Unable to make a module from invalid JSON
 *     unexpected end of hex escape at line 69341 column 105
 *
 * 于是出现最糟的组合：所有 JS 测试全绿、`JSON.parse` 也 OK，**只有 `next build` 红**，
 * 而且报错指向一个看起来完全正常的字符串。
 *
 * 真实案例（2026-10-28）：一条视频描述末尾的 emoji 被截断，只剩 `\ud83d`，
 * 构建直接失败。这类损坏通常来自「写入被截断」（磁盘满 / 生成到一半中断），
 * 不会有人手写出来，所以必须由机器守。
 *
 * 判据（两条都要）：转义层面 `\uXXXX` 必须 4 位且代理成对；字符层面不得有孤儿代理。
 */
/**
 * 内容目录按**测试文件自身位置**解析，不依赖 cwd。
 *
 * vitest 从仓库根启动（配置在根），`process.cwd()` 是仓库根而不是 apps/web；
 * 而本文件在两个位置各有一份（overlay 源 / vendored 副本），
 * 它们到 `src/navsphere/content` 的相对路径恰好都是 `../src/navsphere/content`。
 */
const CONTENT_DIR_CANDIDATES = [
  fileURLToPath(new URL("../src/navsphere/content", import.meta.url)),
  join(process.cwd(), "apps", "web", "src", "navsphere", "content"),
  join(process.cwd(), "apps", "web-overlay", "src", "navsphere", "content"),
];

function resolveContentDir(): string {
  for (const dir of CONTENT_DIR_CANDIDATES) {
    try {
      readdirSync(dir);
      return dir;
    } catch {
      /* 换下一个候选 */
    }
  }
  throw new Error("找不到 navsphere/content 目录，候选：" + CONTENT_DIR_CANDIDATES.join(", "));
}

interface Problem {
  kind: string;
  line: number;
  sample: string;
}

/** 扫描一段文本里的非法转义与孤儿代理 */
export function findJsonUnicodeProblems(text: string): Problem[] {
  const problems: Problem[] = [];
  const lineOf = (idx: number) => text.slice(0, idx).split("\n").length;

  // 1) 转义层面：按 JSON 转义语义逐个消费，不能用裸正则找 \\u。
  // 文本里字面的「\\\\u」（转义反斜杠 + 字母 u，如更新日志条目写
  // 「\\u 转义还原字面中文」）是合法 JSON、serde 也接受；裸正则会把
  // 第二个反斜杠误判成短转义（2026-12-23 changelog.json 实测误报，
  // CI 基线红）。逐个消费：非 u 的转义（\\\\ \\" \\/ 等）整对跳过，
  // 只有真 \\u 才校验 4 位与代理配对；转义反斜杠后跟真 \\uXXXX
  // （\\\\\\uXXXX 形态）仍会被校验，守卫强度不降。
  const HEX4 = /^[0-9a-fA-F]{4}$/;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "\\") continue;
    if (text[i + 1] !== "u") {
      i++; // 整对跳过这个转义的第二个字符
      continue;
    }
    const hex = text.slice(i + 2, i + 6);
    if (!HEX4.test(hex)) {
      const shortHex = /^[0-9a-fA-F]*/.exec(text.slice(i + 2))?.[0] ?? "";
      problems.push({
        kind: "短转义",
        line: lineOf(i),
        sample: JSON.stringify(text.slice(i, i + 2 + shortHex.length)),
      });
      i += 1 + shortHex.length;
      continue;
    }
    const cp = parseInt(hex, 16);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      // 高位代理必须紧跟一个 \\uDC00–\\uDFFF
      const lowHex = text.slice(i + 8, i + 12);
      const low =
        text.slice(i + 6, i + 8) === "\\" + "u" && HEX4.test(lowHex)
          ? parseInt(lowHex, 16)
          : Number.NaN;
      if (!(low >= 0xdc00 && low <= 0xdfff)) {
        problems.push({
          kind: "孤立高位代理",
          line: lineOf(i),
          sample: JSON.stringify(text.slice(i, i + 6)),
        });
      } else {
        i += 11; // 配对的低位一并消费，不再单独判孤立低位
        continue;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      problems.push({
        kind: "孤立低位代理",
        line: lineOf(i),
        sample: JSON.stringify(text.slice(i, i + 6)),
      });
    }
    i += 5;
  }

  // 2) 字符层面（文件里直接存了未配对代理字符的情形）
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const isHigh = c >= 0xd800 && c <= 0xdbff;
    const isLow = c >= 0xdc00 && c <= 0xdfff;
    if (isHigh) {
      const n = text.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) {
        problems.push({ kind: "孤儿高位代理字符", line: lineOf(i), sample: "U+" + c.toString(16) });
      }
    } else if (isLow) {
      const p = text.charCodeAt(i - 1);
      if (!(p >= 0xd800 && p <= 0xdbff)) {
        problems.push({ kind: "孤儿低位代理字符", line: lineOf(i), sample: "U+" + c.toString(16) });
      }
    }
  }

  return problems;
}

describe("内容 JSON 必须能被严格解析器接受", () => {
  const dir = resolveContentDir();
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

  it("目录里确实有内容文件（防空跑）", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`${file}：无孤立代理转义，且 JSON.parse 通过`, () => {
      const text = readFileSync(join(dir, file), "utf8");
      const problems = findJsonUnicodeProblems(text);
      expect(
        problems,
        `${file} 存在 ${problems.length} 处会让 next build 失败的孤立代理：` +
          problems
            .slice(0, 5)
            .map((p) => `L${p.line} ${p.kind} ${p.sample}`)
            .join("; ") +
          " —— JSON.parse 能过，但 Turbopack 的 serde 会拒绝（unexpected end of hex escape）",
      ).toEqual([]);

      expect(() => JSON.parse(text), `${file} 不是合法 JSON`).not.toThrow();
    });
  }
});

describe("findJsonUnicodeProblems 转义语义（防 \\\\u 误报）", () => {
  it("字面 \\\\u（转义反斜杠 + u）是合法 JSON，不判短转义", () => {
    // JSON 文本："\\\\u 转义还原字面中文"（changelog.json 真实条目形态）
    expect(findJsonUnicodeProblems('"\\\\u 转义还原字面中文"')).toEqual([]);
  });

  it("真 \\u 短转义仍拦截", () => {
    const problems = findJsonUnicodeProblems('"\\u12"');
    expect(problems.map((p) => p.kind)).toEqual(["短转义"]);
  });

  it("孤立高位 / 低位代理仍拦截，配对放行", () => {
    expect(findJsonUnicodeProblems('"\\ud83d"').map((p) => p.kind)).toEqual([
      "孤立高位代理",
    ]);
    expect(findJsonUnicodeProblems('"\\udc00"').map((p) => p.kind)).toEqual([
      "孤立低位代理",
    ]);
    expect(findJsonUnicodeProblems('"\\ud83d\\ude00"')).toEqual([]);
  });

  it("转义反斜杠后跟真孤立代理仍拦截（不被 \\\\ 跳过逻辑吞掉）", () => {
    // JSON 文本："\\\\\\ud83d" = 字面反斜杠 + 孤立高位代理转义
    expect(findJsonUnicodeProblems('"\\\\\\ud83d"').map((p) => p.kind)).toEqual([
      "孤立高位代理",
    ]);
  });
});

/**
 * 混合内容：内容库里的可加载资源不得写死 `http://`。
 *
 * 页面在 HTTPS 下渲染时，`<img src="http://...">` 会被浏览器自动升级并打警告
 * （Mixed Content），升级失败就是一张裂图。`videos.json` 全部是 B 站内容，
 * 封面与播放页都支持 https，没有任何理由留 http。
 *
 * 注意边界：**只校验 icon / href 这类会被当作 URL 加载的字段**，
 * 不校验 description —— 描述里出现 `http://` 是引用文本，不会发起请求。
 * 真出现过这个误判：把 29 处描述里的链接当成混合内容来源，白查一轮。
 */
describe("内容库不得写死 http:// 资源", () => {
  const dir = resolveContentDir();

  it("videos.json 的 icon / href 全部使用 https", () => {
    const raw = JSON.parse(readFileSync(join(dir, "videos.json"), "utf8")) as {
      navigationItems?: Array<{
        items?: Array<{ id?: string; icon?: string; href?: string }>;
        subCategories?: Array<{ items?: Array<{ id?: string; icon?: string; href?: string }> }>;
      }>;
    };

    const offenders: string[] = [];
    let checked = 0;
    for (const cat of raw.navigationItems ?? []) {
      const groups = [cat.items ?? [], ...(cat.subCategories ?? []).map((s) => s.items ?? [])];
      for (const items of groups) {
        for (const item of items) {
          checked++;
          for (const field of ["icon", "href"] as const) {
            const value = item[field];
            if (typeof value === "string" && value.startsWith("http://")) {
              offenders.push(`${item.id ?? "(no id)"}.${field} = ${value.slice(0, 60)}`);
            }
          }
        }
      }
    }

    expect(checked, "没扫到条目，守卫空跑").toBeGreaterThan(0);
    expect(offenders, "这些字段在 HTTPS 页面下会触发 Mixed Content：\n" + offenders.slice(0, 10).join("\n")).toEqual([]);
  });
});
