/**
 * check-audit-exceptions.mjs 判据自检（vitest 格式，进全量收集面）。
 *
 * R7 证伪（新守卫必须在真实旧错上判红）：依赖审计例外的真实旧错形态是
 * 「例外永久化」——pnpm-workspace.yaml 的 auditConfig.ignoreGhsas 只有人工
 * 注释「每季度复核」，ci.yml:841 另有 --ignore 硬编码双份口径，braces 发布
 * 修复版后无人被提醒摘掉 --ignore，例外无限续命。本守卫把到期自动化落为
 * 判据；本文件用 --today 注入日期回放五类裸奔判据：过期不判红、缺字段不判红、
 * 非法 GHSA 不判红、重复 GHSA 不判红、--today 非法静默通过。任何人放宽判据
 * （today > exp 改成 >=、删字段校验、放宽正则、断重复检测、吞非法日期），
 * 本文件立即变红。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-audit-exceptions.mjs");

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 子进程回放：脚本复制进临时 <dir>/scripts/，清单写 <dir>/scripts/audit-exceptions.json。 */
function replay(config, args = []) {
  const dir = mkdtempSync(join(tmpdir(), "audit-exceptions-"));
  dirs.push(dir);
  const scriptPath = join(dir, "scripts", "check-audit-exceptions.mjs");
  mkdirSync(dirname(scriptPath), { recursive: true });
  copyFileSync(SCRIPT, scriptPath);
  if (config !== null) writeFileSync(join(dirname(scriptPath), "audit-exceptions.json"), JSON.stringify(config, null, 2));
  let stdout = "";
  let stderr = "";
  let code = 0;
  try {
    stdout = execFileSync("node", [scriptPath, ...args], { encoding: "utf8" });
  } catch (e) {
    code = e.status ?? 1;
    stdout = e.stdout ?? "";
    stderr = e.stderr ?? "";
  }
  return { code, stdout, stderr };
}

/** 字段齐全的基准例外（braces 那条的真实形态）。 */
const entry = (overrides = {}) => ({
  ghsa: "GHSA-vfj7-8cjw-p6xm",
  reason: "braces 修复版未发布",
  owner: "后端",
  expiresAt: "2026-12-31",
  package: "braces",
  reviewCadenceDays: 90,
  ...overrides,
});

const cfg = (exceptions) => ({ exceptions });

