#!/usr/bin/env node
/**
 * 依赖边界门禁：把「谁能 import 谁」从口头约定变成可执行规则。
 *
 * 为什么需要（2026-10-27 真实事故）：`apps/web-overlay/src/lib/health-panel-state.ts`
 * 直接 `export … from "@navhub/core"`。overlay 是 vendored 底座的源真相，
 * 生产镜像只拷贝它、不带 packages/*，于是 tsc / next build / 镜像构建三处同时
 * TS2307。这类越界在本地可能「碰巧能解析」（根 node_modules 有链接），
 * 只有在干净检出或镜像里才炸——正是最该用静态规则挡住的一类。
 *
 * 规则表刻意写得像数据而不是代码：新增一条边界只加一行，评审时看得见。
 * 例外只有一种：测试目录（`**​/test/**`）允许跨包读源码——测试跑在仓库里，
 * 不在镜像里，越界不会造成运行时问题。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { extractSpecifiers, normalizePath, resolveSpecifier } from "./lib/source-refs.mjs";

const ROOT = process.cwd();
const AS_JSON = process.argv.includes("--json");
const SOURCE_RE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;

/**
 * 规则表。`from` 是路径前缀；`deny` 里：
 *   package —— 说明符以该前缀开头（包名）
 *   path    —— 解析后的仓库相对路径以该前缀开头
 */
const RULES = [
  {
    id: "vendored-no-workspace-pkg",
    from: "apps/web-overlay/src/",
    deny: [{ kind: "package", value: "@navhub/", reason: "vendored 底座不能依赖 workspace 包（生产镜像只含 overlay）" }],
  },
  {
    id: "no-reverse-dependency",
    from: "packages/",
    deny: [
      { kind: "path", value: "apps/", reason: "packages 不得反向依赖 apps（分层单向）" },
      { kind: "package", value: "@navhub/api", reason: "packages 禁止隐式依赖应用层 @navhub/api" },
    ],
  },
  {
    id: "api-no-frontend",
    from: "apps/api/",
    deny: [
      { kind: "path", value: "apps/web-overlay/", reason: "后端不得依赖前端源码" },
      { kind: "path", value: "apps/web/", reason: "后端不得依赖前端源码" },
    ],
  },
  {
    id: "core-zero-io",
    from: "packages/core/src/",
    deny: [
      {
        kind: "package",
        value: "node:fs",
        reason:
          "core 的定位是「纯算法与领域契约，零 IO」：落盘必须走注入的 AtomicFileStore（packages/core/src/file-store.ts），" +
          "宿主实现在 apps/api/src/fs-file-store.ts。直接 import node:fs 会让 core 无法在浏览器/Edge 侧复用。",
      },
      {
        kind: "package",
        value: "node:path",
        reason: "路径拼接属于宿主职责；core 只处理纯数据",
      },
    ],
  },
  {
    id: "scripts-no-app-src",
    from: "scripts/",
    deny: [{ kind: "path", value: "apps/web-overlay/src/", reason: "脚本只应消费公开入口，不直接抓前端内部模块" }],
  },
];

/**
 * 显式例外：每条都必须写清理由、到期日（expires）与责任方（owner），
 * 并在运行输出里回显。例外是「评审时看得见的技术债」，不是「规则可以绕过」；
 * 过期例外自动失效（ARCH-09，2026-12-14 补齐剩余三条的到期日）——
 * 到期未收口时门禁判红，逼责任方续期评审或真正收口，不许无限期挂账。
 * 测试可用 NAVHUB_BOUNDARIES_TODAY=YYYY-MM-DD 注入日期回放过期形态。
 */
const EXCEPTIONS = [
  {
    file: "scripts/seo-scale-bench.mts",
    rule: "scripts-no-app-src",
    spec: "../apps/web-overlay/src/lib/seo/thresholds.ts",
    reason: "压测必须与线上用同一组 SEO 阈值，否则量出来的规模没有意义；阈值模块是纯常量，无运行时依赖",
    expires: "2027-06-30",
    owner: "架构债线（阈值迁入 core 后删除本例外）",
  },
  // 国考回流卡核对脚本两条例外已于 2026-12-11 随考试专区删除一并移除
  // （verify-guokao-return-card-*.mts 与 exam-calendar.ts 均已删除）。
  {
    file: "scripts/check-hub-id.mjs",
    rule: "scripts-no-app-src",
    spec: "../apps/web-overlay/src/lib/wayback-resolver.ts",
    reason: "hubId 校验的 URL 归一化必须与前端同源（脚本头部明确「不另写一套」防两套归一化漂移）；wayback-resolver 是纯函数模块，无运行时依赖",
    expires: "2027-06-30",
    owner: "架构债线（wayback-resolver 迁入 core 镜像后删除本例外）",
  },
  // SSRF 三处实现一致性回归测试（SEC-04/05/10/11，#473）：必须直接 import 三处
  // 实现（packages/ai、apps/web-overlay、apps/api）做比对，否则测不到漂移；
  // 测试文件，不进生产运行时。登记于 R-06 门禁接线时（此前 boundaries 未进 CI）。
  {
    file: "scripts/ssrf-consistency.test.mjs",
    rule: "scripts-no-app-src",
    spec: "../apps/web-overlay/src/lib/ssrf-guard.ts",
    reason: "SSRF 一致性回归测试必须直接 import 三处实现做比对；测试文件，不进生产运行时",
    expires: "2027-06-30",
    owner: "安全线（SSRF 三处收敛为单一实现后删除本例外）",
  },
  {
    file: "apps/web-overlay/src/lib/server/similar-fallback.ts",
    rule: "vendored-no-workspace-pkg",
    spec: "@navhub/core/alternative-gate",
    reason:
      "平替 A2（2026-12-24）：server-only fallback 必须与 core/api 同用单源健康门槛谓词，" +
      "禁复制谓词、禁 isHealthySite 凑数；仅 alternative-gate 子路径（仿 html-metadata 避 barrel），" +
      "Dockerfile.web 已恢复 COPY packages/core/src、@navhub/core 已迁 dependencies，镜像可解析；" +
      "其余 @navhub/* 导入仍被本规则拦截",
    expires: "2027-06-30",
    owner: "平替 A2 线（fallback 门槛收口后评审续期或收口）",
  },
  // packages/mcp 历史包袱：stdio/http 启动器作为常驻进程直连 Fastify AppContext。
  // 显式登记技术债，防止破坏性反向蔓延至 packages/core 或 packages/store
];

