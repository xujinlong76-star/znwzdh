/**
 * 模型 JSON 容错解析。
 *
 * 背景（2026-12-14 William 报告插件市场 AI 生成失败「模型返回的 JSON 解析失败」）：
 * 旧提取只做「取第一个代码块，否则取首尾大括号」，以下真实模型输出形态全部解析失败：
 * - 思考过程 <think>…{示例}…</think> 混在正文前，首个大括号落在思考里；
 * - 说明文字带示例大括号，首尾拼接成非法 JSON；
 * - 代码围栏未闭合（输出被截断在围栏内）；
 * - 尾随逗号、// 注释、字符串内未转义换行；
 * - max_tokens 截断：字符串/括号未闭合。
 * 这里按「候选提取 → 逐个尝试 → 修复后重试」收敛，修不好才抛错，
 * 调用方再走一次模型修复重试（见 ai-config 的 callLlmJsonWithRepair）。
 */

/** 剥掉已闭合的 <think>…</think>；未闭合的开标签视为思考截断，丢弃其后到首个 { 前的内容由候选扫描处理。 */
function stripThinkBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, " ");
}

/**
 * 平衡括号扫描：从每个 { 起点按字符串/转义感知地找配平的 }，
 * 产出候选子串。未配平（截断）时产出到文末的候选，交给修复补齐。
 */
function balancedCandidates(text: string): string[] {
  const out: string[] = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < text.length; i++) {
      const ch = text[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    out.push(end === -1 ? text.slice(start) : text.slice(start, end + 1));
    if (out.length >= 24) break;
  }
  // 长候选优先：真正的清单通常是最长的那个对象，示例大括号很短。
  return out.sort((a, b) => b.length - a.length);
}

/** 代码围栏候选（含未闭合围栏）。 */
function fencedCandidates(text: string): string[] {
  const out: string[] = [];
  const closed = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let m: RegExpExecArray | null;
  while ((m = closed.exec(text)) !== null) {
    if (m[1]?.trim()) out.push(m[1].trim());
  }
  const open = /```(?:json)?\s*([\s\S]*)$/i.exec(text);
  if (open?.[1]?.trim() && !open[1].includes("```")) out.push(open[1].trim());
  return out;
}

/**
 * 单候选修复：去注释、去尾随逗号、转义字符串内裸控制字符、补齐截断闭合。
 * 全部单遍扫描、字符串感知，不用回溯正则（避免 ReDoS）。
 */
function repairCandidate(src: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (ch < " ") out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
      else out += ch;
      continue;
    }
    // 字符串外：注释剥离
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      // 尾随逗号：闭合前最后一个非空白字符是逗号则删掉
      out = out.replace(/,\s*$/, "");
      if (stack.length > 0) stack.pop();
    }
    out += ch;
  }
  if (inString) out += '"';
  out = out.replace(/,\s*$/, "");
  // 截断补齐：按栈逆序闭合；补齐前若悬着 "key": 或 "key" 无值，JSON 仍非法，
  // 交给调用方的模型修复重试，这里不臆造字段值。
  for (let i = stack.length - 1; i >= 0; i--) {
    out += stack[i] === "{" ? "}" : "]";
  }
  return out;
}

/**
 * 解析模型输出里的 JSON 对象。成功返回对象；全部候选都失败抛 SyntaxError。
 * 只接受对象（清单/画布都是对象），数组/标量视为无效候选继续找。
 */
export function parseModelJson(text: string): Record<string, unknown> {
  const cleaned = stripThinkBlocks(text ?? "").replace(/^﻿/, "");
  const candidates = [
    cleaned.trim(),
    ...fencedCandidates(cleaned),
    ...balancedCandidates(cleaned),
  ];
  const seen = new Set<string>();
  let lastError: unknown = null;
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    for (const attempt of [candidate, repairCandidate(candidate)]) {
      try {
        const parsed: unknown = JSON.parse(attempt);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new SyntaxError("模型输出中没有可解析的 JSON 对象");
}
