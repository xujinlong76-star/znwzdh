/**
 * JUnit 用例解析（test-telemetry 与 flaky-summary 共享的唯一口径）。
 *
 * 为什么共享（P0-34-A Agent 5，2026-12-17）：此前两处各写一套——
 * test-telemetry 只认 vitest 风格的 `<flakyFailure>`（Playwright junit
 * 根本不写这个节点），flaky-summary 认附件痕迹。结果 CI 四分片各有
 * 1 条 flaky，遥测却打印「0 靠重试通过 ✅」。识别口径只能有一份。
 *
 * Playwright flaky 的真实形态（CI run 49179947466 junit-e2e-2 实证）：
 * retries 转绿的 testcase 无 failure/error/skipped 子节点，但
 * system-out 里带首跑失败附件（test-failed-N.png / -retryN/trace.zip）。
 * vitest 的 flaky 形态是 `<flakyFailure>` / `<flakyError>` 子节点。
 * 两种都认；真失败（有 failure/error）永远不算 flaky。
 */

/** playwright.config.ts 的 project 名（附件目录后缀靠它识别 project） */
export const PLAYWRIGHT_PROJECTS = ["desktop-chrome", "desktop-chromium", "mobile-narrow", "mobile-touch"];

/** XML 实体解码（&amp; 最后解，避免二次解码） */
export function decodeEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function safeCodePoint(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function parseAttrs(text) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    out[m[1]] = decodeEntities(m[2] ?? m[3] ?? "");
  }
  return out;
}

/** 附件路径 → project：目录名以 -<project> 或 -<project>-retryN 结尾 */
export function projectOfAttachment(path) {
  const dir = String(path).split("/").slice(0, -1).join("/");
  for (const project of PLAYWRIGHT_PROJECTS) {
    if (dir.endsWith(`-${project}`) || new RegExp(`-${project}-retry\\d+$`).test(dir)) return project;
  }
  return null;
}

/**
 * 解析一份 JUnit，返回全部 testcase。
 * @returns {{classname:string,name:string,id:string,timeMs:number,
 *   status:"passed"|"failed"|"skipped"|"flaky",retries:number,
 *   tracePaths:string[],attachments:string[],project:string|null}[]}
 */
export function parseJUnitCases(xml) {
  const text = String(xml).replace(/\r\n?/g, "\n");
  const cases = [];
  for (const m of text.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[2] ?? "";
    const a = parseAttrs(m[1]);
    const classname = a.classname ?? "";
    const name = a.name ?? "(未命名)";
    const attachments = [...body.matchAll(/\[\[ATTACHMENT\|([^\]]+)\]\]/g)].map((x) => x[1].trim());
    const tracePaths = attachments.filter((p) => /(^|\/)trace\.zip$/.test(p));
    const retryNums = attachments
      .map((p) => p.match(/-retry(\d+)\//)?.[1])
      .filter(Boolean)
      .map(Number);
    const flakyNodes = (body.match(/<flaky(?:Failure|Error)\b/g) ?? []).length;
    const failed = /<(failure|error)\b/.test(body);
    const skipped = /<skipped\b/.test(body);
    // 首跑失败附件是 Playwright 转绿的唯一痕迹；flakyFailure 是 vitest 的
    const flakyMark = flakyNodes > 0 || /test-failed-\d+\.png|-retry\d+\//.test(body);
    const status = failed ? "failed" : skipped ? "skipped" : flakyMark ? "flaky" : "passed";
    cases.push({
      classname,
      name,
      id: classname ? `${classname} › ${name}` : name,
      timeMs: Math.round(Number(a.time ?? 0) * 1000),
      status,
      retries: Math.max(flakyNodes, retryNums.length ? Math.max(...retryNums) : 0, status === "flaky" ? 1 : 0),
      tracePaths,
      attachments,
      project: attachments.map(projectOfAttachment).find(Boolean) ?? null,
    });
  }
  return cases;
}

/** 只取 flaky（retries 转绿）用例 */
export function parseFlakyCases(xml) {
  return parseJUnitCases(xml).filter((c) => c.status === "flaky");
}

/** Markdown 表格单元格转义：反斜杠、竖线、换行（用例名常带 | 与反引号） */
export function escapeMarkdownCell(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .replace(/\r?\n/g, " ");
}

/** GitHub workflow command 数据转义（::warning:: 正文里的 %/CR/LF） */
export function escapeWorkflowCommandData(value) {
  return String(value ?? "")
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}
