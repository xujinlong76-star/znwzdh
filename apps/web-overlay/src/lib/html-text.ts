/**
 * 纯文本剥标签辅助（无 DOM 依赖，可在 node 里直接单测）。
 *
 * 单次正则 `.replace(/<[^>]+>/g, '')` 有两处硬伤（CodeQL #138/#139「不完整
 * 的多字符清理」）：
 * 1. 引号盲区：`<a title="x>y">正文</a>` 会在属性内的 `>` 处提前截断，真实
 *    文本被吞、残留 `y">` 碎片；
 * 2. 拼接复活：嵌套标签经一次删除后，外层残片可能拼成新的标签形子串。
 *
 * 这里是单遍状态机：逐字符扫描，只把 `<` 后跟字母 / `/` / `!` / `?` 的才当
 * 标签开头（`a < b` 这种纯文本小于号原样保留），标签内引号里的 `>` 不闭合
 * 标签，未闭合标签丢弃剩余部分。一次扫描即干净，不存在“删完再拼活”的
 * 中间态，线性时间、无回溯。
 */
export function stripHtmlTags(text: string): string {
  const out: string[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    const ch = text[i]
    if (ch !== '<') {
      out.push(ch)
      i++
      continue
    }
    // `<` 后不是字母 / `/` / `!` / `?`：是纯文本小于号，原样保留。
    const next = text[i + 1]
    // Prevent malformed adjacent angle brackets from assembling a fresh tag token.
    if (next === '<' && /[A-Za-z/?!]/.test(text[i + 2] ?? '')) {
      out.push('&lt;')
      i++
      continue
    }
    if (next === undefined || !/[A-Za-z/?!]/.test(next)) {
      out.push(ch)
      i++
      continue
    }
    // 扫描到配对的 `>`，引号内的 `>` 不闭合标签。
    let j = i + 1
    let quote: string | null = null
    while (j < n) {
      const c = text[j]
      if (quote) {
        if (c === quote) quote = null
      } else if (c === '"' || c === "'") {
        quote = c
      } else if (c === '>') {
        break
      }
      j++
    }
    if (j >= n) break // 未闭合标签：丢弃剩余部分
    i = j + 1
  }
  return out.join('').trim()
}


type HtmlMetadataTag = {
  name: string;
  closing: boolean;
  end: number;
  attrs: Map<string, string>;
};

type HeadContext = "fragment" | "before-head" | "in-head" | "after-head" | "in-body";

const HEAD_CONTENT_TAGS = new Set([
  "base", "basefont", "bgsound", "link", "meta", "title", "noscript",
  "noframes", "style", "script", "template",
]);

// Template contents are inert; descendants may establish their own raw-text state.
const TEMPLATE_RAW_TEXT_TAGS = new Set([
  "script", "style", "noscript", "noframes", "title", "textarea", "xmp", "iframe", "noembed",
]);
/** Parse one tag without treating a quoted '>' as the tag terminator. */
function readHtmlMetadataTag(source: string, start: number): HtmlMetadataTag | null {
  if (source[start] !== "<" || source[start + 1] === "!" || source[start + 1] === "?") return null;
  let cursor = start + 1;
  let closing = false;
  if (source[cursor] === "/") { closing = true; cursor += 1; }
  const nameStart = cursor;
  while (cursor < source.length && /[A-Za-z0-9:-]/.test(source[cursor]!)) cursor += 1;
  if (cursor === nameStart) return null;
  const name = source.slice(nameStart, cursor).toLowerCase();
  const attrs = new Map<string, string>();

  if (closing) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    return source[cursor] === ">" ? { name, closing, end: cursor, attrs } : null;
  }
  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    if (source[cursor] === ">") return { name, closing, end: cursor, attrs };
    if (source[cursor] === "/" && source[cursor + 1] === ">") return { name, closing, end: cursor + 1, attrs };
    if (source[cursor] === "<") return null;

    const attrStart = cursor;
    while (cursor < source.length && !/[\s=/>]/.test(source[cursor]!) && source[cursor] !== "<") cursor += 1;
    if (cursor === attrStart) return null;
    const attrName = source.slice(attrStart, cursor).toLowerCase();
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    let value = "";
    if (source[cursor] === "=") {
      cursor += 1;
      while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
      const quote = source[cursor];
      if (quote === '"' || quote === "'") {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < source.length && source[cursor] !== quote) cursor += 1;
        if (cursor >= source.length) return null;
        value = source.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < source.length && !/[\s>]/.test(source[cursor]!) &&
          !(source[cursor] === "/" && source[cursor + 1] === ">")) {
          if (source[cursor] === "<") return null;
          cursor += 1;
        }
        value = source.slice(valueStart, cursor);
      }
    }
    if (!attrs.has(attrName)) attrs.set(attrName, value);
  }
  return null;
}

