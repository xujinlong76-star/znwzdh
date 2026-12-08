import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodeTextBody, extractMetadata, extractReadableExcerpt } from "../src/index.ts";

describe("decodeTextBody 编码探测与 GB18030 解码", () => {
  // GBK/GB18030 字节序列："中文测试" = D6 D0 CE C4 B2 E2 CA D4
  const GBK_ZHONGWEN_CESHI = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);

  it("依据 Content-Type charset=gbk 正确解码中文且不乱码", () => {
    const res = decodeTextBody(GBK_ZHONGWEN_CESHI, "text/html; charset=gbk");
    expect(res.text).toBe("中文测试");
    expect(res.charset).toBe("gb18030");
  });

  it("Content-Type 无 charset 时从 HTML <meta charset=gb2312> 嗅探并解码", () => {
    const prefix = new TextEncoder().encode('<!doctype html><html><head><meta charset="gb2312"><title>');
    const suffix = new TextEncoder().encode("</title></head><body></body></html>");
    const combined = new Uint8Array(prefix.length + GBK_ZHONGWEN_CESHI.length + suffix.length);
    combined.set(prefix, 0);
    combined.set(GBK_ZHONGWEN_CESHI, prefix.length);
    combined.set(suffix, prefix.length + GBK_ZHONGWEN_CESHI.length);

    const res = decodeTextBody(combined, "text/html");
    expect(res.charset).toBe("gb18030");
    expect(res.text).toContain("<title>中文测试</title>");
  });

  it("默认回退 UTF-8 解码", () => {
    const bytes = new TextEncoder().encode("<html><title>默认UTF8标题</title></html>");
    const res = decodeTextBody(bytes, "text/html");
    expect(res.charset).toBe("utf-8");
    expect(res.text).toContain("默认UTF8标题");
  });

  it("自动安全解压无 Content-Encoding 头的 .xml.gz Gzip 字节流", () => {
    const xml = '<?xml version="1.0"?><urlset><url><loc>https://gz.example.com/a</loc></url></urlset>';
    const gz = gzipSync(Buffer.from(xml, "utf8"));
    const res = decodeTextBody(new Uint8Array(gz), "application/x-gzip");
    expect(res.charset).toBe("utf-8");
    expect(res.text).toContain("<loc>https://gz.example.com/a</loc>");
  });
});

describe("extractMetadata 增强提取（canonical / JSON-LD / HTML5 无引号属性）", () => {
  it("提取 canonicalUrl 与无引号 HTML5 meta 属性", () => {
    const html = `<!doctype html>
      <html lang="zh-CN">
        <head>
          <title>示例站</title>
          <meta name=description content=FastSearchEngine>
          <link rel="canonical" href="/docs/start">
        </head>
      </html>`;
    const meta = extractMetadata(html, "https://example.com/old/path");
    expect(meta.title).toBe("示例站");
    expect(meta.description).toBe("FastSearchEngine");
    expect(meta.canonicalUrl).toBe("https://example.com/docs/start");
    expect(meta.lang).toBe("zh-CN");
  });

  it("当缺少 title/description 时降级提取 JSON-LD 信息", () => {
    const html = `<!doctype html>
      <html>
        <head>
          <script type="application/ld+json">
            {"@context":"https://schema.org","@type":"WebSite","name":"JSON-LD 站点","description":"来自结构化数据的简介"}
          </script>
        </head>
        <body><main>Hello</main></body>
      </html>`;
    const meta = extractMetadata(html, "https://ld.example.com/");
    expect(meta.title).toBe("JSON-LD 站点");
    expect(meta.description).toBe("来自结构化数据的简介");
  });
});

describe("extractReadableExcerpt 正文摘要与双语 token 统计", () => {
  it("去除 script/style/nav/footer 并统计中英混合 tokenCount", () => {
    const html = `<!doctype html>
      <html>
        <head><style>.a{color:red}</style><script>console.log("ignore")</script></head>
        <body>
          <nav>导航菜单 首页 关于</nav>
          <main>
            <h1>开源导航工具</h1>
            <p>支持 Fastify 与 Next.js 全栈检索。</p>
          </main>
          <footer>版权所有</footer>
        </body>
      </html>`;
    const { excerpt, tokenCount } = extractReadableExcerpt(html, 200);
    expect(excerpt).toContain("开源导航工具");
    expect(excerpt).toContain("Fastify");
    expect(excerpt).not.toContain("console.log");
    expect(excerpt).not.toContain("导航菜单");
    expect(excerpt).not.toContain("版权所有");
    // 14 个中文字符 + Fastify / Next / js 英文词，至少 > 15
    expect(tokenCount).toBeGreaterThanOrEqual(15);
  });

  it("遵守 maxChars 截断上限", () => {
    const html = `<main>${"测试正文内容 ".repeat(100)}</main>`;
    const { excerpt } = extractReadableExcerpt(html, 50);
    expect(excerpt.length).toBeLessThanOrEqual(50);
  });
});
