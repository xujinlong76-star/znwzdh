import { describe, expect, it } from "vitest";
import { extractMetadata } from "../src/metadata.ts";

/**
 * 数字实体解码的边界。
 *
 * 抽取的 HTML 是**第三方页面**，实体值不可信；`String.fromCodePoint` 对越界码位直接
 * 抛 RangeError，而 `extractMetadata` 在 enrich.ts 里位于 try 之外（那个 try 只兜抓取
 * 一步）。所以一个坏实体能把整条富化请求打成 500（投稿与 refetch_metadata 任务一起
 * 失败）。这组用例钉住「降级而不是抛错」，也钉住合法实体没被一起砍掉。
 */
describe("元数据：第三方 HTML 的数字实体", () => {
  it("越界码位降级为替换符，而不是抛 RangeError", () => {
    const html = "<html><head><title>中央人民政府 &#1114112; 门户</title></head><body></body></html>";
    expect(() => extractMetadata(html, "https://example.com/")).not.toThrow();
    const meta = extractMetadata(html, "https://example.com/");
    expect(meta.title).toContain("中央人民政府");
    expect(meta.title).toContain("门户");
    expect(meta.title).toContain("\uFFFD");
  });

  it("十六进制实体同样受限（&#x110000; 与超长十六进制）", () => {
    const html = "<html><head><title>A &#x110000; B &#xFFFFFFFFFFFFFFFF; C</title></head></html>";
    expect(() => extractMetadata(html, "https://example.com/")).not.toThrow();
    expect(extractMetadata(html, "https://example.com/").title).toContain("A");
  });

  it("代理区码位不留孤立代理项（PG 的 text 拒收，写库会整条失败）", () => {
    const html = "<html><head><meta property=\"og:description\" content=\"前&#xD800;后\"></head></html>";
    const meta = extractMetadata(html, "https://example.com/");
    expect(meta.description).toBe("前\uFFFD后");
  });

  it("合法实体仍然正确解码：中文、emoji、命名实体", () => {
    const html =
      "<html><head><title>&#20013;&#22269; &amp; 😀 &#x1F600;</title>" +
      "<meta name=\"description\" content=\"A&nbsp;B&#39;C\"></head></html>";
    const meta = extractMetadata(html, "https://example.com/");
    expect(meta.title).toBe("中国 & 😀 😀");
    expect(meta.description).toBe("A B'C");
  });

  it("只解一层：&amp;lt; 是字面文本 &lt;，不得双重解码成 <", () => {
    const html =
      "<html><head><title>x &amp;lt;script&amp;gt; y &amp;#60;z&amp;#62;</title></head></html>";
    expect(extractMetadata(html, "https://example.com/").title).toBe(
      "x &lt;script&gt; y &#60;z&#62;",
    );
  });

  it("&#0; 不解出 NUL（PG text 拒收），降级为替换符", () => {
    const html = "<html><head><title>a&#0;b&#x0;c</title></head></html>";
    const title = extractMetadata(html, "https://example.com/").title;
    expect(title).toBe("a\uFFFDb\uFFFDc");
    expect(title).not.toContain("\u0000");
  });
});

/**
 * 图标来源：声明的 vs 按根路径猜的。
 *
 * 富化审核（AI-4c）把每个字段的来源展示给运营：页面没写 link rel=icon 时，
 * 抽取层会把 /favicon.ico 当成候选——这是「猜的」，不保证存在。若仍标成
 * scraped（页面抓取），审核界面就等于替页面作证，运营也没法据此拒绝。
 */
describe("元数据：图标来源", () => {
  it("页面声明了 icon → declared", () => {
    const html =
      "<html><head><title>t</title>" +
      "<link rel=\"icon\" href=\"/assets/icon.png\"></head><body></body></html>";
    const meta = extractMetadata(html, "https://example.com/page");
    expect(meta.icon).toBe("https://example.com/assets/icon.png");
    expect(meta.iconSource).toBe("declared");
  });

  it("没有声明 icon → fallback 到根路径 /favicon.ico，并如实标 fallback", () => {
    const html = "<html><head><title>t</title></head><body></body></html>";
    const meta = extractMetadata(html, "https://example.com/page");
    expect(meta.icon).toBe("https://example.com/favicon.ico");
    expect(meta.iconSource).toBe("fallback");
  });

  it("apple-touch-icon 也算页面声明", () => {
    const html =
      "<html><head><title>t</title>" +
      "<link rel=\"apple-touch-icon\" href=\"/apple.png\"></head><body></body></html>";
    const meta = extractMetadata(html, "https://example.com/");
    expect(meta.icon).toBe("https://example.com/apple.png");
    expect(meta.iconSource).toBe("declared");
  });
});