/** Skip a declaration/DOCTYPE without interpreting quoted or internal-subset markup. */
function skipHtmlDeclaration(source: string, start: number): number {
  let cursor = start + 2;
  let quote = "";
  let subsetDepth = 0;
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (!quote && source.startsWith("<!--", cursor)) {
      const commentEnd = source.indexOf("-->", cursor + 4);
      if (commentEnd < 0) return source.length;
      cursor = commentEnd + 3;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[") {
      subsetDepth += 1;
    } else if (char === "]" && subsetDepth > 0) {
      subsetDepth -= 1;
    } else if (char === ">" && subsetDepth === 0) {
      return cursor + 1;
    }
    cursor += 1;
  }
  return source.length;
}

/** Skip a processing instruction, honoring quotes so embedded '?>' is inert. */
function skipHtmlProcessingInstruction(source: string, start: number): number {
  let cursor = start + 2;
  let quote = "";
  while (cursor < source.length) {
    const char = source[cursor]!;
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "?" && source[cursor + 1] === ">") {
      return cursor + 2;
    }
    cursor += 1;
  }
  return source.length;
}

/** Find a valid raw-text end tag; apparent markup inside the element is never scanned. */
function findRawTextEnd(source: string, lowerSource: string, name: string, from: number): number {
  let closeAt = lowerSource.indexOf(`</${name}`, from);
  while (closeAt >= 0) {
    const closingTag = readHtmlMetadataTag(source, closeAt);
    if (closingTag?.closing && closingTag.name === name) return closingTag.end + 1;
    closeAt = lowerSource.indexOf(`</${name}`, closeAt + 2);
  }
  return -1;
}

function isHeadContext(context: HeadContext): boolean {
  return context === "fragment" || context === "before-head" || context === "in-head";
}

