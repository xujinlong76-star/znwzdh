// Scan the current uncommitted diff + untracked source files for dangerous patterns.
// No child_process: the patch and file list are dumped beforehand by git via pwsh.
// Focus: naked fetch, innerHTML-family, secret/key leakage, SSRF-prone constructs.
// Usage: node deliverables/security/scan-current-2026-12-08.cjs [patchFile] [fileList]
const fs = require('node:fs');

const PATCH = process.argv[2] || 'deliverables/security/diff-current-2026-12-08.patch';
const LIST = process.argv[3] || 'deliverables/security/untracked-src-2026-12-08.txt';

// 1. Added lines from the tracked-file diff
const addedLines = [];
let curFile = '';
for (const line of fs.readFileSync(PATCH, 'utf8').split('\n')) {
  const m = /^\+\+\+\s+b\/(.+)$/.exec(line);
  if (m) { curFile = m[1]; continue; }
  if (/^\+[^+]/.test(line) && curFile) addedLines.push({ file: curFile, line: line });
}

// 2. Whole contents of untracked source files
const untrackedFiles = fs.readFileSync(LIST, 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
  .filter(f => /\.(ts|tsx|js|mjs|cjs)$/.test(f));
const untrackedLines = [];
for (const f of untrackedFiles) {
  let content;
  try { content = fs.readFileSync(f, 'utf8'); } catch (e) { continue; }
  content.split('\n').forEach((l, i) => untrackedLines.push({ file: `${f}:${i + 1}`, line: l }));
}

// 3. Patterns
const patterns = [
  ['innerHTML family', /\.innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML|document\.write\(|dangerouslySetInnerHTML|srcdoc\s*=/],
  ['eval / new Function', /\beval\(|\bnew\s+Function\(/],
  ['redirect:follow', /redirect\s*:\s*["']follow/],
  ['sk- secret', /sk-[A-Za-z0-9]{16,}/],
  ['gh token', /gh[pousr]_[A-Za-z0-9]{20,}/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS AKIA', /AKIA[0-9A-Z]{16}/],
  ['inline JWT', /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['raw socket/request', /https?\.request\(|net\.connect\(|createConnection\(/],
  ['child_process / exec', /child_process|\bexecFile\b|\.spawn\(|\.exec\(|\.fork\(/],
  ['secret echoed to log', /console\.(log|error|info|warn)\([^)]*(token|password|secret|cookie|api_?key|authorization|session)/i],
  ['process.env read', /process\.env\.[A-Z0-9_]+/],
];

console.log(`patch=${PATCH}  addedLines=${addedLines.length}`);
console.log(`untrackedSources=${untrackedFiles.length}  untrackedLines=${untrackedLines.length}\n`);

const report = [];
for (const [name, re] of patterns) {
  const hits = [];
  for (const h of addedLines) if (re.test(h.line)) hits.push({ src: 'diff:' + h.file, line: h.line.trim() });
  for (const h of untrackedLines) if (re.test(h.line)) hits.push({ src: 'untracked:' + h.file, line: h.line.trim() });
  report.push(`\n## ${name}  (${hits.length})`);
  hits.forEach(h => report.push(`   ${h.src} | ${h.line.slice(0, 160)}`));
}
console.log(report.join('\n'));

console.log('\n\n=== fetch() call sites in changed/untracked code (SSRF review) ===');
const fetchHits = [];
for (const h of addedLines) if (/fetch\s*\(/.test(h.line)) fetchHits.push({ src: 'diff:' + h.file, line: h.line.trim() });
for (const h of untrackedLines) if (/\bfetch\s*\(/.test(h.line)) fetchHits.push({ src: 'untracked:' + h.file, line: h.line.trim() });
fetchHits.slice(0, 80).forEach(h => console.log(`   ${h.src} | ${h.line.slice(0, 160)}`));
console.log(`   (total fetch occurrences: ${fetchHits.length})`);
