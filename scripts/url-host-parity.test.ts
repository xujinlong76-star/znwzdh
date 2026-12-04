/**
 * URL 主机判定三份实现的 parity 守卫（副本治理 1203）。
 *
 * 背景：`isAllowedHost / isAbsoluteHttpUrl / parseSiteUrl` 有三份同语义实现——
 * `packages/core/src/url-host.ts`、`apps/web-overlay/src/lib/safe-url.ts`、
 * `scripts/lib/url-host.mjs`（前端 vendored 底座不能 import @navhub/core、
 * .mjs 不能 import .ts，故无法收敛为单点）。三份各自的单测靠人工保持「同一套
 * 用例」，没有机械钉子：2026-12-03 深研实证对照 104 个输入发现 3 处分叉——
 * allowedHosts 含非字符串条目时两份 TS 实现抛 TypeError、mjs 版返回 false。
 * 安全判定函数对垃圾输入抛错 = 请求路径 500 甚至绕过面，必须统一为「拒绝」。
 *
 * 本测试把同一张用例表同时喂给三份实现：先断言三份输出逐项一致（parity），
 * 再对安全关键用例钉死期望值（防止三份一起错成同一个答案也算绿）。
 * R7 证伪记录：本文件在修复前实跑为红（3 处 TypeError 分叉），
 * 三份实现统一「非数组/非字符串条目 -> false」后转绿。
 */
import { describe, expect, it } from "vitest";
import {
  isAbsoluteHttpUrl as coreAbs,
  isAllowedHost as coreAllowed,
  parseSiteUrl as coreParse,
} from "../packages/core/src/url-host.ts";
import {
  isAbsoluteHttpUrl as ovlAbs,
  isAllowedHost as ovlAllowed,
  parseSiteUrl as ovlParse,
} from "../apps/web-overlay/src/lib/safe-url.ts";
import {
  isAbsoluteHttpUrl as mjsAbs,
  isAllowedHost as mjsAllowed,
  parseSiteUrl as mjsParse,
} from "./lib/url-host.mjs";

type AllowedFn = (rawUrl: unknown, allowedHosts: unknown) => boolean;
type AbsFn = (value: unknown) => boolean;
type ParseFn = (raw: unknown) => URL | null;

const IMPLS: Array<{ name: string; allowed: AllowedFn; abs: AbsFn; parse: ParseFn }> = [
  { name: "core", allowed: coreAllowed as AllowedFn, abs: coreAbs as AbsFn, parse: coreParse as ParseFn },
  { name: "overlay", allowed: ovlAllowed as AllowedFn, abs: ovlAbs as AbsFn, parse: ovlParse as ParseFn },
  { name: "scripts", allowed: mjsAllowed as AllowedFn, abs: mjsAbs as AbsFn, parse: mjsParse as ParseFn },
];

/** 三份实现对同一输入必须给出同一输出；抛错也算一种输出（且与 false 不等价）。 */
function runAll<T>(pick: (impl: (typeof IMPLS)[number]) => T): T[] {
  return IMPLS.map((impl) => pick(impl));
}

function expectParity<T>(label: string, outputs: T[]): void {
  const [first, ...rest] = outputs;
  for (const other of rest) {
    expect(other, `${label}：三份实现输出不一致`).toEqual(first);
  }
}

const ALLOWED_CASES: Array<[unknown, unknown, boolean]> = [
  // [rawUrl, allowedHosts, 期望]
  ["https://github.com/foo", ["github.com"], true],
  ["https://sub.github.com/x", ["github.com"], true],
  ["https://deep.sub.github.com/x", ["github.com"], true],
  ["https://evil.com/?github.com", ["github.com"], false],
  ["https://evil.com/?q=https://github.com", ["github.com"], false],
  ["https://evil.com/#github.com", ["github.com"], false],
  ["https://github.com.evil.com/x", ["github.com"], false],
  ["https://notgithub.com/x", ["github.com"], false],
  ["https://evilgithub.com", ["github.com"], false],
  ["https://GITHUB.COM/x", ["github.com"], true],
  ["https://GitHub.com:8443/x", ["github.com"], true],
  ["https://github.com./x", ["github.com"], true],
  ["https://github.com../x", ["github.com"], false],
  ["https://github.com/x", ["GitHub.COM"], true],
  ["https://github.com/x", ["github.com."], true],
  ["https://github.com/x", [" github.com "], true],
  ["https://github.com/x", [""], false],
  ["https://github.com/x", [], false],
  // 垃圾输入：安全判定必须拒绝（false），不得抛错（2026-12-03 实证分叉点）
  ["https://github.com/x", [null], false],
  ["https://github.com/x", [undefined], false],
  ["https://github.com/x", [123], false],
  ["https://github.com/x", null, false],
  ["https://github.com/x", undefined, false],
  ["https://github.com/x", "github.com", false],
  ["https://user@github.com/", ["github.com"], true],
  ["https://github.com@evil.com/", ["github.com"], false],
  ["https://user:pass@github.com/", ["github.com"], true],
  ["ftp://github.com/x", ["github.com"], false],
  ["javascript:alert(1)", ["github.com"], false],
  ["data:text/html,github.com", ["github.com"], false],
  ["//github.com/x", ["github.com"], false],
  ["github.com/foo", ["github.com"], false],
  [" https://github.com/x ", ["github.com"], true],
  ["https://münchen.de/x", ["münchen.de"], true],
  ["https://xn--mnchen-3ya.de/x", ["münchen.de"], true],
  ["https://münchen.de/x", ["xn--mnchen-3ya.de"], true],
  ["https://127.0.0.1:8080/x", ["127.0.0.1"], true],
  ["https://[::1]:8080/x", ["::1"], true],
  ["https://2130706433/x", ["127.0.0.1"], true],
  ["https://0x7f000001/x", ["127.0.0.1"], true],
  ["https://0177.0.0.1/x", ["127.0.0.1"], true],
  // WHATWG 特殊方案把反斜杠当斜杠：该 URL 真实目标就是 github.com，判 true 正确
  ["https://github.com\\@evil.com/", ["github.com"], true],
  ["https:\\\\github.com/x", ["github.com"], true],
  ["HTTP://github.com/x", ["github.com"], true],
  ["https://github.com:99999/x", ["github.com"], false],
  // WHATWG 保留前导点主机名（.github.com 与 github.com 同一主机），判 true
  ["https://.github.com/x", ["github.com"], true],
  ["https://github..com/x", ["github.com"], false],
  ["", ["github.com"], false],
  ["   ", ["github.com"], false],
  [null, ["github.com"], false],
  [undefined, ["github.com"], false],
  [42, ["github.com"], false],
  ["https://gitee.com/x", ["github.com", "gitee.com"], true],
  ["https://evil.com/x", ["github.com", "gitee.com"], false],
  ["https://github.com\u0000.evil.com/", ["github.com"], false],
  ["https://github.com\t.evil.com/", ["github.com"], false],
];

