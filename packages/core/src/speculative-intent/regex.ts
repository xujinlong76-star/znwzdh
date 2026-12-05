/**
 * 正则表达式即时匹配与捕获组速览 (Regex Sandbox)。
 */
import type { SpeculativeIntentResult } from './types.ts'

/** 检测是否存在易引发灾难性回溯（ReDoS）的嵌套量词模式，如 (a+)+ 或 ([a-z]*)* */
function hasNestedQuantifierRisk(pattern: string): boolean {
  return regexHasReDoSRisk(parseRegexPattern(pattern));
}

/**
 * R90：正则 AST 结构解析守卫（2026-12-05，取代旧的启发式正则）。
 *
 * 旧守卫 `/\([^()]*[+*\}][^()]*\)\s*(?:[+*?]|\{\d+)/` 只认单层无嵌套括号，
 * `((a+)+)`、`((a|b)+)+`（嵌套分组）、`(a|a?)+`、`(a|aa)+`（交替 + 可选量词）
 * 全部漏检，且只在测试文本 > 24 字符时生效。
 *
 * 本守卫改为手写迷你正则解析器（无新依赖——树内无 regexp-tree /
 * safe-regex 可用），产出 seq/alt/group/look/quant/atom 五类节点后做结构判定：
 * - 重复量词（max > 1 或无界）的子节点可空 → 危险，如 (a?)+、(a*)*；
 * - 子节点内含任何量词（嵌套量词）→ 危险，如 (a+)+、((a|b)+)+；
 * - 子节点内含交替，且分支首字符集重叠或任一分支可空（歧义交替）→ 危险，
 *   如 (a|aa)+、(a|a?)+；(a|b)+ 分支不交叠、均不可空，判定安全；
 * - 风险判定递归进所有子节点（含零宽断言内部），fail-closed。
 *
 * 字符类 / `.` / `\d` 等首字符集记为通配（wild），与任何分支重叠——宁可
 * 误拦，不可漏放。解析器对非法结构保持宽容（落到字面量节点），永不抛错；
 * 调用点已先经 `new RegExp` 校验，非法模式到不了这里。
 */
type RegexFirstSet = { lits: Set<string>; wild: boolean };

type RegexNode =
  | { kind: "seq"; children: RegexNode[] }
  | { kind: "alt"; branches: RegexNode[] }
  | { kind: "group"; child: RegexNode }
  | { kind: "look"; child: RegexNode }
  | { kind: "quant"; child: RegexNode; min: number; max: number }
  | { kind: "atom"; first: RegexFirstSet; nullable: boolean };

