import { describe, expect, it } from "vitest";
import {
  findDestructive,
  parseUnifiedDiff,
} from "./check-destructive-migrations.mjs";

/**
 * 破坏性迁移守卫（2026-12-18 安全改造）。
 *
 * 旧逻辑（对方 deploy.yml 内联 shell）：只查 HEAD~1..HEAD 新增迁移文件
 * （--diff-filter=A）中 DROP TABLE|COLUMN。漏检面：多提交 push 中非末
 * 提交的迁移、修改既有迁移、DROP INDEX、TRUNCATE、ALTER TABLE ... DROP。
 * 本守卫查 base..head 全 diff：新增行扫破坏性语句 + 既有迁移被改/删/重命名
 * 一律报 finding。下方 oldLogic 复刻旧判定，逐条证明旧漏检、新会红（R7）。
 */

const MIG = "packages/store/src/migrations/0042-example.ts";

/** 复刻旧内联逻辑：仅新增文件、仅 DROP TABLE|COLUMN。 */
function oldLogic(entries) {
  return entries.some(
    (e) =>
      e.status === "A" &&
      e.addedLines.some((l) => /\bDROP\s+(TABLE|COLUMN)\b/i.test(l)),
  );
}

const cases = [
  {
    name: "修改既有迁移加入 DROP TABLE（旧漏检：非新增文件）",
    entries: [
      { status: "M", path: MIG, addedLines: ["  sql`DROP TABLE legacy_users`;"] },
    ],
  },
  {
    name: "新增迁移含 DROP INDEX（旧漏检：语句面）",
    entries: [
      { status: "A", path: MIG, addedLines: ["  sql`DROP INDEX idx_sites_host`;"] },
    ],
  },
  {
    name: "新增迁移含 TRUNCATE（旧漏检：语句面）",
    entries: [
      { status: "A", path: MIG, addedLines: ["  sql`TRUNCATE TABLE click_events`;"] },
    ],
  },
  {
    name: "ALTER TABLE ... DROP CONSTRAINT（旧漏检：非 TABLE|COLUMN）",
    entries: [
      {
        status: "A",
        path: MIG,
        addedLines: ["  sql`ALTER TABLE sites DROP CONSTRAINT uq_sites_host`;"],
      },
    ],
  },
  {
    name: "删除既有迁移文件（旧漏检：非新增）",
    entries: [{ status: "D", path: MIG, addedLines: [] }],
  },
];

describe("findDestructive 对旧逻辑漏检用例会红", () => {
  for (const c of cases) {
    it(c.name, () => {
      expect(oldLogic(c.entries)).toBe(false); // 旧逻辑漏检，证伪成立
      expect(findDestructive(c.entries).length).toBeGreaterThan(0);
    });
  }

  it("旧逻辑能抓的（新增 DROP TABLE）新守卫同样抓", () => {
    const entries = [
      { status: "A", path: MIG, addedLines: ["sql`DROP TABLE t`;"] },
    ];
    expect(oldLogic(entries)).toBe(true);
    expect(findDestructive(entries).length).toBeGreaterThan(0);
  });

  it("安全迁移不误报：CREATE/ADD COLUMN/注释里的 DROP", () => {
    const entries = [
      {
        status: "A",
        path: MIG,
        addedLines: [
          "  sql`CREATE TABLE t (id INTEGER)`;",
          "  sql`ALTER TABLE sites ADD COLUMN flag INTEGER`;",
          "  // 历史上曾 DROP TABLE legacy，此处仅注释说明",
        ],
      },
      {
        status: "M",
        path: "apps/api/src/routes/hub.ts",
        addedLines: ["const s = 'DROP TABLE x';"], // 非迁移路径不扫
      },
    ];
    expect(findDestructive(entries)).toEqual([]);
  });
});

describe("parseUnifiedDiff", () => {
  it("解析多文件 diff 的状态与新增行（base..head 全量）", () => {
    const diff = [
      `diff --git a/${MIG} b/${MIG}`,
      "--- a/" + MIG,
      "+++ b/" + MIG,
      "@@ -1,2 +1,3 @@",
      " existing",
      "+  sql`DROP INDEX idx_x`;",
      "diff --git a/packages/store/src/migrations/0043-new.ts b/packages/store/src/migrations/0043-new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/packages/store/src/migrations/0043-new.ts",
      "@@ -0,0 +1 @@",
      "+export const up = () => {};",
      "diff --git a/packages/store/src/migrations/0001-old.ts b/packages/store/src/migrations/0001-old.ts",
      "deleted file mode 100644",
      "--- a/packages/store/src/migrations/0001-old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const up = () => {};",
    ].join("\n");
    const entries = parseUnifiedDiff(diff);
    expect(entries.map((e) => e.status)).toEqual(["M", "A", "D"]);
    expect(entries[0].addedLines).toEqual(["  sql`DROP INDEX idx_x`;"]);
    expect(findDestructive(entries).length).toBeGreaterThan(0);
  });
});

import { guardDecision } from "./check-destructive-migrations.mjs";
describe("guardDecision 按 target 范围拦截", () => {
  const findings = [{ path: MIG, kind: "drop-object" }];
  it("target=web 只警告登记不拦截", () => {
    expect(guardDecision(findings, "web")).toEqual({ block: false, warn: true });
  });
  it("target=api/both/auto 硬拦", () => {
    for (const t of ["api", "both", "auto", undefined]) {
      expect(guardDecision(findings, t).block).toBe(true);
    }
  });
  it("无 finding 不拦不警告", () => {
    expect(guardDecision([], "both")).toEqual({ block: false, warn: false });
  });
});
