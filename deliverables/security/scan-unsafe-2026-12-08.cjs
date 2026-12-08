// 只读扫描：对本轮未提交改动（已跟踪 diff 的新增行 + 未跟踪源码全文）检测不安全写法。
// 输出 file:line + 规则名 + 脱敏片段（疑似密钥值一律打码），不修改任何文件。
const fs = require("node:fs");
const path = require("node:path");

const OUT = path.join(process.cwd(), "deliverables", "security");
const PATCH = path.join(OUT, "diff-hunks-2026-12-08.patch");
const UNTRACKED = path.join(OUT, "untracked-sources-2026-12-08.txt");

const RULES = [
  ["EGRESS.bare-fetch", /(?<![A-Za-z0-9_.$])(?:globalThis\.)?fetch\s*\(/],
  ["EGRESS.axios", /\baxios\b/],
  ["EGRESS.http-module", /\b(?:http|https)\.(?:request|get)\s*\(/],
  ["EGRESS.net-connect", /\bnet\.(?:connect|createConnection)\s*\(/],
  ["EGRESS.undici", /\bundici\b/],
  ["EGRESS.redirect-follow", /redirect\s*:\s*["']follow["']/],
  ["HTML.innerHTML", /\.innerHTML\s*=/],
  ["HTML.outerHTML", /\.outerHTML\s*=/],
  ["HTML.insertAdjacent", /insertAdjacentHTML\s*\(/],
  ["HTML.document-write", /document\.write\s*\(/],
  ["HTML.dangerouslySetInnerHTML", /dangerouslySetInnerHTML/],
  ["HTML.srcdoc", /\bsrcdoc\b/],
  ["JS.eval", /(?<![A-Za-z0-9_.$])eval\s*\(/],
  ["JS.new-Function", /new\s+Function\s*\(/],
  ["PROC.child-process", /\bchild_process\b|["']node:child_process["']/],
  ["PROC.execSync", /\bexecSync\s*\(/],
  ["PROC.exec", /(?<![A-Za-z0-9_.$])exec\s*\(/],
  ["PROC.spawn", /\bspawn(?:Sync)?\s*\(/],
  ["PROC.execFile", /\bexecFile(?:Sync)?\s*\(/],
  ["PROC.fork", /\bfork\s*\(/],
  ["PROC.process-binding", /process\.binding\s*\(/],
  ["PROC.vm", /\bvm\.(?:runIn|runInNew|compileFunction)/],
  ["IPC.electron", /\b(?:ipcMain|ipcRenderer|contextBridge|webContents\.send|shell\.openExternal)\b/],
  ["IPC.nodeIntegration", /\bnodeIntegration\b/],
  ["IPC.postMessage-star", /postMessage\s*\([^)]*,\s*["']\*["']/],
  ["SECRET.aws", /AKIA[0-9A-Z]{16}/],
  ["SECRET.private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["SECRET.openai", /sk-[A-Za-z0-9_-]{20,}/],
  ["SECRET.github", /gh[pousr]_[A-Za-z0-9]{20,}/],
  ["SECRET.jwt", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["SECRET.bearer", /Bearer\s+[A-Za-z0-9._-]{20,}/i],
  ["SECRET.assign", /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|credential)\s*[:=]\s*["'][^"']{8,}["']/i],
  ["SECRET.conn-string", /(?:postgres|mysql|mongodb)(?:\+srv)?:\/\/[^:\s]+:[^@\s]+@/i],
  ["SECRET.public-env", /NEXT_PUBLIC_[A-Z0-9_]*(?:SECRET|KEY|TOKEN|PASSWORD)/],
  ["SECRET.console-secret", /console\.(?:log|info|warn|error)\([^)]*(?:token|secret|password|authorization)/i],
  ["PATH.req-to-fs", /readFile(?:Sync)?\s*\([^)]*req\./],
];

const SECRET_RULES = new Set(RULES.filter(([n]) => n.startsWith("SECRET.")).map(([n]) => n));

function redact(line) {
  return line
    .replace(/(sk-|gh[pousr]_)[A-Za-z0-9_-]{6,}/g, "$1***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, "$1***")
    .replace(/([:=]\s*["'])[^"']{6,}(["'])/g, "$1***$2")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, "eyJ***")
    .slice(0, 200);
}

const findings = [];
let scannedAdded = 0;

// 1) diff 新增行
const patch = fs.readFileSync(PATCH, "utf8").split("\n");
let file = null;
let newLine = 0;
for (const raw of patch) {
  if (raw.startsWith("+++ b/")) {
    file = raw.slice(6).trim();
    continue;
  }
  if (raw.startsWith("@@")) {
    const m = /\+(\d+)/.exec(raw);
    newLine = m ? Number(m[1]) : 0;
    continue;
  }
  if (file === null || raw.startsWith("---")) continue;
  if (raw.startsWith("+")) {
    const text = raw.slice(1);
    scannedAdded++;
    for (const [name, re] of RULES) {
      if (re.test(text)) findings.push({ file, line: newLine, rule: name, text: redact(text.trim()) });
    }
    newLine++;
  } else if (raw.startsWith(" ")) {
    newLine++;
  }
}

// 2) 未跟踪源码全文
let cur = null;
let ln = 0;
for (const raw of fs.readFileSync(UNTRACKED, "utf8").split("\n")) {
  const m = /^=== FILE (.+?) \(\d+B\) ===$/.exec(raw);
  if (m) {
    cur = m[1];
    ln = 0;
    continue;
  }
  if (/^=== FILE .* READ-ERR /.test(raw)) continue;
  if (cur === null) continue;
  ln++;
  const text = raw;
  if (!text.trim()) continue;
  for (const [name, re] of RULES) {
    if (re.test(text)) findings.push({ file: cur, line: ln, rule: name, text: redact(text.trim()) });
  }
}

// 汇总：按规则计数 + 明细
const byRule = {};
for (const f of findings) byRule[f.rule] = (byRule[f.rule] || 0) + 1;
console.log(JSON.stringify({ scanned_added_lines: scannedAdded, findings: findings.length, by_rule: byRule }, null, 2));
console.log("\n--- DETAIL ---");
for (const f of findings) console.log(`${f.rule}\t${f.file}:${f.line}\t${f.text}`);
