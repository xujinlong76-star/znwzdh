// 只读扫描：对 .tmp-* 文件做敏感模式检测，只输出 文件名+命中模式类型，不输出内容。
// 大文件分块扫描（16MB/块，块间重叠 1KB 防跨块截断）。
const fs = require("node:fs");
const path = require("node:path");

const ROOT = process.cwd();
const PATTERN_SETS = [
  ["AWS/云密钥", /AKIA[0-9A-Z]{16}/],
  ["私钥块", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["OpenAI 风格密钥", /sk-[A-Za-z0-9_-]{20,}/],
  ["GitHub token", /gh[pousr]_[A-Za-z0-9]{20,}/],
  ["JWT", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["Bearer 头", /Bearer\s+[A-Za-z0-9._-]{20,}/i],
  ["口令字段赋值", /(password|passwd|secret|api[_-]?key|token|credential)\s*[:=]\s*['"][^'"]{8,}['"]/i],
  ["连接串凭据", /(postgres|mysql|mongodb)(?:\+srv)?:\/\/[^:\s]+:[^@\s]+@/i],
  ["内网/元数据地址", /(169\.254\.169\.254|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})/],
  ["env 全量回显", /NODE_ENV|DATABASE_URL|JWT_SECRET|NAVHUB_[A-Z_]+=/],
];

const CHUNK = 16 * 1024 * 1024;
const OVERLAP = 1024;

const files = fs.readdirSync(ROOT).filter((f) => f.startsWith(".tmp-")).sort();
for (const f of files) {
  const abs = path.join(ROOT, f);
  const st = fs.statSync(abs);
  const hits = new Set();
  if (st.size === 0) {
    console.log(f + "\t0B\tEMPTY");
    continue;
  }
  const fd = fs.openSync(abs, "r");
  try {
    let offset = 0;
    let prevTail = "";
    while (offset < st.size) {
      const len = Math.min(CHUNK, st.size - offset);
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, offset);
      if (n === 0) break;
      const text = prevTail + buf.slice(0, n).toString("utf8");
      for (const [name, re] of PATTERN_SETS) {
        re.lastIndex = 0;
        if (re.test(text)) hits.add(name);
      }
      prevTail = n > OVERLAP ? text.slice(-OVERLAP) : "";
      offset += Math.max(n - OVERLAP, 1);
    }
  } finally {
    fs.closeSync(fd);
  }
  console.log(f + "\t" + st.size + "B\t" + (hits.size ? [...hits].join("|") : "NO-MATCH"));
}
