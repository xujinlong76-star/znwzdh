// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/speculative-intent/arithmetic.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 纯算术表达式求值器：递归下降，不执行任何 JS。
 *
 * 支持 + - * / % ^、括号、小数与一元正负号；^ 右结合，优先级高于乘除。
 * 任何非法字符、除零/溢出等非有限结果都返回 null。
 */

const WHITESPACE = /\s/;

/**
 * 求值纯算术表达式（递归下降，不执行任何 JS）。
 * 支持 + - * / % ^、括号、小数与一元正负号，^ 右结合。
 * @param input 表达式字符串
 * @returns 计算结果；非法字符、除零/溢出等非有限结果返回 null
 */
export function evaluateArithmeticExpression(input: string): number | null {
  // 长度上限与 overlay tryParseMath 口径对齐（256）：递归下降无深度守卫，
  // 超长深嵌套（括号/一元号/指数链）会爆栈抛 RangeError，违反返回 null 契约。
  if (input.length > 256) return null;
  const s = input;
  let i = 0;

  const skip = (): void => {
    while (i < s.length && WHITESPACE.test(s[i]!)) i++;
  };

  const parsePrimary = (): number | null => {
    skip();
    if (s[i] === "(") {
      i++;
      const value = parseExpression();
      skip();
      if (value === null || s[i] !== ")") return null;
      i++;
      return value;
    }

    const start = i;
    let dot = false;
    while (i < s.length) {
      const c = s[i]!;
      if (c >= "0" && c <= "9") {
        i++;
        continue;
      }
      if (c === "." && !dot) {
        dot = true;
        i++;
        continue;
      }
      break;
    }
    if (i === start) return null;
    const value = Number(s.slice(start, i));
    return Number.isFinite(value) ? value : null;
  };

  const parsePower = (): number | null => {
    const base = parsePrimary();
    if (base === null) return null;
    skip();
    if (s[i] !== "^") return base;
    i++;
    const exponent = parseUnary();
    if (exponent === null) return null;
    const value = base ** exponent;
    return Number.isFinite(value) ? value : null;
  };

  const parseUnary = (): number | null => {
    skip();
    if (s[i] === "+" || s[i] === "-") {
      const sign = s[i] === "-" ? -1 : 1;
      i++;
      const value = parseUnary();
      return value === null ? null : sign * value;
    }
    return parsePower();
  };

  const parseTerm = (): number | null => {
    let value = parseUnary();
    if (value === null) return null;
    for (;;) {
      skip();
      const op = s[i];
      if (op !== "*" && op !== "/" && op !== "%") break;
      i++;
      const right = parseUnary();
      if (right === null) return null;
      value = op === "*" ? value * right : op === "/" ? value / right : value % right;
    }
    return value;
  };

  const parseExpression = (): number | null => {
    let value = parseTerm();
    if (value === null) return null;
    for (;;) {
      skip();
      const op = s[i];
      if (op !== "+" && op !== "-") break;
      i++;
      const right = parseTerm();
      if (right === null) return null;
      value = op === "+" ? value + right : value - right;
    }
    return value;
  };

  // parseExpression 会先调用 parseTerm -> parseUnary -> parsePower -> parsePrimary，
  // 这里是函数声明提升后的实际入口；把定义放在最后避免循环引用歧义。
  const result = parseExpression();
  skip();
  if (result === null || i !== s.length || !Number.isFinite(result)) return null;
  return result;
}

/**
 * 把算术结果格式化成人读文本。
 *
 * 不能用 `toFixed(4).replace(/\.?0+$/, '')` 直接收尾：1/100000 = 0.00001
 * 会得到空串，负数则只剩一个 "-" —— 预览卡片看起来像计算失败。
 * 小于 1e-4 的非零结果改用有效数字表示。
 */
export function formatArithmeticResult(result: number): string {
  if (Number.isInteger(result)) return result.toString();
  if (Math.abs(result) < 0.0001) return Number(result.toPrecision(4)).toString();
  return result.toFixed(4).replace(/\.?0+$/, "");
}