function parseRegexPattern(pattern: string): RegexNode {
  let i = 0;
  const n = pattern.length;
  const literal = (ch: string): RegexNode => ({ kind: "atom", first: { lits: new Set([ch]), wild: false }, nullable: false });
  const zeroWidth = (): RegexNode => ({ kind: "atom", first: { lits: new Set(), wild: false }, nullable: true });
  const wild = (): RegexNode => ({ kind: "atom", first: { lits: new Set(), wild: true }, nullable: false });

  function parseAlt(): RegexNode {
    const branches: RegexNode[] = [parseSeq()];
    while (i < n && pattern[i] === "|") {
      i++;
      branches.push(parseSeq());
    }
    return branches.length === 1 ? branches[0]! : { kind: "alt", branches };
  }

  function parseSeq(): RegexNode {
    const children: RegexNode[] = [];
    while (i < n && pattern[i] !== "|" && pattern[i] !== ")") {
      const atom = parseAtomWithQuantifier();
      if (atom) children.push(atom);
    }
    return { kind: "seq", children };
  }

  function parseAtomWithQuantifier(): RegexNode | null {
    let atom = parseAtom();
    if (!atom) return null;
    // 量词：* + ? {n} {n,} {n,m}，后跟 ?（懒惰）或 +（占有）修饰
    while (i < n) {
      const ch = pattern[i]!;
      let min = -1;
      let max = -1;
      if (ch === "*") { min = 0; max = Infinity; i++; }
      else if (ch === "+") { min = 1; max = Infinity; i++; }
      else if (ch === "?") { min = 0; max = 1; i++; }
      else if (ch === "{") {
        const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i));
        if (!m) break;
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[2] === "" ? Infinity : Number(m[2]);
        i += m[0].length;
      } else break;
      // 懒惰 ? / 占有 + 修饰不改变回溯风险判定，直接跳过
      if (i < n && (pattern[i] === "?" || pattern[i] === "+")) i++;
      atom = { kind: "quant", child: atom, min, max };
    }
    return atom;
  }

  function parseAtom(): RegexNode | null {
    if (i >= n) return null;
    const ch = pattern[i]!;
    if (ch === "(") {
      i++;
      let look = false;
      if (pattern[i] === "?") {
        const next = pattern[i + 1];
        if (next === ":") { i += 2; }
        else if (next === "=" || next === "!") { look = true; i += 2; }
        else if (next === "<") {
          const nn = pattern[i + 2];
          if (nn === "=" || nn === "!") { look = true; i += 3; }
          else {
            // (?<name>...)：跳过名字直至 '>'
            i += 2;
            while (i < n && pattern[i] !== ">") i++;
            if (i < n) i++;
          }
        }
        else if (next === ">") { i += 2; } // (?>...) 原子组，按普通分组处理
        else {
          // (?flags:...) 或 (?flags)：跳过标志段
          i += 1;
          while (i < n && pattern[i] !== ":" && pattern[i] !== ")") i++;
          if (i < n && pattern[i] === ":") { i++; }
          else if (i < n && pattern[i] === ")") { i++; return zeroWidth(); }
        }
      }
      const inner = parseAlt();
      if (i < n && pattern[i] === ")") i++;
      return look ? { kind: "look", child: inner } : { kind: "group", child: inner };
    }
    if (ch === "[") {
      i++;
      if (i < n && pattern[i] === "^") i++;
      if (i < n && pattern[i] === "]") i++; // 首字符 ] 按字面量
      while (i < n) {
        if (pattern[i] === "\\") i += 2;
        else if (pattern[i] === "]") { i++; break; }
        else i++;
      }
      return wild();
    }
    if (ch === "\\") {
      i++;
      if (i >= n) return literal("\\");
      const e = pattern[i]!;
      i++;
      if (e === "b" || e === "B") return zeroWidth(); // 词边界（类外）
      if (e === "d" || e === "D" || e === "w" || e === "W" || e === "s" || e === "S") return wild();
      if (e === "p" || e === "P" || e === "x" || e === "u") {
        // \p{...} / \x41 / \u{...}：匹配字符未知，按通配处理
        if (i < n && pattern[i] === "{") { while (i < n && pattern[i] !== "}") i++; if (i < n) i++; }
        else { while (i < n && /[0-9a-fA-F]/.test(pattern[i]!)) i++; }
        return wild();
      }
      if (e >= "1" && e <= "9") return wild(); // 反向引用：匹配内容未知，按通配处理
      if (e === "k") {
        while (i < n && pattern[i] !== ">") i++;
        if (i < n) i++;
        return wild();
      }
      if (e === "0" || e === "c") {
        if (i < n) i++;
        return wild();
      }
      return literal(e); // \n \t \. \\ \/ 等：按单字符字面量
    }
    if (ch === ".") { i++; return wild(); }
    if (ch === "^" || ch === "$") { i++; return zeroWidth(); }
    i++;
    return literal(ch);
  }

  return parseAlt();
}

function regexFirstSet(node: RegexNode): RegexFirstSet {
  switch (node.kind) {
    case "atom": return node.first;
    case "seq": {
      const out: RegexFirstSet = { lits: new Set(), wild: false };
      for (const c of node.children) {
        const f = regexFirstSet(c);
        for (const l of f.lits) out.lits.add(l);
        if (f.wild) out.wild = true;
        if (!regexNullable(c)) break;
      }
      return out;
    }
    case "alt": {
      const out: RegexFirstSet = { lits: new Set(), wild: false };
      for (const b of node.branches) {
        const f = regexFirstSet(b);
        for (const l of f.lits) out.lits.add(l);
        if (f.wild) out.wild = true;
      }
      return out;
    }
    case "group": return regexFirstSet(node.child);
    case "look": return { lits: new Set(), wild: false };
    case "quant": return regexFirstSet(node.child);
  }
}

