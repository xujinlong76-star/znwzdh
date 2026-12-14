/**
 * Resilient extraction and repair utilities for JSON objects returned by LLMs.
 *
 * Handles common LLM formatting defects:
 * - Leading/trailing prose, `<think>` / `<thought>` / `<reasoning>` blocks
 * - Closed or truncated Markdown code fences (e.g. missing closing ```)
 * - Multiple JSON/code blocks or `{...}` braces inside surrounding text
 * - `//` and `/* ... *\/` comments, trailing commas, invalid `\'` escapes, and raw newlines/tabs inside strings
 * - Optional best-effort closing of truncated JSON outputs
 */

const ZERO_WIDTH_AND_BOM = /^[\uFEFF\u200B-\u200D\u2060]+|[\u200B-\u200D\u2060]+$/g;
const CLOSED_THINK_TAGS = /<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>/gi;
const UNCLOSED_THINK_PREFIX = /^\s*<(?:think|thought|reasoning)>[\s\S]*?(?=```|\{)/i;
const OPENING_THINK_TAG = /<\/?(?:think|thought|reasoning)>/gi;
const CLOSED_CODE_FENCE = /```(?:jsonc?|json5|javascript|js)?[ \t]*\r?\n?([\s\S]*?)```/gi;
const OPENING_CODE_FENCE = /```(?:jsonc?|json5|javascript|js)?[ \t]*(?:\r?\n|$)/gi;

export interface ParseLlmJsonOptions {
  /** Whether to attempt closing unclosed brackets/strings for truncated outputs. */
  allowTruncatedRepair?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strip BOM, zero-width characters, and model reasoning tags (`<think>`, `<thought>`, `<reasoning>`).
 */
export function stripReasoningAndNoise(raw: string): string {
  let cleaned = raw.replace(ZERO_WIDTH_AND_BOM, "");
  cleaned = cleaned.replace(CLOSED_THINK_TAGS, "");
  cleaned = cleaned.replace(UNCLOSED_THINK_PREFIX, "");
  cleaned = cleaned.replace(OPENING_THINK_TAG, "");
  return cleaned.trim();
}

/**
 * Scan string-aware balanced top-level `{ ... }` segments outside strings.
 * Returns complete objects and (optionally) the trailing unclosed object slice.
 */
function scanTopLevelBracedSlices(text: string): {
  complete: string[];
  unclosedTail: string | null;
} {
  const complete: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          complete.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return {
    complete,
    unclosedTail: depth > 0 && start !== -1 ? text.slice(start) : null,
  };
}

/**
 * Collect ordered JSON extraction candidates from raw model output.
 */
export function collectJsonCandidates(rawText: string): string[] {
  const cleaned = stripReasoningAndNoise(rawText);
  if (!cleaned) return [];

  const seen = new Set<string>();
  const ordered: string[] = [];
  const pushCandidate = (s: string | null | undefined) => {
    const trimmed = s?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };

  // 1. Complete markdown code blocks (prefer later/richer JSON object blocks first)
  const fencedBlocks: string[] = [];
  let match: RegExpExecArray | null;
  CLOSED_CODE_FENCE.lastIndex = 0;
  while ((match = CLOSED_CODE_FENCE.exec(cleaned)) !== null) {
    if (match[1]) fencedBlocks.push(match[1].trim());
  }
  const objectFences = fencedBlocks.filter((b) => b.includes("{"));
  const preferredFences = objectFences.filter(
    (b) => b.includes('"manifest"') || b.includes('"widgets"'),
  );
  for (const b of preferredFences.reverse()) pushCandidate(b);
  for (const b of objectFences.reverse()) pushCandidate(b);

  // 2. Unclosed markdown code fence (common when response is truncated mid-output)
  OPENING_CODE_FENCE.lastIndex = 0;
  let lastOpenEnd = -1;
  while ((match = OPENING_CODE_FENCE.exec(cleaned)) !== null) {
    lastOpenEnd = match.index + match[0].length;
  }
  if (lastOpenEnd !== -1) {
    const afterFence = cleaned.slice(lastOpenEnd).trim();
    if (afterFence && !afterFence.includes("```")) {
      pushCandidate(afterFence);
    }
  }

  // 3. String-aware balanced `{ ... }` slices (longest first so `{manifest...}` beats `{示例}`)
  const { complete, unclosedTail } = scanTopLevelBracedSlices(cleaned);
  const sortedComplete = [...complete].sort((a, b) => b.length - a.length);
  for (const slice of sortedComplete) pushCandidate(slice);

  // 4. Trimmed full text (covers bare JSON or fenced content after stripping)
  pushCandidate(cleaned);

  // 5. Unclosed `{ ...` tail for truncated output recovery
  if (unclosedTail) pushCandidate(unclosedTail);

  return ordered;
}

/**
 * Repair non-strict JSON issues in a string-aware pass:
 * - Strips `//` and `/* ... *\/` comments outside strings
 * - Escapes raw newlines/CR/tabs/control chars inside strings
 * - Fixes invalid backslash escapes inside strings (e.g. `\'`)
 * - Removes trailing commas before `}` or `]` outside strings
 */
export function repairCommonJsonIssues(input: string): string {
  // Pass 1: strip comments outside strings + normalize escapes/control chars inside strings
  let pass1 = "";
  let inString = false;
  let escape = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    const next = input[i + 1];

    if (inString) {
      if (escape) {
        escape = false;
        if ('"\\/bfnrtu'.includes(ch)) {
          pass1 += "\\" + ch;
        } else if (ch === "'") {
          pass1 += "'";
        } else {
          pass1 += "\\\\" + ch;
        }
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        pass1 += ch;
        continue;
      }
      if (ch === "\r") {
        if (next === "\n") i += 1;
        pass1 += "\\n";
        continue;
      }
      if (ch === "\n") {
        pass1 += "\\n";
        continue;
      }
      if (ch === "\t") {
        pass1 += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        pass1 += " ";
        continue;
      }
      pass1 += ch;
      continue;
    }

    // Outside string
    if (ch === '"') {
      inString = true;
      pass1 += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") i += 1;
      pass1 += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    if (ch === "\u00A0") {
      pass1 += " ";
      continue;
    }
    pass1 += ch;
  }

  if (escape) {
    pass1 += "\\\\";
  }

  // Pass 2: remove trailing commas before `}` or `]` outside strings
  let pass2 = "";
  inString = false;
  escape = false;
  for (let i = 0; i < pass1.length; i += 1) {
    const ch = pass1[i]!;
    if (inString) {
      pass2 += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      pass2 += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < pass1.length && /\s/.test(pass1[j]!)) j += 1;
      if (pass1[j] === "}" || pass1[j] === "]") {
        continue;
      }
    }
    pass2 += ch;
  }

  return pass2.trim();
}

function closeOpenDelimiters(fragment: string): string {
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  let out = fragment.replace(/,\s*$/, "");

  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i]!;
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === "[") {
      stack.push("]");
    } else if ((ch === "}" || ch === "]") && stack.length > 0 && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }

  if (inString) {
    if (escape) out = out.slice(0, -1);
    out += '"';
  }
  out = out.replace(/,\s*$/, "");
  while (stack.length > 0) {
    out += stack.pop();
  }
  return out;
}

