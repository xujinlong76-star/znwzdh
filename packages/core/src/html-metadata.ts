import { stripHtmlTags } from "./bookmark-parser.ts";

type HtmlMetadataTag = {
  name: string;
  closing: boolean;
  end: number;
  attrs: Map<string, string>;
};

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

/** Single forward scan over a bounded document prefix. */
function scanHtmlMetadataTags(source: string): {
  titleRaw: string | null;
  meta: Array<Map<string, string>>;
} {
  let cursor = 0;
  let titleRaw: string | null = null;
  const meta: Array<Map<string, string>> = [];
  const lowerSource = source.toLowerCase();
  while (cursor < source.length) {
    const open = source.indexOf("<", cursor);
    if (open < 0) break;
    if (source.startsWith("<!--", open)) {
      const commentEnd = source.indexOf("-->", open + 4);
      if (commentEnd < 0) break;
      cursor = commentEnd + 3;
      continue;
    }
    const tag = readHtmlMetadataTag(source, open);
    if (!tag) {
      if (/[A-Za-z]/.test(source[open + 1] ?? "") || source[open + 1] === "/") break;
      cursor = open + 1;
      continue;
    }
    if (!tag.closing && tag.name === "meta") meta.push(tag.attrs);

    // HTML script/style are raw-text elements: apparent tags inside their bodies
    // are text, not metadata. Find and validate the matching closing tag.
    if (!tag.closing && (tag.name === "script" || tag.name === "style")) {
      let closeAt = lowerSource.indexOf(`</${tag.name}`, tag.end + 1);
      let foundClose = false;
      while (closeAt >= 0) {
        const closingTag = readHtmlMetadataTag(source, closeAt);
        if (closingTag?.closing && closingTag.name === tag.name) {
          cursor = closingTag.end + 1;
          foundClose = true;
          break;
        }
        closeAt = lowerSource.indexOf(`</${tag.name}`, closeAt + 2);
      }
      if (!foundClose) break;
      continue;
    }

    if (!tag.closing && tag.name === "title" && titleRaw === null) {
      const contentStart = tag.end + 1;
      let inner = contentStart;
      let closed = false;
      while (inner < source.length) {
        const candidate = source.indexOf("<", inner);
        if (candidate < 0) break;
        if (source.startsWith("<!--", candidate)) {
          const commentEnd = source.indexOf("-->", candidate + 4);
          if (commentEnd < 0) break;
          inner = commentEnd + 3;
          continue;
        }
        const nested = readHtmlMetadataTag(source, candidate);
        if (nested?.closing && nested.name === "title") {
          titleRaw = source.slice(contentStart, candidate);
          cursor = nested.end + 1;
          closed = true;
          break;
        }
        inner = nested ? nested.end + 1 : candidate + 1;
      }
      if (!closed) break;
      continue;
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
