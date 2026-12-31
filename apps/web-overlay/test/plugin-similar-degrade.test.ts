import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { extractServerHtmlMetadata } from "../src/lib/server/similar-fallback-helpers"

/**
 * 「相似插件」降级接线守卫。
 *
 * 服务端把「确实没有近邻」与「语义索引不可用/请求失败」都表达成空列表，区别只在
 * `degraded`。组件一旦再次丢弃这个标志，失败就会和真空态同形（整块无声消失），
 * 用户既不知道发生了什么也没有重试入口。这里用源码扫描钉住三条接线。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p))
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel)
  return readFileSync(hit, "utf8")
}

describe("服务端相似站点元数据：实体编码标签剥离", () => {
  it("解码后再次剥离标题与描述中的实体编码标签", () => {
    const meta = extractServerHtmlMetadata(
      '<title>Safe &lt;script&gt;alert(1)&lt;/script&gt; title</title><meta name="description" content="Safe &lt;img src=x onerror=alert(1)&gt; text">',
    )
    expect(meta.title).toBe("Safe alert(1) title")
    expect(meta.description).toBe("Safe text")
  })

  it("十进制、十六进制与嵌套数值实体保持为惰性文本", () => {
    const meta = extractServerHtmlMetadata(
      '<title>Decimal &#60;script&#62; Hex &#x3C;img&#x3E; Invalid &#xD800; &#x110000; &#0;</title><meta name="description" content="Nested &amp;#60;svg&amp;#62;">',
    )
    expect(meta.title).toBe("Decimal &#60;script&#62; Hex &#x3C;img&#x3E; Invalid &#xD800; &#x110000; &#0;")
    expect(meta.title).not.toContain("<script")
    expect(meta.description).toBe("Nested &#60;svg&#62;")
    expect(meta.description).not.toContain("<svg")
  })
})

  it('引号内 >、嵌套标签与普通小于号遵循单遍状态机语义', () => {
    expect(extractServerHtmlMetadata('<title><a title="x>y">quoted</a></title>').title).toBe('quoted')
    expect(extractServerHtmlMetadata('<title><b><i>nested</i></b></title>').title).toBe('nested')
    expect(extractServerHtmlMetadata('<title>a < b and c</title>').title).toBe('a < b and c')
  })

  it('未闭合标签丢弃尾部，长输入仍限制在 64KB 页面窗口与 120 字标题', () => {
    expect(extractServerHtmlMetadata('<title>before <b</title>').title).toBe('before')
    const longTitle = 'x'.repeat(50_000)
    expect(extractServerHtmlMetadata(`<title>${longTitle}</title>`).title).toBe('x'.repeat(120))
  })

  it('quote-aware meta 扫描支持单双引号、无引号、属性内 > 与 first-wins 重复属性', () => {
    expect(extractServerHtmlMetadata('<meta name=description content=plain-value>').description).toBe('plain-value')
    expect(extractServerHtmlMetadata("<meta name='description' content='single > quoted'>").description).toBe('single > quoted')
    expect(extractServerHtmlMetadata('<meta name="description" content="first > value" content="second">').description).toBe('first > value')
    expect(extractServerHtmlMetadata('<meta name=keywords name=description content=ignored>').description).toBeNull()
  })

  it('损坏的未闭合引号属性不会让后续伪造 meta 标签进入结果', () => {
    const html = '<meta name="description content=fake>'
    expect(extractServerHtmlMetadata(html).description).toBeNull()
  })

it('忽略 DOCTYPE、注释以及 script/style 原始文本中的伪造 meta', () => {
  const html = [
    '<!DOCTYPE html>',
    '<!-- <meta name="description" content="comment"> -->',
    '<script>const fake = \'<meta name="description" content="script">\';</script>',
    '<style>.x::after { content: \'<meta name="description" content="style">\'; }</style>',
    '<meta name="description" content="real">',
  ].join('')
  expect(extractServerHtmlMetadata(html).description).toBe('real')
})

it('title 内的注释不会把伪造 closing title 当作真实结束标签', () => {
  expect(extractServerHtmlMetadata(
    '<title>before <!-- </title><meta name=description content=fake> --> <b>after</b></title><meta name=description content=real>',
  )).toEqual({ title: 'before after', description: 'real' })
})

it('缺失 script/style 结束标签时停止扫描，不接受其后的伪造 metadata', () => {
  expect(extractServerHtmlMetadata(
    '<script>const fake = "<meta name=description content=fake>";',
  ).description).toBeNull()
  expect(extractServerHtmlMetadata(
    '<style>.x:after{content:"<meta name=description content=fake>";}',
  ).description).toBeNull()
})


  it("只从显式文档 head 采集 metadata，忽略 body、head 后与嵌套 template", () => {
    const html = '<html><head><template><meta name="description" content="template fake"><template><title>nested fake</title></template></template><title>real title</title><meta name="description" content="real"></head><meta name="description" content="after head"><body><meta name="description" content="body fake"></body></html>';
    expect(extractServerHtmlMetadata(html)).toEqual({
      title: "real title",
      description: "real",
    });
  });

  it("忽略 head/body noscript、DOCTYPE 内部子集、注释和处理指令中的伪造 meta", () => {
    const html = '<!DOCTYPE html [ <!-- ] > <meta name=description content=doctype-comment> --> <!ENTITY fake "><meta name=description content=doctype>"> ]><!-- <meta name=description content=comment> --><?probe value="?><meta name=description content=pi>"?><html><head><noscript><meta name=description content=head-noscript></noscript><meta name=description content=real></head><body><noscript><meta name=description content=body-noscript></noscript></body></html>';
    expect(extractServerHtmlMetadata(html).description).toBe("real");
  });

  it("body 内伪造 title 与嵌套 head 不会覆盖 head metadata", () => {
    expect(extractServerHtmlMetadata('<html><head><title>real</title></head><body><head><title>fake</title><meta name=description content=fake></head><title>body fake</title></body></html>')).toEqual({
      title: "real",
      description: null,
    });
  });


  it("非空白文本会结束隐式 head，template 内 body 不影响外层状态", () => {
    expect(extractServerHtmlMetadata('plain text<meta name=description content=fake>').description).toBeNull();
    expect(extractServerHtmlMetadata('<html><head><template>template text <body><meta name=description content=template fake></template><meta name=description content=real></head></html>').description).toBe("real");
  });

describe("相似插件：失败 ≠ 空", () => {
  const src = overlaySource("src/components/plugins/plugin-similar.tsx")

  it("请求时传入 onDegraded，失败原因能落到 state", () => {
    expect(src).toContain("fetchSimilarPlugins(slug, 6, onDegraded)")
    expect(src).toContain("describeDegrade(error, '相似插件服务')")
  })

  it("区分服务端 degraded 与真空态", () => {
    expect(src).toContain("res.degraded")
    const degradedIdx = src.indexOf("if (state.phase === 'degraded')")
    expect(degradedIdx, '必须保留 degraded 分支锚点').toBeGreaterThan(-1)
    const sectionIdx = src.indexOf('<SectionState', degradedIdx)
    expect(sectionIdx, 'degraded 分支必须渲染 SectionState').toBeGreaterThan(degradedIdx)
    expect(src.slice(degradedIdx, sectionIdx), 'degraded 分支不得静默 return null').not.toContain('return null')
    const afterDegraded = src.slice(sectionIdx)
    expect(afterDegraded).toMatch(/if\s*\((?:state\.phase\s*===\s*'ready'\s*&&\s*)?(?:state\.items|visibleItems)\.length\s*===\s*0\)\s*return null/)
  })

  it("降级态渲染 role=alert 的区块错误与重试按钮", () => {
    expect(src).toContain('variant="error"')
    expect(src).toContain("onRetry=")
    expect(src).toContain('retryLabel="重新加载"')
  })

  it("重试会重新发起请求（effect 依赖 attempt）", () => {
    expect(src).toContain("setAttempt((n) => n + 1)")
    expect(src).toContain("[slug, attempt, key]")
  })

  it("不可重试的失败（鉴权类）不展示无效的重试按钮", () => {
    expect(src).toContain("state.notice.retryable ?")
  })
})


describe('Template raw-text isolation and Core/Overlay parser parity', () => {
  it('template textarea/title raw text cannot expose fake metadata', () => {
    const html = '<html><head><template><textarea></template><meta name=description content=textarea fake></textarea><title></template><meta name=description content=title fake></title></template><meta name=description content=real></head></html>'
    expect(extractServerHtmlMetadata(html).description).toBe('real')
  })

  it('plaintext inside template conservatively stops metadata scanning', () => {
    const html = '<html><head><template><plaintext><meta name=description content=fake></template><meta name=description content=also-fake></head></html>'
    expect(extractServerHtmlMetadata(html).description).toBeNull()
  })

  it('Core and Overlay parser implementations stay in parity', () => {
    const core = readFileSync(resolve(HERE, '../../..', 'packages/core/src/html-metadata.ts'), 'utf8')
    const overlay = overlaySource('src/lib/server/html-metadata.ts')
    expect(overlay).toBe(core.replace('from "./bookmark-parser.ts"', 'from "../html-text"').replace('from "./html-text.ts"', 'from "../html-text"'))
  })
})