/**
 * A2-1 / A2-6（2026-12-13 安全审计）：图标正则 ReDoS 与 absolutize 协议闸。
 * extractMetadata 的输入是第三方页面 HTML，且 public prefill 入口可达——
 * 恶意页面不能靠构造 head 把抽取拖进灾难性回溯，也不能把 data:/javascript:
 * 之类 scheme 借 icon/image 字段存进库。
 */
describe("元数据：图标正则有界与协议闸（A2-1/A2-6）", () => {
  it("无闭合引号的 icon 重复输入快速返回，不挂死", () => {
    const html = `<html><head><link rel="${"icon".repeat(40_000)}`;
    const started = performance.now();
    const meta = extractMetadata(html, "https://example.com/page");
    expect(performance.now() - started).toBeLessThan(2_000);
    // 没抽到声明图标时回落到根路径猜测，而不是抛错或挂死
    expect(meta.icon).toBe("https://example.com/favicon.ico");
    expect(meta.iconSource).toBe("fallback");
  });

  it("href 在前、rel 无闭合引号的 icon 重复输入同样快速返回", () => {
    const html = `<html><head><link href="/x.png" rel="${"shortcut icon ".repeat(12_000)}`;
    const started = performance.now();
    const meta = extractMetadata(html, "https://example.com/page");
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(meta.iconSource).toBe("fallback");
  });

  it("正常 rel 值（shortcut icon / mask-icon）仍能抽到", () => {
    const html =
      '<html><head><link rel="shortcut icon" href="/favicon-32.png"></head></html>';
    const meta = extractMetadata(html, "https://example.com/page");
    expect(meta.icon).toBe("https://example.com/favicon-32.png");
    expect(meta.iconSource).toBe("declared");
  });

  it("声明图标是非 http(s) scheme 时丢弃并回落猜测，不原样存下", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:image/png;base64,iVBORw0KGgo=",
      "blob:https://example.com/1234",
      "file:///etc/passwd",
    ]) {
      const html = `<html><head><link rel="icon" href="${bad}"></head></html>`;
      const meta = extractMetadata(html, "https://example.com/page");
      expect(meta.icon).toBe("https://example.com/favicon.ico");
      expect(meta.iconSource).toBe("fallback");
    }
  });

  it("og:image 是非 http(s) scheme 或超长时返回 null", () => {
    const badScheme =
      '<html><head><meta property="og:image" content="data:image/png;base64,AAAA"></head></html>';
    expect(extractMetadata(badScheme, "https://example.com/").image).toBeNull();
    const tooLong = `<html><head><meta property="og:image" content="https://example.com/${"a".repeat(5_000)}.png"></head></html>`;
    expect(extractMetadata(tooLong, "https://example.com/").image).toBeNull();
  });

  it("absolutize：相对/协议相对/绝对 http(s) 放行，其余 null", async () => {
    const { absolutize } = await import("../src/metadata.ts");
    expect(absolutize("/a.png", "https://example.com/p")).toBe("https://example.com/a.png");
    expect(absolutize("//cdn.example.com/a.png", "https://example.com/p")).toBe(
      "https://cdn.example.com/a.png",
    );
    expect(absolutize("http://example.com/a.png", "https://example.com/p")).toBe(
      "http://example.com/a.png",
    );
    expect(absolutize("javascript:alert(1)", "https://example.com/p")).toBeNull();
    expect(absolutize("data:text/html,<script>1</script>", "https://example.com/p")).toBeNull();
    expect(absolutize("not a url :::", "also not a url")).toBeNull();
    expect(absolutize(null, "https://example.com/p")).toBeNull();
    expect(absolutize(`https://example.com/${"a".repeat(5_000)}`, "https://example.com/")).toBeNull();
  });
});