describe("到期判定：过期判红、当日不判红", () => {
  it("远未到期：exit 0，stdout 报 N 条例外均在有效期内", () => {
    const r = replay(cfg([entry()]), ["--today=2026-06-01"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("✅ 1 条例外均在有效期内（GHSA-vfj7-8cjw-p6xm）");
  });

  it("到期当日不判红（today > exp 是严格大于，当日仍在有效期）", () => {
    const r = replay(cfg([entry()]), ["--today=2026-12-31"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("到期次日判红：stderr 带包名与到期日，exit 1", () => {
    const r = replay(cfg([entry()]), ["--today=2027-01-01"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("GHSA-vfj7-8cjw-p6xm（braces）已于 2026-12-31 到期");
    expect(r.stderr).toContain("请复核并续期（写明理由）或删除例外");
  });

  it("多条例外混合：一过期即整体判红，exit 1", () => {
    const r = replay(
      cfg([entry(), entry({ ghsa: "GHSA-g3hv-75wg-m249", package: "minimatch", expiresAt: "2027-03-31" })]),
      ["--today=2027-01-01"],
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("GHSA-vfj7-8cjw-p6xm（braces）已于 2026-12-31 到期");
    expect(r.stderr).not.toContain("minimatch");
  });
});

describe("复核窗口：提醒不阻断", () => {
  it("到期前 90 天整（reviewAt 边界，today >= reviewAt 含当日）触发提醒", () => {
    const r = replay(cfg([entry({ expiresAt: "2026-03-31" })]), ["--today=2025-12-31"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("提醒：GHSA-vfj7-8cjw-p6xm 将在 2026-03-31 到期，进入 90 天复核窗口");
    expect(r.stderr).toBe("");
  });

  it("到期前 91 天不提醒（窗口外静默）", () => {
    const r = replay(cfg([entry({ expiresAt: "2026-03-31" })]), ["--today=2025-12-29"]);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("提醒");
  });

  it("自定义 reviewCadenceDays=30 生效（30 天边界当日提醒）", () => {
    const r = replay(cfg([entry({ expiresAt: "2026-03-31", reviewCadenceDays: 30 })]), ["--today=2026-03-01"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("进入 30 天复核窗口");
  });

  it("缺省 cadence 按 90 天计", () => {
    const r = replay(cfg([entry({ reviewCadenceDays: undefined, expiresAt: "2026-03-31" })]), ["--today=2025-12-31"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("进入 90 天复核窗口");
  });
});

describe("字段与 id 校验：缺一即红", () => {
  it("缺 owner 判红（消息含 JSON.stringify 截断的条目）", () => {
    const e = entry();
    delete e.owner;
    const r = replay(cfg([e]), ["--today=2026-06-01"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("例外缺 owner");
    expect(r.stderr).toContain("GHSA-vfj7-8cjw-p6xm");
  });

  it("四字段各缺一判红（ghsa / reason / expiresAt）", () => {
    for (const key of ["ghsa", "reason", "expiresAt"]) {
      const e = entry();
      delete e[key];
      const r = replay(cfg([e]), ["--today=2026-06-01"]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("例外缺 " + key);
    }
  });

  it("GHSA 形状非法判红：CVE 冒充、过短 id、空串", () => {
    for (const bad of ["CVE-2026-1234", "GHSA-1", ""]) {
      const r = replay(cfg([entry({ ghsa: bad })]), ["--today=2026-06-01"]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("非法 GHSA id：" + bad);
    }
  });

  it("GHSA 全大写合法（正则 /i）", () => {
    const r = replay(cfg([entry({ ghsa: "GHSA-VFJ7-8CJW-P6XM" })]), ["--today=2026-06-01"]);
    expect(r.code).toBe(0);
  });

  it("重复 GHSA id 判红（两条都过期也算重复，不静默）", () => {
    const r = replay(
      cfg([entry({ expiresAt: "2025-01-01" }), entry({ expiresAt: "2026-12-31" })]),
      ["--today=2026-06-01"],
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("存在重复 GHSA id");
  });
});

describe("expiresAt 非法日期：判红后跳过到期判定", () => {
  it("非日期字符串判红，且不再叠加过期问题", () => {
    const r = replay(cfg([entry({ expiresAt: "not-a-date" })]), ["--today=2026-06-01"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("expiresAt 非法：not-a-date");
    expect(r.stderr).not.toContain("已于");
  });
});

describe("清单读取：三处 exit 2", () => {
  it("清单文件缺失 exit 2", () => {
    const r = replay(null, ["--today=2026-06-01"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("找不到 scripts/audit-exceptions.json");
  });

  it("JSON 解析失败 exit 2", () => {
    const dir = mkdtempSync(join(tmpdir(), "audit-exceptions-"));
    dirs.push(dir);
    const scriptPath = join(dir, "scripts", "check-audit-exceptions.mjs");
    mkdirSync(dirname(scriptPath), { recursive: true });
    copyFileSync(SCRIPT, scriptPath);
    writeFileSync(join(dirname(scriptPath), "audit-exceptions.json"), "{oops");
    let code = 0;
    try {
      execFileSync("node", [scriptPath], { encoding: "utf8" });
    } catch (e) {
      code = e.status ?? 1;
    }
    expect(code).toBe(2);
  });

  it("缺 exceptions 数组 exit 2", () => {
    const r = replay({ ignoreGhsas: [] }, ["--today=2026-06-01"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("形状非法：缺 exceptions 数组");
  });
});

describe("--today 注入：非法日期 exit 2，不静默通过", () => {
  it("非法日期（月份 13）exit 2", () => {
    const r = replay(cfg([entry()]), ["--today=2026-13-01"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--today 日期非法");
  });

  it("非日期字符串 exit 2", () => {
    const r = replay(cfg([entry()]), ["--today=not-a-date"]);
    expect(r.code).toBe(2);
  });

  it("合法日期照常走校验（不被注入钩子吞掉）", () => {
    const r = replay(cfg([entry()]), ["--today=2027-01-01"]);
    expect(r.code).toBe(1);
  });
});

describe("--emit-ignore / --json", () => {
  it("--emit-ignore 打印 --ignore 参数清单", () => {
    const r = replay(
      cfg([entry(), entry({ ghsa: "GHSA-g3hv-75wg-m249", package: "minimatch" })]),
      ["--today=2026-06-01", "--emit-ignore"],
    );
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("--ignore GHSA-vfj7-8cjw-p6xm --ignore GHSA-g3hv-75wg-m249");
  });

  it("--json 输出 {count, ids, problems, notices} 机器可读形状", () => {
    const r = replay(cfg([entry()]), ["--today=2026-06-01", "--json"]);
    expect(r.code).toBe(0);
    // stdout 在 JSON 对象后还会追加 notices / ✅ 行，只取 JSON 对象本身再解析
    const out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf("}") + 1));
    expect(Object.keys(out).sort()).toEqual(["count", "ids", "notices", "problems"]);
    expect(out.count).toBe(1);
    expect(out.ids).toEqual(["GHSA-vfj7-8cjw-p6xm"]);
    expect(out.problems).toEqual([]);
    expect(out.notices).toEqual([]);
  });

  it("--json 过期时 problems 非空且带到期消息", () => {
    const r = replay(cfg([entry()]), ["--today=2027-01-01", "--json"]);
    expect(r.code).toBe(1);
    const out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf("}") + 1));
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toContain("braces");
    expect(out.notices).toEqual([]);
  });
});