function regexNullable(node: RegexNode): boolean {
  switch (node.kind) {
    case "atom": return node.nullable;
    case "seq": return node.children.every(regexNullable);
    case "alt": return node.branches.some(regexNullable);
    case "group": return regexNullable(node.child);
    case "look": return true;
    case "quant": return node.min === 0 || regexNullable(node.child);
  }
}

function regexContainsQuantifier(node: RegexNode): boolean {
  switch (node.kind) {
    case "atom": return false;
    case "seq": return node.children.some(regexContainsQuantifier);
    case "alt": return node.branches.some(regexContainsQuantifier);
    case "group": case "look": return regexContainsQuantifier(node.child);
    case "quant": return true;
  }
}

function regexFirstSetsOverlap(a: RegexFirstSet, b: RegexFirstSet): boolean {
  if (a.wild || b.wild) return true;
  for (const l of a.lits) if (b.lits.has(l)) return true;
  return false;
}

function regexHasAmbiguousAlternation(node: RegexNode): boolean {
  switch (node.kind) {
    case "alt": {
      const branches = node.branches;
      for (let x = 0; x < branches.length; x++) {
        for (let y = x + 1; y < branches.length; y++) {
          if (regexFirstSetsOverlap(regexFirstSet(branches[x]!), regexFirstSet(branches[y]!))) return true;
          if (regexNullable(branches[x]!) && regexNullable(branches[y]!)) return true;
        }
        if (regexHasAmbiguousAlternation(branches[x]!)) return true;
      }
      return false;
    }
    case "seq": return node.children.some(regexHasAmbiguousAlternation);
    case "group": case "look": return regexHasAmbiguousAlternation(node.child);
    case "quant": return regexHasAmbiguousAlternation(node.child);
    case "atom": return false;
  }
}

function regexIsRiskyQuantifier(node: Extract<RegexNode, { kind: "quant" }>): boolean {
  // 只重复 ≥2 次才有回溯放大：? / {0,1} / {1} 不重复，无灾难性回溯
  if (node.max <= 1) return false;
  const child = node.child;
  if (regexNullable(child)) return true;
  if (regexContainsQuantifier(child)) return true;
  if (regexHasAmbiguousAlternation(child)) return true;
  return false;
}

function regexHasReDoSRisk(node: RegexNode): boolean {
  switch (node.kind) {
    case "quant": return regexIsRiskyQuantifier(node) || regexHasReDoSRisk(node.child);
    case "seq": return node.children.some(regexHasReDoSRisk);
    case "alt": return node.branches.some(regexHasReDoSRisk);
    case "group": case "look": return regexHasReDoSRisk(node.child);
    case "atom": return false;
  }
}

/** 模式是否含量词（长文本同步求值门限用）。 */
function hasAnyQuantifier(pattern: string): boolean {
  return regexContainsQuantifier(parseRegexPattern(pattern));
}