describe("isAllowedHost 三份实现 parity", () => {
  it.each(ALLOWED_CASES.map(([url, hosts, expected], i) => [i, url, hosts, expected] as const))(
    "用例 #%i 三份一致且等于期望值",
    (_i, url, hosts, expected) => {
      const outputs = runAll((impl) => impl.allowed(url, hosts));
      expectParity(`isAllowedHost(${JSON.stringify(url)}, ${JSON.stringify(hosts)})`, outputs);
      expect(outputs[0]).toBe(expected);
    },
  );
});

const ABS_CASES: Array<[unknown, boolean]> = [
  ["https://x.com/a.png", true],
  ["http://x.com/a.png", true],
  ["httpx://evil.com/x.png", false],
  ["ftp://x.com/a.png", false],
  ["javascript:alert(1)", false],
  ["chatgpt.webp", false],
  ["", false],
  [" https://x.com/a.png ", true],
  ["https://user@x.com/a.png", true],
  ["//x.com/a.png", false],
  ["https://x.com:99999/a.png", false],
  [null, false],
  [undefined, false],
  [42, false],
  ["http:evil.com", true],
  ["https:github.com", true],
  ["HTTP://X.COM/A.PNG", true],
];

describe("isAbsoluteHttpUrl 三份实现 parity", () => {
  it.each(ABS_CASES.map(([value, expected], i) => [i, value, expected] as const))(
    "用例 #%i 三份一致且等于期望值",
    (_i, value, expected) => {
      const outputs = runAll((impl) => impl.abs(value));
      expectParity(`isAbsoluteHttpUrl(${JSON.stringify(value)})`, outputs);
      expect(outputs[0]).toBe(expected);
    },
  );
});

function parseKey(u: URL | null): string | null {
  if (u === null) return null;
  return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}${u.search}${u.hash}`;
}

const PARSE_CASES: Array<[unknown, string | null]> = [
  ["https://github.com/x", "https://github.com/x"],
  ["http://example.com:8080/p", "http://example.com:8080/p"],
  ["github.com/x", "https://github.com/x"],
  ["example.com:8080/path", "https://example.com:8080/path"],
  ["httpx://evil.com", null],
  ["http:evil.com", "http://evil.com/"],
  ["", null],
  ["   ", null],
  ["not a url with spaces", null],
  ["HTTP://EXAMPLE.COM/X", "http://example.com/X"],
  ["https:github.com", "https://github.com/"],
  ["example.com:8080", "https://example.com:8080/"],
  ["example.com", "https://example.com/"],
  ["localhost:3000/x", "https://localhost:3000/x"],
  ["127.0.0.1:8080/x", "https://127.0.0.1:8080/x"],
  ["[::1]:8080/x", "https://[::1]:8080/x"],
  ["ftp://x.com/y", null],
  ["mailto:a@b.com", null],
  ["a:b", null],
  ["example.com/path?q=1#h", "https://example.com/path?q=1#h"],
  ["//example.com/x", "https://example.com/x"],
  ["münchen.de/x", "https://xn--mnchen-3ya.de/x"],
  [null, null],
  [undefined, null],
  [42, null],
  ["example.com:99999/x", null],
  ["https://user@x.com/", "https://x.com/"],
];

describe("parseSiteUrl 三份实现 parity", () => {
  it.each(PARSE_CASES.map(([raw, expected], i) => [i, raw, expected] as const))(
    "用例 #%i 三份一致且等于期望值",
    (_i, raw, expected) => {
      const outputs = runAll((impl) => parseKey(impl.parse(raw)));
      expectParity(`parseSiteUrl(${JSON.stringify(raw)})`, outputs);
      expect(outputs[0]).toBe(expected);
    },
  );
});
