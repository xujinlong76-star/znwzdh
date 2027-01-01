import { describe, expect, it } from "vitest";
import { sanitizeSnapshotHtml } from "../src/routes/archive.ts";

describe("离线快照落盘前的 HTML 白名单", () => {
  it.each([
    "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "form",
    "svg", "math", "template", "noscript", "textarea", "audio", "video", "title", "head",
  ])("连同 <%s> 子树一起丢弃，保留相邻正文", (tag) => {
    const raw = `前<${tag} onload="bad()"><p>私有内容</p></${tag.toUpperCase()}>后`;
    expect(sanitizeSnapshotHtml(raw)).toBe("前后");
  });

  it("嵌套禁区、脚本内的比较符、注释和未知标签都不能泄漏标签或吞掉后续正文", () => {
    const raw = '<svg onload="bad()"><svg></svg><script>if (a<b) bad()</script>隐藏</svg>'
      + '<!--<img src="/hidden">--><custom-box data-x="a>b">正文</custom-box><meta http-equiv="refresh">'
      + '<p>1 < 2</p><script src="/bad">未闭合';
    expect(sanitizeSnapshotHtml(raw)).toBe("正文<p>1 &lt; 2</p>");
  });

  it("畸形标签不会在删除内层后重组，独立结束标签也不能闭合快照外壳", () => {
    const clean = sanitizeSnapshotHtml('</div><scr<script>bad()</script>ipt><scr<script></script>ipt><p>结束');
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("bad()");
    expect(clean).not.toContain("</div>");
    expect(clean).toContain("<p>结束</p>");
  });

  it("只重建按标签允许的属性，斜杠分隔、紧贴引号、重复属性均不能注入", () => {
    const raw = '<IMG/onerror=bad() src="/ok"src="javascript:bad()" srcset="/bad" style="display:none">'
      + '<img/src="/x"/onerror="bad()"><div title=ok srcdoc="bad" formaction="/bad" xlink:href="/bad" href="/bad" onclick=bad()>文</div>'
      + '<a href="/ok"onmouseover="bad()" target="_BLANK" rel="opener">链接</a>';
    expect(sanitizeSnapshotHtml(raw)).toBe('<img src="/ok"><img src="/x"><div title="ok">文</div>'
      + '<a href="/ok" target="_blank" rel="noopener noreferrer">链接</a>');
  });

  it.each([
    "&#106;avascript:bad()", "jav&#x09;ascript:bad()", "java&NewLine;script&colon;bad()",
    "data:text/html,bad", "blob:https://example.org/id", "file:///tmp/x", "mailto:a@example.org",
    "//other.org", "/&#47;other.org", "/&Tab;&sol;other.org", "/\\other.org", "/&#x5c;other.org", "relative.html",
  ])("拒绝非白名单地址 %s", (url) => {
    expect(sanitizeSnapshotHtml(`<a href="${url}">文</a><img src="${url}">`)).toBe('<a href="#">文</a><img>');
  });

  it("实体只解码一次，输出属性重新转义，链接新窗口强制隔离", () => {
    const raw = `<a href='&#104;ttps&colon;//site.test/a?x=1&amp;y=2' target='_bl&#97;nk'>链接</a>`
      + `<img src='/photo' alt='a "b" &amp; &lt;c&gt;'>`;
    const clean = '<a href="https://site.test/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">链接</a>'
      + '<img src="/photo" alt="a &quot;b&quot; &amp; &lt;c&gt;">';
    expect(sanitizeSnapshotHtml(raw)).toBe(clean);
    expect(sanitizeSnapshotHtml(clean)).toBe(clean);
  });

  it("保留合法排版、表格、图片、站内与外部链接", () => {
    const raw = '<article lang="zh"><section id="top"><h1>标题</h1><div class="lead"><p>文<br>字</p><hr></div>'
      + '<blockquote><pre><code>&lt;x&gt;</code></pre></blockquote><ul><li><strong>重点</strong></li></ul>'
      + '<table><caption>表</caption><thead><tr><th colspan="2">列</th></tr></thead><tbody><tr><td rowspan="2">值</td></tr></tbody></table>'
      + '<figure><img src="https://img.test/a.png" alt="图"><figcaption>图注</figcaption></figure>'
      + '<a href="http://site.test/">外</a><a href="/docs">内</a><a href="#top">顶</a><time datetime="2027-01-01">今天</time>'
      + '</section></article>';
    expect(sanitizeSnapshotHtml(raw)).toBe(raw);
  });

  it("超长畸形输入只向前扫描（未闭合引号、深层嵌套、大量伪起始符）", () => {
    const raw = '<svg>'.repeat(20_000) + '</svg>'.repeat(20_000) + '<scr'.repeat(50_000)
      + '<p>保留</p><img title="' + '<a href='.repeat(50_000);
    expect(sanitizeSnapshotHtml(raw)).toBe("<p>保留</p>");
  }, 3000);
});
