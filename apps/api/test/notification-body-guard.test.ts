import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * G2/G3 守卫（通知修复 PR1，线126/173 定版）：
 * - G2：emitNotification 调用块内 body 不得是 JSON.stringify(...)——通知体是给人
 *   看的，裸 JSON 曾原样渲染到通知中心/管理员面板（ISSUE-6）。扫描限定
 *   emitNotification({...}) 块内（线173 订正②）：alerts.ts 的 webhook fetch
 *   body 同为 JSON.stringify 但与通知无关，不得误伤。
 * - G3（api 侧）：wanted/backup_due/sync_failed/管理员三类 emit 必须带 link，
 *   否则前端标签无处可点。drama_update 的 link 随 PR2 调序同批（避追剧
 *   215/B 占用 drama-check.task.ts），不在本守卫内。
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCAN_DIRS = ["apps/api/src", "packages/store/src"];

/** 剥注释（保留字符串/模板字面量与换行，行号不漂移），防注释里的示例误伤。 */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1] ?? "";
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i++; }
    } else if (c === "/" && next === "*") {
      out += "  "; i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i++;
      }
      out += "  "; i += 2;
    } else if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      out += c; i++;
      while (i < src.length) {
        out += src[i];
        if (src[i] === "\\") { out += src[i + 1] ?? ""; i += 2; continue; }
        if (src[i] === quote) { i++; break; }
        i++;
      }
    } else {
      out += c; i++;
    }
  }
  return out;
}

interface EmitBlock { file: string; line: number; text: string }

function emitBlocks(): EmitBlock[] {
  const blocks: EmitBlock[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.name.endsWith(".ts")) continue;
      const src = stripComments(readFileSync(path, "utf8"));
      const re = /emitNotification\s*\(\s*\{/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        const open = src.indexOf("{", m.index);
        let depth = 0;
        let end = open;
        for (; end < src.length; end++) {
          if (src[end] === "{") depth++;
          else if (src[end] === "}" && --depth === 0) break;
        }
        blocks.push({
          file: relative(ROOT, path),
          line: src.slice(0, m.index).split("\n").length,
          text: src.slice(open, end + 1),
        });
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(join(ROOT, dir));
  return blocks;
}

const blocks = emitBlocks();

describe("G2 通知 body 不得裸 JSON", () => {
  it("扫描到 emitNotification 调用块（防扫描失效假绿）", () => {
    expect(blocks.length).toBeGreaterThan(10);
  });

  it("emitNotification 块内 body 不得 JSON.stringify(", () => {
    const hits = blocks
      .filter((b) => /\bbody\s*:\s*JSON\.stringify\s*\(/.test(b.text))
      .map((b) => `${b.file}:${b.line}`);
    expect(hits).toEqual([]);
  });
});

describe("G3 通知 link 非空（drama 部分移 PR2）", () => {
  const cases: Array<[string, string]> = [
    ["wanted_site_found", "/site/"],
    ["backup_due", "/me/data"],
    ["retention_completed", "/admin/jobs"],
    ["submission_pending", "/admin/submissions"],
    ["submission_approved", "/site/"],
    ["submission_rejected", "/me/feedback"],
  ];
  it.each(cases)("%s emit 带 link %s", (kind, linkPrefix) => {
    const mine = blocks.filter((b) => b.text.includes(`"${kind}"`));
    expect(mine.length, `${kind} emit 未找到`).toBeGreaterThan(0);
    for (const b of mine) {
      expect(b.text, `${b.file}:${b.line} ${kind} 缺 link`).toMatch(
        new RegExp(`\\blink\\s*:[^\\n]*${linkPrefix.replace(/\//g, "\\/")}`),
      );
    }
  });

  it("job_failed/backup_failed 三元 kind emit 带 link /admin/jobs", () => {
    const mine = blocks.filter((b) => b.text.includes('"backup_failed"') && b.text.includes('"job_failed"'));
    expect(mine.length).toBeGreaterThan(0);
    for (const b of mine) {
      expect(b.text, `${b.file}:${b.line} 管理员失败通知缺 link`).toMatch(/\blink\s*:\s*["']\/admin\/jobs["']/);
    }
  });

  it("sync_failed 两处 emit 分别带 link /favorites 与 /me/watchlist", () => {
    const mine = blocks.filter((b) => b.text.includes('"sync_failed"'));
    expect(mine.length).toBe(2);
    const links = mine.map((b) => b.text.match(/\blink\s*:\s*["']([^"']+)["']/)?.[1] ?? null).sort();
    expect(links).toEqual(["/favorites", "/me/watchlist"]);
  });
});
