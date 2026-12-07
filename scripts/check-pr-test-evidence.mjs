#!/usr/bin/env node
/**
 * PR 正文测试证据检查：把 `.github/pull_request_template.md` 的「测试证据」一节落成机器可判。
 *
 * 为什么需要它（F13）：模板要求每个 PR 贴测试证据，但 2026-12-07 扫描时打开的人类 PR
 * #382/#385/#387/#463 均未按模板填写（无复选框、无「测试证据」段）；分支保护 0 审批、
 * 不要求 code owner，文档要求与强制执行完全脱节。本脚本是「不锁死合并」的轻量强制：
 * 只在 PR 上下文里判，本地 / main 推送时跳过（exit 0）。
 *
 * 正文来源（按优先级）：
 *   1. `NAVHUB_PR_BODY`（直接给正文文本；自测与 CI 覆盖用）
 *   2. `NAVHUB_PR_BODY_FILE`（正文文件路径；自测用）
 *   3. `GITHUB_EVENT_PATH`（CI 的 pull_request 事件 JSON，取 `.pull_request.body`）
 * 三者皆无 → 非 PR 上下文，跳过（exit 0）。
 *
 * 判据（只对「测试证据」一节，三条缺一不可）：
 *   1. 正文含 `## 测试证据` 一节；
 *   2. 该节内至少一个已勾选框 `- [x]`（模板的 4 个复选框至少勾 1 个）；
 *   3. 该节内有一个围栏代码块，内容除模板占位行
 *      `（贴 3–10 行关键输出，不要贴整段日志）` 外仍有 ≥20 个非空白字符。
 * 退出码：0 通过（含跳过）；1 正文缺测试证据；2 事件文件读不了/JSON 非法。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = "[pr-test-evidence] ";
const SECTION_HEADING = "## 测试证据";
const PLACEHOLDER = "（贴 3–10 行关键输出，不要贴整段日志）";
const MIN_EVIDENCE_CHARS = 20;

function readBodyFromEvent(eventPath) {
  if (!existsSync(eventPath)) return { error: `事件文件不存在：${eventPath}` };
  let json;
  try {
    json = JSON.parse(readFileSync(eventPath, "utf8"));
  } catch (err) {
    return { error: `事件文件 JSON 非法：${eventPath}（${err.message}）` };
  }
  const body = json?.pull_request?.body;
  if (typeof body !== "string") return { skip: true };
  return { body };
}

/** 取「测试证据」一节（到下一节 `## ` 或文末为止）；无此节返回 null。 */
function testEvidenceSection(body) {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === SECTION_HEADING);
  if (start === -1) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i].trim())) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

function main() {
  let body;
  if (process.env.NAVHUB_PR_BODY !== undefined) {
    body = process.env.NAVHUB_PR_BODY;
  } else if (process.env.NAVHUB_PR_BODY_FILE) {
    const f = resolve(ROOT, process.env.NAVHUB_PR_BODY_FILE);
    if (!existsSync(f)) {
      console.error(`${P}正文文件不存在：${f}`);
      process.exit(2);
    }
    body = readFileSync(f, "utf8");
  } else if (process.env.GITHUB_EVENT_PATH) {
    const r = readBodyFromEvent(process.env.GITHUB_EVENT_PATH);
    if (r.error) {
      console.error(`${P}${r.error}`);
      process.exit(2);
    }
    if (r.skip) {
      console.log(`${P}非 PR 事件（无 pull_request.body），跳过`);
      process.exit(0);
    }
    body = r.body;
  } else {
    console.log(`${P}非 PR 上下文（无 NAVHUB_PR_BODY / GITHUB_EVENT_PATH），跳过`);
    process.exit(0);
  }

  const failures = [];
  const section = testEvidenceSection(body);
  if (section === null) {
    failures.push("正文缺「## 测试证据」一节（见 .github/pull_request_template.md）");
  } else {
    const checked = section.split(/\r?\n/).filter((l) => /^\s*-\s*\[x\]/i.test(l)).length;
    if (checked === 0) failures.push("「测试证据」一节无已勾选框：4 个复选框至少勾 1 个");
    const fence = section.match(/```[^\n]*\n([\s\S]*?)```/);
    const content = (fence?.[1] ?? "")
      .split(/\r?\n/)
      .filter((l) => l.trim() !== PLACEHOLDER)
      .join("\n")
      .replace(/\s/g, "");
    if (!fence) {
      failures.push("「测试证据」一节无围栏代码块：请把关键输出贴进 ``` 代码块");
    } else if (content.length < MIN_EVIDENCE_CHARS) {
      failures.push(`围栏代码块实测内容仅 ${content.length} 字符（需 ≥${MIN_EVIDENCE_CHARS}）：不要只留模板占位行`);
    }
  }
  if (failures.length > 0) {
    for (const f of failures) console.error(`${P}❌ ${f}`);
    process.exit(1);
  }
  console.log(`${P}✅ PR 正文含测试证据`);
  process.exit(0);
}

main();
