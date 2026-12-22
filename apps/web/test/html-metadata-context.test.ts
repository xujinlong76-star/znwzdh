import { describe, expect, it } from "vitest";
import { extractHtmlPageMetadata as extractCoreHtmlPageMetadata } from "@navhub/core/html-metadata";
import { extractHtmlPageMetadata as extractOverlayHtmlPageMetadata } from "../src/lib/server/html-metadata";
import { extractServerHtmlMetadata } from "../src/lib/server/similar-fallback-helpers";

describe("Overlay HTML metadata 上下文隔离", () => {
  it("只从显式 head 采集 meta/title，忽略 body 与 head 结束后的伪标签", () => {
    expect(extractServerHtmlMetadata('<html><head><title>real</title><meta name=description content=real></head><meta name=description content=after><body><title>fake</title><meta name=description content=body></body></html>')).toEqual({
      title: "real",
      description: "real",
    });
  });

  it("忽略嵌套 template 与 head/body noscript 内容", () => {
    const html = '<html><head><template><meta name=description content=template><template><title>nested</title></template></template><noscript><meta name=description content=head-noscript></noscript><meta name=description content=real></head><body><noscript><meta name=description content=body-noscript></noscript></body></html>';
    expect(extractServerHtmlMetadata(html)).toEqual({ title: null, description: "real" });
  });

  it("跳过 DOCTYPE 内部子集、注释、处理指令和 script/style 原始文本", () => {
    const html = '<!DOCTYPE html [ <!-- ] > <meta name=description content=doctype-comment> --> <!ENTITY fake "><meta name=description content=doctype>"> ]><!-- <meta name=description content=comment> --><?probe value="?><meta name=description content=pi>"?><html><head><script>const fake = "<meta name=description content=script>";</script><style>x{content:"<meta name=description content=style>"}</style><meta name=description content=real></head></html>';
    expect(extractServerHtmlMetadata(html).description).toBe("real");
  });

  it("非空白文本结束隐式 head，template 内 body 不污染外层状态", () => {
    expect(extractServerHtmlMetadata('plain text<meta name=description content=fake>').description).toBeNull();
    expect(extractServerHtmlMetadata('<html><head><template>template text <body><meta name=description content=template fake></template><meta name=description content=real></head></html>').description).toBe("real");
  });

  it("head 中出现 body 元素后不再接受 metadata", () => {
    const html = '<html><head><div>body starts</div><meta name=description content=fake></head></html>';
    expect(extractServerHtmlMetadata(html).description).toBeNull();
  });

  it("template 内 textarea/title 原始文本不会提前结束 template", () => {
    const html = '<html><head><template><textarea></template><meta name=description content=textarea fake></textarea><title></template><meta name=description content=title fake></title></template><meta name=description content=real></head></html>';
    expect(extractServerHtmlMetadata(html).description).toBe("real");
  });

  it("template 内 plaintext 保守终止扫描", () => {
    const html = '<html><head><template><plaintext><meta name=description content=fake></template><meta name=description content=also-fake></head></html>';
    expect(extractServerHtmlMetadata(html).description).toBeNull();
  });

  it("preserves safe title text before an unterminated tag and discards its tail", () => {
    expect(extractServerHtmlMetadata("<title>before <b</title>")).toEqual({ title: "before", description: null });
  });

  it("Core 与 Overlay parser 对恶意及损坏 HTML 保持行为一致", () => {
    const inputs = [
      "<title>before <b</title>",
      '<title>Safe &lt;script&gt;alert(1)&lt;/script&gt; title</title><meta name="description" content="Safe &lt;img src=x onerror=alert(1)&gt; text">',
      '<!DOCTYPE html><!-- <meta name=description content=comment> --><html><head><template><meta name=description content=template></template><meta name=description content=real></head><body><meta name=description content=body></body></html>',
      '<meta name=description content="first > value" content="second"><script><meta name=description content=fake></script>',
    ];
    for (const html of inputs) {
      expect(extractOverlayHtmlPageMetadata(html)).toEqual(extractCoreHtmlPageMetadata(html));
    }
  });

  it("single-decodes entities and strips encoded markup from title and description", () => {
    expect(extractServerHtmlMetadata(
      '<title>Safe &lt;script&gt;alert(1)&lt;/script&gt; title</title><meta name="description" content="Safe &lt;img src=x onerror=alert(1)&gt; text">',
    )).toEqual({ title: "Safe alert(1) title", description: "Safe text" });
  })
});