/** Single forward scan over a bounded document prefix; only head metadata is trusted. */
function scanHtmlMetadataTags(source: string): {
  titleRaw: string | null;
  meta: Array<Map<string, string>>;
} {
  let cursor = 0;
  let titleRaw: string | null = null;
  const meta: Array<Map<string, string>> = [];
  const lowerSource = source.toLowerCase();
  let context: HeadContext = "fragment";
  let templateDepth = 0;

  while (cursor < source.length) {
    const open = source.indexOf("<", cursor);
    if (open < 0) break;
    if (templateDepth === 0 && source.slice(cursor, open).trim() && isHeadContext(context)) {
      context = "in-body";
    }

    if (source.startsWith("<!--", open)) {
      const commentEnd = source.indexOf("-->", open + 4);
      if (commentEnd < 0) break;
      cursor = commentEnd + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const cdataEnd = source.indexOf("]]>", open + 9);
      if (cdataEnd < 0) break;
      cursor = cdataEnd + 3;
      continue;
    }
    if (source[open + 1] === "!") {
      cursor = skipHtmlDeclaration(source, open);
      continue;
    }
    if (source[open + 1] === "?") {
      cursor = skipHtmlProcessingInstruction(source, open);
      continue;
    }

    const tag = readHtmlMetadataTag(source, open);
    if (!tag) {
      if (/[A-Za-z]/.test(source[open + 1] ?? "") || source[open + 1] === "/") break;
      cursor = open + 1;
      continue;
    }

    if (tag.name === "template") {
      if (tag.closing) templateDepth = Math.max(0, templateDepth - 1);
      else templateDepth += 1;
      cursor = tag.end + 1;
      continue;
    }

    // Template contents are inert for metadata purposes, including nested templates.
    // Ignore all nested head/body tokens until the matching template close.
    if (templateDepth > 0) {
      if (!tag.closing && tag.name === "plaintext") {
        break;
      }
      if (!tag.closing && TEMPLATE_RAW_TEXT_TAGS.has(tag.name)) {
        const end = findRawTextEnd(source, lowerSource, tag.name, tag.end + 1);
        if (end < 0) break;
        cursor = end;
      } else {
        cursor = tag.end + 1;
      }
      continue;
    }

    if (tag.name === "html" && !tag.closing && context === "fragment") {
      context = "before-head";
    } else if (tag.name === "head") {
      if (tag.closing) {
        if (context === "in-head" || context === "before-head") context = "after-head";
      } else if (context === "fragment" || context === "before-head") {
        context = "in-head";
      }
    } else if (tag.name === "body") {
      context = "in-body";
    }

    // noscript is deliberately treated as raw text in both head and body. This is
    // conservative across scripting modes and prevents fallback markup spoofing.
    if (!tag.closing && tag.name === "noscript") {
      const end = findRawTextEnd(source, lowerSource, "noscript", tag.end + 1);
      if (end < 0) break;
      cursor = end;
      continue;
    }

    if (!tag.closing && (tag.name === "script" || tag.name === "style" || tag.name === "noframes")) {
      const end = findRawTextEnd(source, lowerSource, tag.name, tag.end + 1);
      if (end < 0) break;
      cursor = end;
      continue;
    }

    const inHead = isHeadContext(context);
    if (!tag.closing && tag.name === "meta" && inHead) {
      meta.push(tag.attrs);
    }

    if (!tag.closing && tag.name === "title" && titleRaw === null && inHead) {
      const contentStart = tag.end + 1;
      let inner = contentStart;
      let segmentStart = contentStart;
      const titleParts: string[] = [];
      let closed = false;
      while (inner < source.length) {
        const candidate = source.indexOf("<", inner);
        if (candidate < 0) break;
        if (source.startsWith("<!--", candidate)) {
          const commentEnd = source.indexOf("-->", candidate + 4);
          if (commentEnd < 0) break;
          titleParts.push(source.slice(segmentStart, candidate));
          inner = commentEnd + 3;
          segmentStart = inner;
          continue;
        }
        const nested = readHtmlMetadataTag(source, candidate);
        if (nested?.closing && nested.name === "title") {
          titleParts.push(source.slice(segmentStart, candidate));
          titleRaw = titleParts.join("");
          cursor = nested.end + 1;
          closed = true;
          break;
        }
        if (!nested) {
          if (/[A-Za-z]/.test(source[candidate + 1] ?? "") || source[candidate + 1] === "/") break;
          inner = candidate + 1;
        } else {
          inner = nested.end + 1;
        }
      }
      if (!closed) break;
      continue;
    }

    // In HTML documents, any non-head element implicitly closes an open head.
    // This also handles malformed <head><div>...<meta spoof=... sequences.
    if (!tag.closing && isHeadContext(context) &&
      !HEAD_CONTENT_TAGS.has(tag.name) && tag.name !== "html" && tag.name !== "head") {
      context = "in-body";
    }

    cursor = tag.end + 1;
  }
  return { titleRaw, meta };
}

const BASIC_HTML_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
};

/** Decode exactly one entity layer, then use the shared single-pass tag stripper. */
function cleanMetadataText(raw: string, maxLength: number): string {
  const decoded = raw.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (match, name: string) =>
    BASIC_HTML_ENTITIES[name.toLowerCase()] ?? match,
  );
  return stripHtmlTags(decoded).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function extractHtmlPageMetadata(html: string): {
  title: string | null;
  description: string | null;
  keywords: string | null;
} {
  const scanned = scanHtmlMetadataTags((html || "").slice(0, 65536));
  const title = scanned.titleRaw ? cleanMetadataText(scanned.titleRaw, 120) : null;
  const findMeta = (key: "name" | "property", value: string): string | null => {
    for (const attrs of scanned.meta) {
      if ((attrs.get(key) ?? "").toLowerCase() !== value) continue;
      const cleaned = cleanMetadataText(attrs.get("content") ?? "", 260);
      if (cleaned) return cleaned;
    }
    return null;
  };
  const description = findMeta("name", "description") ??
    findMeta("property", "og:description") ??
    findMeta("name", "twitter:description");
  return { title, description, keywords: findMeta("name", "keywords") };
}
