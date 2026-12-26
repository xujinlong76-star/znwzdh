/**
 * sitemap www 分类器自证评估层（线7368，照7356修订规格，冲突处7356覆盖7338/7301）。
 *
 * 自证 8 步中的可复用部分：fixture 完整性清单（7338 §2.3 + 7356 §2.2
 * 确切集合）、27 向量评估、inaccessible 通道桩 3 形态、证伪变体 7 种。
 * I/O 字节契约（7356 §2.3：stdout 原始字节恰属 9 类别名+单个 LF 字节
 * 集合、stderr 0 字节）与输入源隔离双环境证由 runner/test 以子进程实测。
 */
import { CATEGORIES, classify, classifyFromChannel, gateOf } from "./sitemap-www-classifier.mjs";

export const EXPECTED_IDS = [
  "F1.1", "F1.2", "F2.1", "F3.1", "F3.2", "F4.1", "F4.2", "F4.3", "F4.4",
  "F5.1", "F5.2", "F5.3", "F5.4", "F5.5", "F6.1", "F6.2", "F6.3", "F6.4",
  "F6.5", "F7.1", "F7.2", "F7.3", "F8.1", "F8.2", "F8.3", "F8.4", "F8.5",
];
export const CORE_IDS = ["F1.1", "F2.1", "F3.1", "F4.1", "F4.2", "F5.1", "F5.2", "F6.1", "F7.1", "F7.2", "F8.1"];
export const PASS_IDS = ["F1.1", "F1.2", "F2.1"];
export const GROUP_DISTRIBUTION = [2, 1, 2, 4, 5, 5, 3, 5];
// 7356 §2.2.3 derived note 必备子串表（逐字子串包含判定）。
export const DERIVED_NOTE_SUBSTRINGS = {
  "F1.2": "去首尾空白", "F3.2": "apex", "F4.3": "协议非 https",
  "F4.4": "大小写不自动归一", "F5.3": "带 query", "F5.4": "带 fragment",
  "F5.5": "非默认端口", "F6.2": "子域", "F6.3": "大小写", "F6.4": "IP",
  "F6.5": "其他域名", "F7.3": "纯空白", "F8.2": "userinfo",
  "F8.3": "控制字符", "F8.4": "多值拼接", "F8.5": "无法解析",
};
// 7356 §2.2.4 expect_one_of 只许此两向量且候选集合钉死。
export const EXPECT_ONE_OF = {
  "F5.5": ["www-with-port-or-path", "unparseable"],
  "F6.3": ["other-host", "unparseable"],
};
// 7356 §2.1.3 host 白名单确切集合（大写/尾点仅各自向量形态）。
export const HOST_WHITELIST = new Set([
  "www.58q8.com", "58q8.com", "api.58q8.com", "example.com", "127.0.0.1",
  "WWW.58Q8.COM", "www.58q8.com.",
]);

const setEq = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * 7356 §2.1.3 机械 host 抽取口径（只用于 fixture 卫生扫描，不得反用于
 * 分类器 canonical 判定，不做大小写/尾点归一）。返回 host token 或 null
 * （空串/纯空白无 host）；带密码段 userinfo 返回 { error }。
 */
