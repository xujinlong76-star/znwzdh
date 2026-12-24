import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 品牌词统一守卫（William 2026-12-20 定则：山羊胡/Shanyanghu 不再关联，
 * 只开发 58q8.com）。运行时代码、OG/alt、邮件、种子作者与主页、
 * 扩展、e2e 与脚本中（.github/workflows 因 PAT 无 workflow scope 暂未纳入，UA/注释残留待 deploy key 通道补）不得再出现旧品牌词，一律 58q8。
 * 历史文档（docs/、README、EVIDENCE 等）是史实记录，不在本守卫范围。
 * popularity-data.json 是外部排名证据（某域名自身的 tranco/majestic
 * 记录），不是品牌文案，排除。
 * changelog.json 是生成式历史（禁手改）：旧品牌词只允许出现在
 * 定则日（2026-12-20）之前的 days[].commits[].t 历史标题里（史实
 * 放行）；定则日及以后条目、或文件其他区（releases/stats/summary
 * 等）出现旧词照样判红——结构化日期闸，不是整文件豁免。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const OLD_BRAND = /山羊胡|shanyanghu/i;
const EXCLUDE = new Set([
  "apps/api/src/popularity-data.json",
  // workflow UA 暂未切换（PAT 无 workflow scope），该测试期望与 workflow 同批切换
  "scripts/links-workflows.test.ts",
]);
const SCAN_DIRS = [
  "apps/api/src",
  "apps/web-overlay/src",
  "apps/web-overlay/public",
  "packages/ai/src",
  "packages/core/src",
  "packages/mcp/src",
  "packages/store/src",
  "extension",
  "e2e",
  "scripts",
];
const SCAN_FILES = [".env.example"];
const CHANGELOG_REL = "apps/web-overlay/src/navsphere/content/changelog.json";
/** William 定则日：此前历史标题放行，含当日及以后不放行。 */
const BRAND_CUTOFF = "2026-12-20";

/** 严格 YYYY-MM-DD 且为真实日历日；空/畸形（如 2026-1-5、0000-99-99）一律不合规。 */
function isValidDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= daysInMonth;
}

/**
 * changelog 结构化日期闸：把定则日前 days[].commits[].t 抹掉后，
 * 剩余全文（定则日及以后标题、releases/stats/summary 等其他区）
 * 仍含旧品牌词即违规。日期缺失/格式异常的条目不抹、照样判红
 * （fail-closed）。返回违规标记数组，空数组=放行。
 */
function changelogViolations(data: unknown): string[] {
  const clone: unknown = JSON.parse(JSON.stringify(data ?? null));
  if (clone && typeof clone === "object") {
    const days = (clone as { days?: unknown }).days;
    if (Array.isArray(days)) {
      for (const day of days) {
        if (!day || typeof day !== "object") continue;
        const d = day as { date?: unknown; commits?: unknown };
        // 合规 YYYY-MM-DD 字典序即日期序；非字符串/空/畸形日期不豁免（fail-closed，
        // 防畸形字符串字典序小于定则日被当历史标题抹掉）
        if (!isValidDateString(d.date) || d.date >= BRAND_CUTOFF) continue;
        if (!Array.isArray(d.commits)) continue;
        for (const c of d.commits) {
          if (c && typeof c === "object") (c as { t?: unknown }).t = "";
        }
      }
    }
  }
  return OLD_BRAND.test(JSON.stringify(clone)) ? ["non-exempt"] : [];
}
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|html|svg|yml|yaml|md|css)$/;

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") walk(p, out);
    } else if (TEXT_EXT.test(name)) out.push(p);
  }
}

describe("品牌词统一 58q8", () => {
  it("运行时代码/OG/alt/邮件/扩展无旧品牌词残留", () => {
    const files: string[] = [];
    for (const d of SCAN_DIRS) walk(resolve(ROOT, d), files);
    for (const f of SCAN_FILES) files.push(resolve(ROOT, f));
    const hits: string[] = [];
    for (const f of files) {
      const rel = relative(ROOT, f);
      if (EXCLUDE.has(rel)) continue;
      const text = readFileSync(f, "utf8");
      if (rel === CHANGELOG_REL) {
        // 生成式历史走日期闸；解析失败 fail-closed 判红
        let violations: string[];
        try {
          violations = changelogViolations(JSON.parse(text));
        } catch {
          violations = ["unparseable"];
        }
        if (violations.length > 0) hits.push(`${rel}:1`);
        continue;
      }
      text.split("\n").forEach((line, i) => {
        if (OLD_BRAND.test(line)) hits.push(`${rel}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });

  // 日期闸合成证伪（fixture 不落真实数据）：证明闸真拦得住
  it("日期闸证伪①：定则日后标题含旧品牌词判红", () => {
    const data = { days: [{ date: "2026-12-21", commits: [{ t: "山羊胡新标题" }] }] };
    expect(changelogViolations(data)).not.toEqual([]);
  });

  it("日期闸证伪②：恰定则日标题含旧品牌词判红（闸为 <2026-12-20 放行）", () => {
    const data = { days: [{ date: "2026-12-20", commits: [{ t: "shanyanghu 标题" }] }] };
    expect(changelogViolations(data)).not.toEqual([]);
  });

  it("日期闸证伪③：定则日前标题含旧品牌词放行（史实）", () => {
    const data = { days: [{ date: "2026-12-19", commits: [{ t: "山羊胡旧标题" }] }] };
    expect(changelogViolations(data)).toEqual([]);
  });

  it("日期闸证伪④：旧品牌词在非标题区（releases/stats）判红，日期不豁免", () => {
    const inReleases = {
      days: [{ date: "2026-12-19", commits: [{ t: "山羊胡旧标题" }] }],
      releases: [{ version: "1.0", notes: "山羊胡" }],
    };
    expect(changelogViolations(inReleases)).not.toEqual([]);
    const inStats = { days: [], stats: { label: "shanyanghu" } };
    expect(changelogViolations(inStats)).not.toEqual([]);
    const inSummary = {
      days: [{ date: "2026-12-19", summary: "山羊胡", commits: [{ t: "干净标题" }] }],
    };
    expect(changelogViolations(inSummary)).not.toEqual([]);
  });

  it("日期闸证伪⑤：空/畸形日期+旧品牌词标题判红（格式异常 fail-closed，不借字典序绕闸）", () => {
    for (const date of ["", "2026-1-5", "0000-99-99", "2026-13-01", "2026-02-30", "not-a-date"]) {
      const data = { days: [{ date, commits: [{ t: "山羊胡畸形日期标题" }] }] };
      expect(changelogViolations(data), `date=${JSON.stringify(date)}`).not.toEqual([]);
    }
  });
});
