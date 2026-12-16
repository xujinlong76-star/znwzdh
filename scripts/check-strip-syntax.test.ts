import { afterEach, beforeEach, describe, expect, it as test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "check-strip-syntax.mjs");
const ROOT_ENV = "NAVHUB_STRIP_ROOT";

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], env: Record<string, string> = {}): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      cwd: ROOT,
      stdio: "pipe",
      env: { ...process.env, [ROOT_ENV]: "", ...env },
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === "number" ? e.status : null,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

interface Fixture {
  dir: string;
  cleanup: () => void;
  write(rel: string, content: string): string;
}

function makeFixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "strip-syntax-"));
  const apiSrc = join(dir, "apps", "api", "src");
  mkdirSync(apiSrc, { recursive: true });
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    write(rel: string, content: string): string {
      const target = join(apiSrc, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
      return `apps/api/src/${rel}`;
    },
  };
}

function writeClean(f: Fixture): void {
  f.write("clean.ts", "export const answer = 42;\nexport type Kind = \"a\" | \"b\";\n");
}

describe("check-strip-syntax guard", () => {
  let fixture: Fixture;
  let baselines: string[];

  beforeEach(() => {
    fixture = makeFixture();
    baselines = [];
  });

  afterEach(() => {
    fixture.cleanup();
    for (const p of baselines) rmSync(p, { force: true });
  });

  test("clean tree exits 0 and reports zero violations", () => {
    writeClean(fixture);
    const r = run([], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("违规 0 处");
    expect(r.stdout).toContain("无新增 strip-types 违规");
  });

  test("detects enum / namespace / module / decorator / paramProperty", () => {
    fixture.write("violations.ts", [
      "enum Color { Red }",
      "namespace Foo { export const x = 1; }",
      "module M { export const y = 2; }",
      "@IsString()",
      "class A { constructor(private x: number) {} }",
      "",
    ].join("\n"));

    const r = run([], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    const ids = [
      "enum",
      "namespace",
      "module",
      "decorator",
      "paramProperty",
    ];
    for (const kind of ids) {
      expect(r.stdout).toContain(kind);
    }
  });

  test("nested subdirectory files are scanned", () => {
    fixture.write("nested/deep/violations.ts", "enum Deep { A }\n");
    const r = run([], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("nested/deep/violations.ts");
  });

  test("z.enum and mid-line decorator are not flagged", () => {
    fixture.write("ok.ts", [
      'const shape = z.enum(["a", "b"]);',
      "const y = @foo(1) bar;",
      "enumLike = 1;",
      "",
    ].join("\n"));
    const r = run([], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("违规 0 处");
  });

  test("enum in comment or string is not flagged", () => {
    fixture.write("comments.ts", [
      "// enum Commented { X }",
      "/* enum Blocked { X } */",
      'const s = "enum InString { X }";',
      "enum Real { Y }",
      "",
    ].join("\n"));
    const r = run([], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("enum");
    expect(r.stdout).toContain("comments.ts:4:enum");
  });

  test("--json emits shape on clean tree", () => {
    writeClean(fixture);
    const r = run(["--json"], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.ok).toBe(true);
    expect(parsed.exitCode).toBe(0);
    expect(typeof parsed.scannedFiles).toBe("number");
    expect(parsed.scannedFiles).toBeGreaterThanOrEqual(1);
    expect(parsed.totalViolations).toBe(0);
    expect(parsed.violations).toEqual([]);
    expect(Array.isArray(parsed.baseline)).toBe(true);
    expect(parsed.brandNew).toEqual([]);
    expect(parsed.staleBaselineEntries).toEqual([]);
  });

  test("--json reports each violation with file:line:kind", () => {
    fixture.write("violations.ts", "enum Color { Red }\nnamespace Foo {}\n");
    const r = run(["--json"], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.exitCode).toBe(1);
    expect(parsed.totalViolations).toBe(2);
    expect(parsed.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "apps/api/src/violations.ts", line: 1, kind: "enum" }),
        expect.objectContaining({ file: "apps/api/src/violations.ts", line: 2, kind: "namespace" }),
      ]),
    );
  });

  test("shape error exits 2 with error:shape payload", () => {
    const r = run(["--json", "--bogus"], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("用法");
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.exitCode).toBe(2);
    expect(parsed.error).toBe("shape");
    expect(typeof parsed.message).toBe("string");
  });

  test("--update freezes baseline so later run exits 0", () => {
    fixture.write("violations.ts", "enum Color { Red }\n");
    const updated = run(["--update", "--json"], { [ROOT_ENV]: fixture.dir });
    expect(updated.status).toBe(0);
    const baselinePath = join(fixture.dir, "scripts", "strip-syntax-baseline.json");
    baselines.push(baselinePath);
    expect(JSON.parse(updated.stdout.trim()).totalViolations).toBe(1);

    const again = run([], { [ROOT_ENV]: fixture.dir });
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("无新增 strip-types 违规");
  });

  test("new violation after baseline exits 1 in brandNew", () => {
    fixture.write("violations.ts", "enum Color { Red }\n");
    run(["--update"], { [ROOT_ENV]: fixture.dir });
    const baselinePath = join(fixture.dir, "scripts", "strip-syntax-baseline.json");
    baselines.push(baselinePath);

    fixture.write("new.ts", "namespace Fresh {}\n");
    const r = run(["--json"], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.brandNew).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "apps/api/src/new.ts", kind: "namespace" }),
      ]),
    );
    expect(parsed.staleBaselineEntries).toEqual([]);
  });

  test("baseline entry without live violation is reported stale and fails", () => {
    fixture.write("violations.ts", "enum Color { Red }\n");
    run(["--update"], { [ROOT_ENV]: fixture.dir });
    const baselinePath = join(fixture.dir, "scripts", "strip-syntax-baseline.json");
    baselines.push(baselinePath);

    writeFileSync(
      join(fixture.dir, "apps", "api", "src", "violations.ts"),
      "export const clean = 1;\n",
      "utf8",
    );
    const r = run(["--json"], { [ROOT_ENV]: fixture.dir });
    expect(r.status).toBe(1);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.staleBaselineEntries.length).toBeGreaterThan(0);
    expect(parsed.staleBaselineEntries[0]).toMatchObject({
      file: "apps/api/src/violations.ts",
      kind: "enum",
    });
    expect(parsed.totalViolations).toBe(0);
    expect(parsed.brandNew).toEqual([]);
  });

  test("--update with no violations writes empty baseline", () => {
    writeClean(fixture);
    const updated = run(["--update", "--json"], { [ROOT_ENV]: fixture.dir });
    expect(updated.status).toBe(0);
    const baselinePath = join(fixture.dir, "scripts", "strip-syntax-baseline.json");
    baselines.push(baselinePath);
    const raw = JSON.parse(updated.stdout.trim());
    expect(raw.totalViolations).toBe(0);

    const again = run([], { [ROOT_ENV]: fixture.dir });
    expect(again.status).toBe(0);
  });
});