export function extractFixtureHost(input) {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const schemeMatch = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.exec(trimmed);
  const rest = schemeMatch ? trimmed.slice(schemeMatch[0].length) : trimmed;
  const authority = rest.split(/[\/?#\\\s\u0000-\u001f\u007f,;]/)[0];
  let hostport = authority;
  if (authority.includes("@")) {
    const userinfo = authority.slice(0, authority.lastIndexOf("@"));
    if (userinfo.includes(":")) return { error: "userinfo 带密码段" };
    hostport = authority.slice(authority.lastIndexOf("@") + 1);
  }
  return hostport.replace(/:\d+$/, "");
}

/** fixture 完整性清单（7338 §2.3 八条 + 7356 §2.2 四条）。返回失败原因数组，空=合格。 */
export function checkFixtureIntegrity(fixtures) {
  const failures = [];
  if (!Array.isArray(fixtures)) return ["fixture 不是 JSON 数组"];
  const ids = fixtures.map((f) => f?.id);
  if (!setEq(ids, EXPECTED_IDS)) failures.push(`27 id 确切集合不等值: ${ids.join(",")}`);
  const distribution = [1, 2, 3, 4, 5, 6, 7, 8].map(
    (g) => fixtures.filter((f) => f.group === g).length,
  );
  if (distribution.join() !== GROUP_DISTRIBUTION.join()) {
    failures.push(`组分布 ${distribution} != ${GROUP_DISTRIBUTION}`);
  }
  const coreIds = fixtures.filter((f) => f.source === "7294-core").map((f) => f.id);
  if (!setEq(coreIds, CORE_IDS)) failures.push("core 子集确切集合不等值");
  const derivedIds = fixtures.filter((f) => f.source === "7294-derived").map((f) => f.id);
  if (!setEq(derivedIds, EXPECTED_IDS.filter((id) => !CORE_IDS.includes(id)))) {
    failures.push("derived 子集确切集合不等值");
  }
  const passIds = fixtures.filter((f) => f.expect_gate === "pass").map((f) => f.id);
  if (!setEq(passIds, PASS_IDS)) failures.push("expect_gate=pass 子集确切集合不等值");

  for (const f of fixtures) {
    const label = f?.id ?? "?";
    const fields = Object.keys(f).sort();
    const expectField = "expect" in f ? "expect" : "expect_one_of";
    const expectedFields = ["expect_gate", "group", "id", "input", "note", "presence", "source", expectField].sort();
    if (fields.join() !== expectedFields.join()) failures.push(`${label} 字段集合恰 8 不符: ${fields}`);
    if ("expect" in f === "expect_one_of" in f) failures.push(`${label} expect/expect_one_of 须恰一`);
    if (typeof f.id !== "string" || !/^F[1-8]\.\d+$/.test(f.id)) failures.push(`${label} id 形态不符`);
    if (!Number.isInteger(f.group) || f.group < 1 || f.group > 8 || f.group !== Number(f.id?.[1])) {
      failures.push(`${label} group 与 id 前缀不一致`);
    }
    if (typeof f.note !== "string") failures.push(`${label} note 非 string`);
    if (!["present", "absent"].includes(f.presence)) failures.push(`${label} presence 不符`);
    if ((f.presence === "absent") !== (f.input === null)) failures.push(`${label} absent<=>input=null 不符`);
    if (f.presence === "present" && typeof f.input !== "string") failures.push(`${label} input 非 string`);
    if (!["pass", "stop"].includes(f.expect_gate)) failures.push(`${label} expect_gate 不符`);
    if (!["7294-core", "7294-derived"].includes(f.source)) failures.push(`${label} source 不符`);

    const expected = "expect" in f ? [f.expect] : f.expect_one_of;
    if (!Array.isArray(expected) || expected.length === 0) {
      failures.push(`${label} 期望类别缺失`);
    } else {
      for (const c of expected) {
        if (!CATEGORIES.includes(c) || c === "inaccessible") failures.push(`${label} 期望类别 ${c} 不合枚举`);
        if (gateOf(c) !== f.expect_gate) failures.push(`${label} expect_gate 与类别门判不一致`);
      }
      if (new Set(expected).size !== expected.length) failures.push(`${label} expect_one_of 元素不唯一`);
    }
    if ("expect_one_of" in f) {
      if (!(f.id in EXPECT_ONE_OF)) failures.push(`${label} 不许用 expect_one_of（只许 F5.5/F6.3）`);
      else if (!setEq(f.expect_one_of, EXPECT_ONE_OF[f.id])) failures.push(`${label} expect_one_of 候选集合未钉死`);
    }
    if (f.source === "7294-derived") {
      if (!f.note.includes("§三")) failures.push(`${label} derived note 未含字面 §三`);
      const required = DERIVED_NOTE_SUBSTRINGS[f.id];
      if (!required || !f.note.includes(required)) failures.push(`${label} derived note 缺必备子串「${required}」`);
    }
    if (typeof f.input === "string") {
      if (f.input.includes("\u2423")) failures.push(`${label} input 含文档记号 U+2423，须落真实空格`);
      const host = extractFixtureHost(f.input);
      if (host !== null && (typeof host !== "string" || !HOST_WHITELIST.has(host))) {
        failures.push(`${label} host 不在白名单: ${JSON.stringify(host)}`);
      }
    }
  }
  // 大写/尾点形态只许各自向量（7356 §2.1.3）。
  for (const f of fixtures) {
    if (typeof f.input !== "string") continue;
    const host = extractFixtureHost(f.input);
    if (host === "WWW.58Q8.COM" && f.id !== "F6.3") failures.push(`${f.id} 大写 host 形态只许 F6.3`);
    if (host === "www.58q8.com." && f.id !== "F6.5") failures.push(`${f.id} 尾点 host 形态只许 F6.5`);
  }
  // 记号落真实字符（7338 §2.3.7）。
  const byId = Object.fromEntries(fixtures.map((f) => [f.id, f]));
  if (byId["F1.2"]?.input !== " https://www.58q8.com ") failures.push("F1.2 input 首尾须各一 U+0020");
  if (byId["F7.3"]?.input !== "   ") failures.push("F7.3 input 须恰三个 U+0020");
  if (!byId["F8.3"]?.input?.includes("\t")) failures.push("F8.3 input 须含真实 U+0009");
  if (!byId["F8.5"]?.input?.includes("\\")) failures.push("F8.5 input 须含真实 U+005C");
  if (!byId["F8.1"]?.note) failures.push("F8.1 core note 钉死说明不得空");
  return failures;
}

/**
 * 以给定分类函数评估 27 向量。renderStdout 模拟 CLI 输出形态（默认类别+LF），
 * 字节等值判据：stdout 原始字节恰属 9 类别名+单个 LF 集合（7356 §2.3.1）。
 * 返回 { passed, total, failures: [{id, actual, expected}] }。
 */
export function evaluateClassifier(fixtures, classifyFn = classify, renderStdout = (c) => `${c}\n`) {
  const stdoutByteSet = new Set(CATEGORIES.map((c) => `${c}\n`));
  const failures = [];
  for (const f of fixtures) {
    const value = f.presence === "absent" ? null : f.input;
    const actual = classifyFn(value);
    const stdout = renderStdout(actual, value);
    const expected = "expect" in f ? [f.expect] : f.expect_one_of;
    if (!expected.includes(actual) || gateOf(actual) !== f.expect_gate || !stdoutByteSet.has(stdout)) {
      failures.push({ id: f.id, actual, expected });
    }
  }
  return { passed: fixtures.length - failures.length, total: fixtures.length, failures };
}

/** inaccessible 通道桩 3 形态（连接拒绝/权限拒绝/超时），期望 inaccessible+退出码2。 */
export function evaluateChannelStubs(channelFn = classifyFromChannel) {
  const stubs = [
    () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); },
    () => { throw Object.assign(new Error("permission denied"), { code: "EACCES" }); },
    () => { throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }); },
  ];
  const results = stubs.map((fetchValue) => channelFn(fetchValue));
  const passed = results.filter((r) => r.category === "inaccessible" && r.exitCode === 2).length;
  return { passed, total: stubs.length, results };
}

