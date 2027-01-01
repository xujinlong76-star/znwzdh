// 快照落盘前的第一层防线。只从已知标签和属性重建 HTML，不拼回输入中的标签片段。
const ALLOWED = new Set([
  "article", "section", "div", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "blockquote", "pre", "code", "strong", "b", "em", "i", "u", "s",
  "del", "sub", "sup", "a", "img", "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "caption", "figure", "figcaption", "dl", "dt", "dd", "span", "small", "mark", "time", "abbr",
]);
const VOID = new Set(["br", "hr", "img"]);
const RAW_TEXT = new Set(["script", "style", "iframe", "noscript", "textarea", "title"]);
const DROP_TREE = new Set([
  ...RAW_TEXT, "frameset", "object", "applet", "form", "svg", "math",
  "template", "audio", "video", "head",
]);
const GLOBAL_ATTRS = new Set(["title", "class", "id", "lang"]);
const TAG_ATTRS = new Map([
  ["a", ["href", "rel", "target"]], ["img", ["src", "alt"]],
  ["th", ["colspan", "rowspan"]], ["td", ["colspan", "rowspan"]],
  ["time", ["datetime"]], ["del", ["datetime"]],
]);

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", colon: ":",
  tab: "\t", newline: "\n", sol: "/", bsol: "\\", num: "#",
};

// 仅解码一层。未识别的 & 在重建时也会转义，浏览器无法二次解码出协议或分隔符。
function decodeAttribute(value: string): string {
  return value.replace(/&#x([\da-f]+);?|&#(\d+);?|&(amp|lt|gt|quot|apos|nbsp|colon|tab|newline|sol|bsol|num);/gi,
    (entity, hex, dec, named) => {
      if (named) return ENTITIES[named.toLowerCase()] ?? entity;
      const code = Number.parseInt(hex ?? dec, hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
    });
}

function safeUrl(value: string): string | undefined {
  const url = value.replace(/[\s\p{Cc}]/gu, "");
  if (url.startsWith("#")) return url;
  // 浏览器会把 /\host 也当成跨站的 //host。
  if (url.startsWith("/") && url[1] !== "/" && url[1] !== "\\") return url;
  if (/^https?:\/\/[^/\\]/i.test(url) && URL.canParse(url)) return url;
  return undefined;
}

type Tag = { name: string; closing: boolean; attrs: Map<string, string> };

function renderStart({ name, attrs }: Tag): string {
  if (attrs.get("target")?.toLowerCase() === "_blank") {
    attrs.set("target", "_blank");
    attrs.set("rel", "noopener noreferrer");
  }
  const parts = [`<${name}`];
  for (const [key, value] of attrs) {
    const escaped = value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    parts.push(` ${key}="${escaped}"`);
  }
  return parts.join("") + ">";
}

/** 从标签名后向前扫描。引号内的 > 不是边界；残缺属性和未闭合的标签不输出。 */
function readAttributes(raw: string, i: number, tag?: Tag): number {
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === ">" || ch === "<") break;
    if (/[\s/=]/.test(ch)) {
      i++;
      continue;
    }
    const start = i;
    while (i < raw.length && !/[\s/=<>]/.test(raw[i]!)) i++;
    const key = raw.slice(start, i).toLowerCase();
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (raw[i] !== "=") continue;
    i++;
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    const quote = raw[i];
    let value: string;
    if (quote === '"' || quote === "'") {
      const end = raw.indexOf(quote, i + 1);
      if (end < 0) return raw.length;
      value = raw.slice(i + 1, end);
      i = end + 1;
    } else {
      const from = i;
      while (i < raw.length && !/[\s<>]/.test(raw[i]!)) i++;
      value = raw.slice(from, i);
    }
    if (!tag || tag.attrs.has(key)) continue;
    if (!GLOBAL_ATTRS.has(key) && !TAG_ATTRS.get(tag.name)?.includes(key)) continue;
    value = decodeAttribute(value);
    if (key === "href") value = safeUrl(value) ?? "#";
    if (key === "src") value = safeUrl(value) ?? "";
    tag.attrs.set(key, value);
  }
  if (tag?.attrs.get("src") === "") tag.attrs.delete("src");
  return i;
}

/** 游标只前进。禁区内只追踪嵌套边界，不保留正文、构造属性或递归遍历。 */
function tokenize(raw: string): (Tag | string)[] {
  const tokens: (Tag | string)[] = [];
  const hidden: string[] = [];
  // HTML 空元素不阻断后续正文；若输入显式写了结束标签，也剥离这对标签间的内容。
  const voidStarts = new Map<string, number[]>([["frame", []], ["embed", []]]);
  let i = 0;
  while (i < raw.length) {
    const parent = hidden.at(-1);
    if (parent && RAW_TEXT.has(parent)) {
      // 脚本、样式等原始文本中的 < 和引号不能影响结束标签的识别。
      i = raw.indexOf("</", i);
      if (i < 0) break;
      const end = i + 2 + parent.length;
      if (raw.slice(i + 2, end).toLowerCase() !== parent || !/[\s/>]/.test(raw.charAt(end))) {
        i += 2;
        continue;
      }
    }
    if (raw[i] !== "<") {
      const next = raw.indexOf("<", i);
      if (!parent) tokens.push(raw.slice(i, next < 0 ? raw.length : next));
      if (next < 0) break;
      i = next;
    }
    if (raw.startsWith("<!--", i)) {
      const end = raw.indexOf("-->", i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    i++;
    if (raw[i] === "!" || raw[i] === "?") {
      const end = raw.indexOf(">", i);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    const closing = raw[i] === "/";
    if (closing) i++;
    if (!/[a-z]/i.test(raw.charAt(i))) {
      if (!parent) tokens.push(closing ? "&lt;/" : "&lt;");
      continue;
    }
    const from = i;
    while (i < raw.length && !/[\s/<>]/.test(raw[i]!)) i++;
    const name = raw.slice(from, i).toLowerCase();
    const tag = !parent && ALLOWED.has(name) ? { name, closing, attrs: new Map<string, string>() } : undefined;
    i = readAttributes(raw, i, closing ? undefined : tag);
    if (raw[i] !== ">") continue; // 遇到新的 < 时从该处重新分词，不拼接残片。
    const selfClosing = raw[i - 1] === "/";
    i++;
    if (tag) {
      tokens.push(tag);
    } else if (DROP_TREE.has(name)) {
      if (closing) {
        if (parent === name) hidden.pop();
      } else if (!selfClosing || (name !== "svg" && name !== "math")) {
        // HTML 非空元素上的斜杠不能让 <script/> 等提前退出禁区。
        hidden.push(name);
      }
    } else if (!parent) {
      const stack = voidStarts.get(name);
      if (!stack) continue;
      if (closing) {
        const start = stack.pop();
        if (start !== undefined) tokens.length = Math.min(tokens.length, start);
      } else if (!selfClosing) {
        stack.push(tokens.length);
      }
    }
  }
  return tokens;
}

export function sanitizeSnapshotHtml(raw: string): string {
  const out: string[] = [];
  const open: string[] = [];
  for (const token of tokenize(raw)) {
    if (typeof token === "string") {
      out.push(token);
    } else if (!token.closing) {
      out.push(renderStart(token));
      if (!VOID.has(token.name)) open.push(token.name);
    } else if (open.at(-1) === token.name) {
      out.push(`</${open.pop()}>`);
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join("").trim();
}