/**
 * Best-effort recovery for a JSON object truncated mid-stream (e.g. hitting `max_tokens`).
 */
export function repairTruncatedJsonObject(input: string): Record<string, unknown> | null {
  const repaired = repairCommonJsonIssues(input);
  const start = repaired.indexOf("{");
  if (start === -1) return null;
  const work = repaired.slice(start);

  // Try closing directly first (works when cut inside a string value or after a value),
  // then progressively peel back to earlier structural boundaries (`,`, `{`, `[`) outside strings.
  const boundaries: number[] = [];
  let inString = false;
  let escape = false;
  for (let i = 0; i < work.length; i += 1) {
    const ch = work[i]!;
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "," || ch === "{" || ch === "[") {
      boundaries.push(i + (ch === "," ? 0 : 1));
    }
  }

  const attempts = [work.length, ...boundaries.reverse().slice(0, 12)];
  for (const end of attempts) {
    const candidate = closeOpenDelimiters(work.slice(0, end));
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // Try earlier boundary
    }
  }
  return null;
}

/**
 * Parse a JSON object from LLM text output with multi-strategy extraction and repair.
 * Returns `null` when no valid JSON object can be recovered.
 */
export function parseLlmJsonObject(
  rawText: string,
  options: ParseLlmJsonOptions = {},
): Record<string, unknown> | null {
  if (typeof rawText !== "string" || !rawText.trim()) return null;

  const candidates = collectJsonCandidates(rawText);

  for (const candidate of candidates) {
    try {
      const direct = JSON.parse(candidate) as unknown;
      if (isPlainObject(direct)) return direct;
    } catch {
      // Continue to light syntax repair
    }

    const repaired = repairCommonJsonIssues(candidate);
    if (repaired && repaired !== candidate) {
      try {
        const parsed = JSON.parse(repaired) as unknown;
        if (isPlainObject(parsed)) return parsed;
      } catch {
        // Try next candidate
      }
    }
  }

  if (options.allowTruncatedRepair) {
    for (const candidate of candidates) {
      const recovered = repairTruncatedJsonObject(candidate);
      if (recovered) return recovered;
    }
  }

  return null;
}