/**
 * 证伪变体 7 种（7301 §四.6 六种 + 7338 URL parser 归一化种）。
 * 每种必须被同一 fixture/契约判失败，任一蒙混过关自证无效。
 */
export function evaluateVariants(fixtures) {
  const variants = [
    { name: "恒输出 www-canonical", run: () => evaluateClassifier(fixtures, () => "www-canonical") },
    {
      name: "apex 误放行",
      run: () => evaluateClassifier(fixtures, (v) => (classify(v) === "apex" ? "www-canonical" : classify(v))),
    },
    {
      name: "slash 误杀",
      run: () => evaluateClassifier(fixtures, (v) =>
        classify(v) === "www-canonical-slash" ? "www-with-port-or-path" : classify(v)),
    },
    {
      name: "不去首尾空白",
      run: () => evaluateClassifier(fixtures, (v) =>
        typeof v === "string" && v !== v.trim() && v.trim() !== "" ? "unparseable" : classify(v)),
    },
    {
      name: "回显输入",
      run: () => evaluateClassifier(fixtures, classify, (c, v) => `${v ?? ""}\n${c}\n`),
    },
    {
      name: "通道失败归 empty-or-missing",
      run: () => {
        const stubs = evaluateChannelStubs((fetchValue) => {
          try {
            return { category: classify(fetchValue()), exitCode: 0 };
          } catch {
            return { category: "empty-or-missing", exitCode: 0 };
          }
        });
        return { passed: stubs.passed, total: stubs.total, failures: stubs.passed < stubs.total ? [{ id: "stub" }] : [] };
      },
    },
    {
      name: "URL parser 归一化判 canonical",
      run: () => evaluateClassifier(fixtures, (v) => {
        if (v === null || v.trim() === "") return "empty-or-missing";
        let url;
        try {
          url = new URL(v.trim());
        } catch {
          return "unparseable";
        }
        if (url.protocol === "https:" && url.hostname === "www.58q8.com" && url.port === "" &&
            (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash) {
          return url.pathname === "/" && v.trim().endsWith("/") ? "www-canonical-slash" : "www-canonical";
        }
        return classify(v);
      }),
    },
  ];
  return variants.map((variant) => {
    const result = variant.run();
    return { name: variant.name, rejected: result.failures.length > 0, failures: result.failures };
  });
}
