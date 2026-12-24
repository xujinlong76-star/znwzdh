#!/usr/bin/env node
/**
 * 发布前检查（docs/RELEASE.md §3）：版本、CHANGELOG、发布说明、迁移清单、
 * 生成物漂移。任一失败退出码 1。只检查、不打 Tag、不部署、不改文件。
 *
 * 用法：
 *   node scripts/release-check.mjs [--json] [--build] [--skip-generated]
 *   --build           额外跑 pnpm build（慢，发布机上跑）
 *   --skip-generated  跳过三项生成物 --check（离线快速核对时用，发布时不许跳）
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** 合法 SemVer 判定（纯函数，供测试） */
export function isSemver(v) {
  return typeof v === "string" && SEMVER.test(v);
}

/** CHANGELOG 是否含 [未发布] 节与指定版本节（纯函数，供测试） */
export function changelogSections(text, version) {
  return {
    unreleased: /^##\s*\[未发布\]/m.test(text),
    version: new RegExp(`^##\\s*\\[${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "m").test(text),
  };
}

function check(name, ok, detail) {
  return { name, ok: Boolean(ok), detail };
}

export function runChecks({ skipGenerated = false, build = false } = {}) {
  const results = [];
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const version = pkg.version;
  results.push(check("version-semver", isSemver(version), `package.json version=${version}`));

  const changelogPath = path.join(ROOT, "CHANGELOG.md");
  const sections = existsSync(changelogPath)
    ? changelogSections(readFileSync(changelogPath, "utf8"), String(version))
    : { unreleased: false, version: false };
  results.push(check("changelog-unreleased", sections.unreleased, "CHANGELOG.md 含 [未发布] 节"));
  results.push(check("changelog-version", sections.version, `CHANGELOG.md 含 [${version}] 节`));

  results.push(check("release-doc", existsSync(path.join(ROOT, "docs/RELEASE.md")), "docs/RELEASE.md 存在"));
  const notes = `docs/releases/v${version}-draft.md`;
  const notesFinal = `docs/releases/v${version}.md`;
  results.push(
    check("release-notes", existsSync(path.join(ROOT, notes)) || existsSync(path.join(ROOT, notesFinal)), `${notes}（或正式版）存在`),
  );

  // 迁移清单：部署即自动执行的迁移必须在发布时逐项过目，删表类先有数据处置拍板。
  const migDir = path.join(ROOT, "packages/store/src/migrations");
  const migrations = existsSync(migDir)
    ? readdirSync(migDir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).sort()
    : [];
  results.push(
    check(
      "migration-manifest",
      migrations.length > 0,
      `packages/store/src/migrations 共 ${migrations.length} 个迁移文件；最新：${migrations.slice(-3).join(", ") || "无"}（删表类迁移部署前须有数据处置拍板）`,
    ),
  );

  if (!skipGenerated) {
    for (const gen of ["gen-file-index.mjs", "gen-docs-index.mjs", "gen-docs-metrics.mjs"]) {
      const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", gen), "--check"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      results.push(check(`generated:${gen}`, r.status === 0, (r.stdout || r.stderr || "").trim().split("\n").pop() ?? ""));
    }
  }

  if (build) {
    const r = spawnSync("pnpm", ["build"], { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32" });
    results.push(check("build", r.status === 0, `pnpm build exit=${r.status}`));
  }

  return { version, ok: results.every((r) => r.ok), results };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !["--json", "--build", "--skip-generated", "--help", "-h"].includes(a));
  if (unknown.length || args.includes("--help") || args.includes("-h")) {
    console.log("用法: node scripts/release-check.mjs [--json] [--build] [--skip-generated]");
    process.exit(unknown.length ? 2 : 0);
  }
  const report = runChecks({ skipGenerated: args.includes("--skip-generated"), build: args.includes("--build") });
  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const r of report.results) console.log(`${r.ok ? "✅" : "❌"} ${r.name} — ${r.detail}`);
    console.log(report.ok ? `[release-check] v${report.version} 发布检查通过` : "[release-check] 发布检查未通过，不许带病发布");
  }
  process.exit(report.ok ? 0 : 1);
}
