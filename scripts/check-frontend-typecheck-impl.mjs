import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".");
const WEB = join(ROOT, "apps", "web");
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");
const argv = process.argv.slice(2);
const P = "[frontend-typecheck] ";

const maxArg = argv.find((a) => a.startsWith("--max="));
const maxErrors = maxArg ? Number(maxArg.slice(6)) : 0;
if (!Number.isFinite(maxErrors) || maxErrors < 0) {
  console.error(P + "--max 需要一个 >=0 的数字");
  process.exit(2);
}

const runners = [
  { label: "repo", tsc: TSC },
  { label: "pnpm-store", tsc: join(ROOT, "node_modules", ".pnpm", "typescript@5.9.3", "node_modules", "typescript", "bin", "tsc") },
];
const picked = runners.find((r) => existsSync(r.tsc));
if (!picked) {
  console.error(P + "找不到 tsc，尝试过：" + runners.map((r) => r.tsc).join(", "));
  process.exit(2);
}
if (!existsSync(join(WEB, "tsconfig.json"))) {
  console.error(P + "找不到 apps/web/tsconfig.json");
  process.exit(2);
}

let raw = "";
let exitCode = 0;
try {
  raw = execFileSync(process.execPath, [picked.tsc, "--noEmit", "-p", join(WEB, "tsconfig.json")], {
    cwd: WEB,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (err) {
  raw = String(err.stdout ?? "") + String(err.stderr ?? "");
  exitCode = typeof err.status === "number" ? err.status : 1;
}

const errorLines = raw
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => /error TS\d+/.test(l));

const count = errorLines.length;

if (argv.includes("--list") || count > maxErrors) {
  for (const line of errorLines) console.error(P + line);
}
if (count > maxErrors) {
  console.error(P + "❌ 前端类型错误 " + count + " 个，超过阈值 " + maxErrors);
  process.exit(1);
}
console.log(P + "✅ 前端 tsc 通过：错误 " + count + " 个（阈值 " + maxErrors + "，tsc=" + picked.label + "）");
if (exitCode !== 0 && count === 0) {
  console.error(P + "⚠️ tsc 退出码非 0 但没解析到 error TS 行，可能输出格式变了");
  console.error(raw.slice(0, 2000));
  process.exit(2);
}
process.exit(0);