// 今天（YYYY-MM-DD）：测试可注入 NAVHUB_BOUNDARIES_TODAY 回放过期形态
function today() {
  const injected = process.env.NAVHUB_BOUNDARIES_TODAY;
  if (injected && /^\d{4}-\d{2}-\d{2}$/.test(injected)) return injected;
  return new Date().toISOString().slice(0, 10);
}

// 例外是否已过期：无 expires 视为已过期（不许无到期日挂账）
function isExpired(e) {
  return !e.expires || e.expires < today();
}

// 判断一条越界是否在显式例外清单里（文件 + 规则 + 说明符三者都对上，且未过期）
function isExcepted(v) {
  return EXCEPTIONS.some((e) => e.file === v.file && e.rule === v.rule && e.spec === v.spec && !isExpired(e));
}

// 在仓库根目录跑 git 命令并返回标准输出
function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// 取 HEAD 里已入库的全部源码文件
function trackedSources() {
  const raw = git(["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
  return raw.split("\0").filter((f) => f && SOURCE_RE.test(f)).map(normalizePath);
}

// 读文件源码：磁盘上有读磁盘，否则读 HEAD 里的版本
function readSource(file) {
  const abs = resolve(ROOT, file);
  if (existsSync(abs)) return readFileSync(abs, "utf8");
  return git(["show", `HEAD:${file}`]);
}

// 判断相对路径是否指向一个真实文件
function existsAsFile(relPath) {
  const abs = resolve(ROOT, relPath);
  if (!existsSync(abs)) return false;
  try {
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

// 按文件位置返回 @/ 别名映射：overlay 与 web 各指自己的 src
function aliasRootsFor(file) {
  if (file.startsWith("apps/web-overlay/")) return { "@/": "apps/web-overlay/src" };
  if (file.startsWith("apps/web/")) return { "@/": "apps/web/src" };
  return {};
}

/** 测试目录允许跨包读源码：它们不在镜像里运行 */
function isTestFile(file) {
  return /(^|\/)test\//.test(file) || /\.(test|spec)\.(ts|tsx|mts|cts)$/.test(file);
}

/**
 * 入口：扫描已入库源码的 import，检查是否越过依赖边界（例外清单内的放行）。
 * 只读检查，不改代码。
 */
function main() {
  const files = trackedSources();
  const violations = [];

  for (const file of files) {
    if (isTestFile(file)) continue;
    const rules = RULES.filter((r) => file.startsWith(r.from));
    if (rules.length === 0) continue;

    let text;
    try {
      text = readSource(file);
    } catch {
      continue;
    }

    for (const { spec, line } of extractSpecifiers(text)) {
      const resolved = resolveSpecifier(file, spec, { aliasRoots: aliasRootsFor(file), exists: existsAsFile });
      for (const rule of rules) {
        for (const deny of rule.deny) {
          const hit =
            deny.kind === "package" ? spec.startsWith(deny.value) : Boolean(resolved && resolved.startsWith(deny.value));
          if (hit) violations.push({ file, line, spec, resolved: resolved ?? "", rule: rule.id, reason: deny.reason });
        }
      }
    }
  }

  const excepted = violations.filter(isExcepted);
  const real = violations.filter((v) => !isExcepted(v));
  violations.length = 0;
  violations.push(...real);

  if (violations.length > 0) {
    if (AS_JSON) {
      console.log(JSON.stringify({ violations }, null, 2));
    } else {
      console.error(`❌ 依赖边界：${violations.length} 处越界`);
      for (const v of violations) {
        console.error(`   ${v.file}:${v.line}  →  ${v.spec}`);
        console.error(`      规则 ${v.rule}：${v.reason}`);
      }
      console.error("\n   若确实需要跨层，请把该文件移到 test/ 下，或在规则表里登记带理由的例外。");
    }
    process.exit(1);
  }

  if (AS_JSON) {
    console.log(JSON.stringify({ scanned: files.length, violations: [] }, null, 2));
  } else {
    console.log(`✅ 依赖边界：扫描 ${files.length} 个源文件，${RULES.length} 条规则全部满足。`);
    if (excepted.length > 0) {
      console.log(`   显式例外 ${excepted.length} 条（评审可见）：`);
      for (const e of EXCEPTIONS) console.log(`     · ${e.file} — ${e.reason}（到期 ${e.expires}，责任方：${e.owner}）`);
    }
  }
}

main();
