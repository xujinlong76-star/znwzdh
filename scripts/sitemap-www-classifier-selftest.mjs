#!/usr/bin/env node
/**
 * sitemap www 分类器自证 runner（线7368，照7356修订规格自证 8 步）。
 *
 * 顺序：fixture 完整性 → 输入源隔离双环境证 → CLI 全量 27 向量
 * （runner 恰喂 fixture input 的 UTF-8 字节、不附加换行；stdout 字节
 * 等值、stderr 0 字节、退出码 0）→ inaccessible 通道桩 3/3 →
 * 证伪变体 7/7 被判失败 → 登记一行（时点/分类器与 fixture 的
 * SHA-256 前 12 hex/计数，7338 §2.4.4）。任一步失败退出码 1，
 * 不许只重跑失败向量（修后全量重跑）。
 *
 * 只用合成 fixture 值，不读真实配置；输出只记计数与哈希，不抄输入。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkFixtureIntegrity,
  evaluateChannelStubs,
  evaluateClassifier,
  evaluateVariants,
} from "./lib/sitemap-www-selftest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = join(here, "sitemap-www-classifier.mjs");
const classifierPath = join(here, "lib", "sitemap-www-classifier.mjs");
const fixturePath = join(here, "sitemap-www-classifier.fixtures.json");
const fixtures = JSON.parse(readFileSync(fixturePath, "utf8"));

let failed = false;
const report = (ok, line) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${line}`);
  if (!ok) failed = true;
};

// 1. fixture 完整性（任一不过先修 fixture，不跑分类器）
const integrityFailures = checkFixtureIntegrity(fixtures);
report(integrityFailures.length === 0, `fixture 完整性清单（27 id 确切集合/组分布/三子集/note 机械判据/host 白名单）`);
for (const f of integrityFailures) console.log(`  - ${f}`);
if (integrityFailures.length > 0) process.exit(1);

function runCli(inputBytes, { absent = false, env = {} } = {}) {
  const childEnv = { ...process.env, ...env };
  if (!("NAVHUB_SITE_URL" in env)) delete childEnv.NAVHUB_SITE_URL;
  return spawnSync(process.execPath, [cliPath, ...(absent ? ["--absent"] : [])], {
    input: inputBytes,
    env: childEnv,
  });
}

// 2. 输入源隔离双环境证：变量未设置 / 设置为合成 apex 串，F1.1 类别不变
const f11 = fixtures.find((f) => f.id === "F1.1");
const isolationRuns = [
  runCli(Buffer.from(f11.input, "utf8")),
  runCli(Buffer.from(f11.input, "utf8"), { env: { NAVHUB_SITE_URL: "https://58q8.com" } }),
];
report(
  isolationRuns.every((r) => r.status === 0 && r.stdout.equals(Buffer.from("www-canonical\n")) && r.stderr.length === 0),
  "输入源隔离双环境证（未设置/合成 apex 环境下 F1.1 均 www-canonical）",
);

// 3+4. CLI 全量 27 向量 + I/O 字节契约（恰喂 fixture 字节，不附加换行）
let cliPassed = 0;
let corePassed = 0;
for (const f of fixtures) {
  const absent = f.presence === "absent";
  const inputBytes = absent ? Buffer.alloc(0) : Buffer.from(f.input, "utf8");
  const r = runCli(inputBytes, { absent });
  const expected = "expect" in f ? [f.expect] : f.expect_one_of;
  const stdoutOk = expected.some((c) => r.stdout.equals(Buffer.from(`${c}\n`, "utf8")));
  const ok = r.status === 0 && stdoutOk && r.stderr.length === 0;
  if (ok) {
    cliPassed += 1;
    if (f.source === "7294-core") corePassed += 1;
  } else {
    console.log(`  - ${f.id} 实际 stdout=${JSON.stringify(r.stdout.toString())} exit=${r.status} stderr=${r.stderr.length}B 期望 ${expected.join("|")}`);
  }
}
report(cliPassed === 27, `CLI 子向量 ${cliPassed}/27（core ${corePassed}/11）stdout 字节等值+stderr 0 字节+退出码 0`);

// 函数形态同表复核（双通道一致）
const fnResult = evaluateClassifier(fixtures);
report(fnResult.passed === 27, `函数形态子向量 ${fnResult.passed}/27`);

// 误用与非法字节（7356 §2.4.1/§2.4.4）
const misuse = runCli(Buffer.from("x"), { absent: true });
report(misuse.status === 3 && misuse.stdout.length === 0 && misuse.stderr.length === 0,
  "--absent+stdin 非空误用退出码 3 双流 0 字节");
const invalidUtf8 = runCli(Buffer.from([0xff, 0xfe]));
report(invalidUtf8.status === 0 && invalidUtf8.stdout.equals(Buffer.from("unparseable\n")),
  "stdin 非法 UTF-8 字节归 unparseable 退出码 0");

// 5. inaccessible 通道桩 3/3（与 F7.2 absent 区分：通道成功不存在=empty-or-missing）
const stubs = evaluateChannelStubs();
report(stubs.passed === 3, `inaccessible 通道桩 ${stubs.passed}/3（连接拒绝/权限拒绝/超时→inaccessible+退出码2）`);

// 6. 证伪变体 7/7 必须被判失败
const variants = evaluateVariants(fixtures);
for (const v of variants) {
  report(v.rejected, `证伪变体「${v.name}」被判失败（失败点 ${v.failures.map((x) => x.id).join(",")}）`);
}

// 7+8. 双源绑定哈希 + 登记一行（SHA-256 前 12 hex，对象=文件原始字节）
const shortHash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
const now = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
console.log(
  `登记：自证时点 ${now} CST / 分类器 sha256:${shortHash(classifierPath)} / fixture sha256:${shortHash(fixturePath)} / 子向量 ${cliPassed}/27（core ${corePassed}/11）/ 通道桩 ${stubs.passed}/3 / 证伪变体 ${variants.filter((v) => v.rejected).length}/7 被判失败 / 执行人 线7368`,
);

process.exit(failed ? 1 : 0);