export function tryParseRegex(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  // 长度上限：防止在搜索框逐击键执行超长正则导致主线程卡死（DoS）
  if (trimmed.length > 512) return null;
  let pattern = '';
  let flags = '';
  let testText = '';

  const explicit = trimmed.match(/^(?:regex|regexp):\s*(.+)$/i);
  if (explicit) {
    const rest = explicit[1]!.trim();
    const slashMatch = rest.match(/^\/((?:\\\/|[^\/])+)\/([gimsuy]*)(?:\s+(.*))?$/);
    if (slashMatch) {
      pattern = slashMatch[1]!;
      flags = slashMatch[2] || '';
      testText = slashMatch[3] || '';
    } else {
      const quoteMatch = rest.match(/^"([^"]+)"(?:\s+(.*))?$/) || rest.match(/^'([^']+)'(?:\s+(.*))?$/);
      if (quoteMatch) {
        pattern = quoteMatch[1]!;
        testText = quoteMatch[2] || '';
      } else {
        const spaceIdx = rest.indexOf(' ');
        if (spaceIdx > 0) {
          pattern = rest.slice(0, spaceIdx);
          testText = rest.slice(spaceIdx + 1).trim();
        } else {
          pattern = rest;
        }
      }
    }
  } else {
    // 隐式匹配：必须是 /pattern/flags [testText] 形式
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('//')) {
      return null;
    }
    const slashMatch = trimmed.match(/^\/((?:\\\/|[^\/])+)\/([gimsuy]*)(?:\s+(.*))?$/);
    if (!slashMatch) return null;
    pattern = slashMatch[1]!;
    flags = slashMatch[2] || '';
    testText = slashMatch[3] || '';
  }

  if (!pattern || pattern.length > 256) return null;

  try {
    const rx = new RegExp(pattern, flags);
    let captureCount = 0;
    try {
      const emptyExec = new RegExp(pattern + '|', flags).exec('');
      captureCount = emptyExec ? emptyExec.length - 1 : 0;
    } catch {
      // 容错降级
    }

    if (testText) {
      // R90：守卫对所有长度生效（旧 `testText.length > 24` 门槛已去掉，短文本
      // 同样拦截）；测试文本 > 64 字符且模式含量词时一律拒绝同步求值。
      const risky = hasNestedQuantifierRisk(pattern);
      const longTextWithQuantifier = testText.length > 64 && hasAnyQuantifier(pattern);
      if (risky || longTextWithQuantifier) {
        return {
          type: 'regex',
          title: 'RegExp 回溯风险保护已触发',
          subtitle: `模式: /${pattern}/${flags}`,
          previewValue: risky
            ? '⚠️ 检测到可能引发灾难性回溯的正则结构（嵌套量词/歧义交替），已阻断同步求值以防止主线程卡死 (ReDoS)。'
            : '⚠️ 测试文本较长且模式含量词，已阻断同步求值以防止主线程卡死 (ReDoS)；请缩短测试文本后重试。',
          actionLabel: '复制正则模式',
          copyValue: `/${pattern}/${flags}`,
        };
      }
      const match = rx.exec(testText);
      const isMatch = match !== null;
      const matchedStr = isMatch ? match[0] : '';
      const groups = isMatch ? match.slice(1) : [];
      const namedGroups = (isMatch && match.groups) ? match.groups : null;

      let preview = '';
      if (isMatch) {
        preview = `✅ 匹配成功: "${matchedStr}"`;
        if (groups.length > 0) {
          preview += '\n捕获组:\n' + groups.map((g, i) => `  Group ${i + 1}: "${g ?? ''}"`).join('\n');
        }
        if (namedGroups && Object.keys(namedGroups).length > 0) {
          preview += '\n命名组:\n' + Object.entries(namedGroups).map(([k, v]) => `  ${k}: "${v ?? ''}"`).join('\n');
        }
      } else {
        preview = `❌ 未匹配到任何内容\n模式: /${pattern}/${flags}\n目标文本: "${testText}"`;
      }

      return {
        type: 'regex',
        title: isMatch ? `RegExp 匹配成功 (${groups.length} 捕获组)` : 'RegExp 未命中目标文本',
        subtitle: `模式: /${pattern}/${flags} | 目标: "${testText.slice(0, 30)}${testText.length > 30 ? '...' : ''}"`,
        previewValue: preview,
        actionLabel: '复制匹配结果',
        copyValue: isMatch ? matchedStr : preview,
        details: {
          '模式': `/${pattern}/${flags}`,
          '测试文本': testText,
          '判定': isMatch ? '✅ 匹配成功' : '❌ 未命中',
          '捕获组数': String(captureCount),
        },
      };
    } else {
      const preview = `模式: /${pattern}/${flags}\n语法检查: 合法\n捕获组数量: ${captureCount}\n提示: 在正则后输入空格和测试字符串即可原地测试匹配`;
      return {
        type: 'regex',
        title: 'RegExp 正则表达式语法有效',
        subtitle: `模式: /${pattern}/${flags} (${captureCount} 捕获组)`,
        previewValue: preview,
        actionLabel: '复制正则模式',
        copyValue: `/${pattern}/${flags}`,
        details: {
          '模式': `/${pattern}/${flags}`,
          '修饰符': flags || '(无)',
          '语法状态': '合法',
          '捕获组数': String(captureCount),
        },
      };
    }
  } catch (err) {
    if (explicit) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        type: 'regex',
        title: 'RegExp 正则表达式语法错误',
        subtitle: `模式: ${pattern}`,
        previewValue: `语法错误: ${msg}`,
        actionLabel: '复制错误详情',
        copyValue: msg,
        details: {
          '模式': pattern,
          '语法状态': '❌ 语法错误',
        },
      };
    }
    return null;
  }
}
