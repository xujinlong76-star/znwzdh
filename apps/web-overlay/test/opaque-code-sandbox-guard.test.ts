/**
 * 代码执行面的隔离守卫（A2，2026-11-01）。
 *
 * 要拦的事故：视频页的「即时运行」面板把 AI 生成 / 用户粘贴的代码用 `new Function`
 * 扔进**页面自己的 realm** 执行。同源 ⇒ 那段代码能读 localStorage 里的会话、带 cookie
 * 发请求、改写父 DOM。而本仓 CSP 不含 `unsafe-eval`，那条 API 在真人浏览器里报的根本
 * 是 CSP 违规 —— 安全与能用两件事一起坏。现在代码只经「脚本元素 + textContent」进
 * 不透明源帧，全仓零求值点。
 *
 * 判据组各自都会静默失效，所以分开钉：
 *   A 全仓零求值：src 树里 `new Function` / `eval` 的代码点为 0（harness 也没有豁免口），
 *     沙盒里那条「把字符串交给浏览器编译」的路只有脚本元素这一处，且 CSP 前提没被放宽；
 *   B 容器隔离性：凡是「我们自己造文档内容」的 iframe（srcdoc / createObjectURL），
 *     其 sandbox 值必须解析得出且不含 `allow-same-origin`；带 allow-same-origin 的
 *     容器全仓只许有一个，且必须是外部视频站内嵌（内容由对方源提供，不是我们造的）；
 *   C 回信验源：父侧每处 message 监听都必须先比 `event.source`，否则页面上其他 iframe
 *     （播放器内嵌）能伪造执行结果；
 *   D/E（不可用不降级 + stub 会话行为）原判据随 2026-12-11 D3 删除
 *     video-code-sandbox-runtime / video-live-test-runner 两个消费者库一并移除：
 *     生产演练沙箱（video-code-sandbox.tsx）不经这两个库、直接用 harness，
 *     A/B/C/F 仍覆盖其隔离面；
 *   F 扫描机没瞎：每种判据都喂一份应当被抓到的合成样本。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  SANDBOX_FLAGS,
  type OpaqueLogEntry,
  type OpaqueRunOutcome,
  type OpaqueSession,
} from '@/lib/video-opaque-sandbox'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 根目录（镜像副本 apps/web/test 不会被误当成源） */
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listSources(full, out)
    else if (/\.(tsx|ts)$/.test(entry.name)) out.push(relative(ROOT, full).replace(/\\/g, '/'))
  }
  return out.sort()
}

const SOURCES = listSources(join(ROOT, 'src'))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

/** harness 所在的文件（它自己也在零求值范围内：2026-11-01 起没有豁免口） */
const HARNESS_FILE = 'src/lib/video-opaque-sandbox.ts'

/** 沙盒把字符串变成可执行体的**唯一**允许形状：脚本元素 + textContent */
const SCRIPT_INJECTION = {
  name: "createElement('script')",
  // harness 是字符串数组，源文件里那对引号前面还有个反斜杠转义
  re: /createElement\(\s*\\?['"]script\\?['"]\s*\)/,
}

/** 取 CSP 里某条指令的完整值（next.config.js 的 CSP_DIRECTIVES 是唯一事实源） */
function cspDirective(name: string): string {
  const config = read('next.config.js')
  const start = config.indexOf('const CSP_DIRECTIVES')
  const block = config.slice(start, config.indexOf('].join', start))
  // 值里就带单引号（'self'），所以只能按「整行一条指令、首尾同种引号」来切；
  // 读不到就返回空串，让上层判据红，而不是猜一个。
  for (const raw of block.split(/\r?\n/)) {
    const line = raw.trim().replace(/,$/, '')
    const edge = line[0]
    if (edge !== '"' && edge !== "'" && edge !== '`') continue
    if (line[line.length - 1] !== edge || line.length < 2) continue
    const value = line.slice(1, -1)
    if (value === name || value.startsWith(`${name} `)) return value
  }
  return ''
}

/* --------------------------- A：全仓零求值 --------------------------- */

/** 只认「真的在构造可执行体」的形状；注释里提一句 `new Function` 不算（都不带左括号） */
const EVAL_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'new Function(', re: /\bnew\s+Function\s*\(/ },
  { name: "Function('…')", re: /\bFunction\s*\(\s*['"`]/ },
  { name: 'eval(', re: /\beval\s*\(/ },
]

/** 按行计数：`new Function('console', …)` 同时命中两种形状，算一处求值点而不是两处 */
function evalSites(text: string): string[] {
  const hits: string[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    const names = EVAL_PATTERNS.filter((pattern) => pattern.re.test(line)).map((pattern) => pattern.name)
    if (names.length > 0) hits.push(`${i + 1}[${names.join('+')}] ${line.trim()}`)
  })
  return hits
}

describe('A：全仓一个求值点都不许有', () => {
  it('src 树里 new Function / eval 的代码点为 0（harness 也不例外）', () => {
    const offenders: string[] = []
    for (const file of SOURCES) {
      for (const site of evalSites(read(file))) offenders.push(`${file} ${site}`)
    }
    expect(offenders, '这些行会把字符串编译成代码：\n' + offenders.join('\n')).toEqual([])
  })

  it('沙盒把代码交给浏览器的形状：脚本元素 + textContent，没有第二条路', () => {
    const text = read(HARNESS_FILE)
    expect(
      text.split(/\r?\n/).filter((line) => SCRIPT_INJECTION.re.test(line)).length,
      'harness 里造脚本元素的地方必须恰好一处',
    ).toBe(1)
    expect(text).toContain('el.textContent = code;')
    // harness 是逐字数组：出现 ${ 就说明有人开始往壳子里拼字符串
    const harnessBlock = text.slice(text.indexOf('const HARNESS_HTML = ['), text.indexOf('].join'))
    expect(harnessBlock, 'harness 里不许有 ${} 插值').not.toContain('${')
  })

  it('本仓 CSP 不含 unsafe-eval——这正是「求值路径根本不存在」的前提', () => {
    const scriptSrc = cspDirective('script-src')
    expect(scriptSrc, 'CSP 的 script-src 读不到了，判据要跟着改').not.toBe('')
    expect(scriptSrc, '一旦放进 unsafe-eval，前面那条「零求值」就变成可自行绕过的门').not.toContain(
      'unsafe-eval',
    )
    // 反过来，内联脚本是被允许的：沙盒靠它编译用户代码，这条前提变了就得换机制
    expect(scriptSrc).toContain("'unsafe-inline'")
  })



})

/* --------------------------- B：容器的隔离性 --------------------------- */

/**
 * 「我们自己造文档内容」的容器：srcdoc 直接写文档；blob URL 喂给帧的 src 也算。
 * blob 只认**真的接进 .src** 的形状——仓里十几处 createObjectURL 都是 CSV 导出用的
 * 下载链接（配 `<iframe` 不同处），按「同文件出现过就算」会一片误伤。
 */
const BLOB_SRC = /\.src\s*=\s*URL\.createObjectURL|createObjectURL\([^)]*\)\s*&&?\s*\w+\.src\s*=|\bsrc\s*=\s*\{[^}]*blob[^}]*\}/i

function authorsDocument(text: string): boolean {
  return /\bsrcdoc\s*=|\bsrcDoc\s*=/.test(text) || BLOB_SRC.test(text)
}

const STRING_CONST = (name: string, text: string): string | null => {
  const m = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*['"]([^'"]*)['"]`).exec(text)
  return m ? m[1] : null
}

/**
 * 把一个 sandbox 表达式解析成实际标记串。
 * 带引号 ⇒ 直接是值；裸标识符 ⇒ 去查常量定义（先本文件，再 harness 文件）；
 * 都查不出来 ⇒ 返回哨兵让判据红，绝不「解析不了就当没问题」。
 */
function resolveFlags(expr: string, ownText: string): string {
  const value = expr.trim()
  const quoted = /^['"]([^'"]*)['"]$/.exec(value)
  if (quoted) return quoted[1]
  if (/^[A-Za-z0-9_]+$/.test(value)) {
    return STRING_CONST(value, ownText) ?? STRING_CONST(value, read(HARNESS_FILE)) ?? '<无法解析>'
  }
  return '<无法解析>'
}

function sandboxFlagsOf(text: string): string[] {
  const found: string[] = []
  // 1) JSX/HTML 字面量：捕获组本身就是值，不能再当标识符去解析
  const literal = /sandbox\s*=\s*"([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = literal.exec(text))) found.push(m[1])
  // 2) setAttribute('sandbox', X) 与 sandbox={X}：X 可能是字符串常量名
  const exprs = [/setAttribute\(\s*['"]sandbox['"]\s*,\s*([A-Za-z0-9_'"{}]+)\s*\)/g, /sandbox\s*=\s*\{\s*([A-Za-z0-9_]+)\s*\}/g]
  for (const re of exprs) {
    while ((m = re.exec(text))) found.push(resolveFlags(m[1].replace(/[{}]/g, ''), text))
  }
  return found
}

describe('B：执行容器必须是不透明源', () => {
  it('SANDBOX_FLAGS 只有 allow-scripts', () => {
    expect(SANDBOX_FLAGS).toBe('allow-scripts')
    expect(SANDBOX_FLAGS).not.toContain('allow-same-origin')
  })

  it('凡是自造内容的 iframe，其 sandbox 都不许带 allow-same-origin', () => {
    const authored = SOURCES.filter((f) => authorsDocument(read(f)))
    expect(authored.length, '一个自造内容的容器都扫不到，判据已经空转').toBeGreaterThan(0)
    for (const file of authored) {
      const flags = sandboxFlagsOf(read(file))
      expect(flags.length, `${file} 造了文档内容却没声明 sandbox`).toBeGreaterThan(0)
      for (const flag of flags) {
        expect(flag, `${file} 的 sandbox 标记解析不出来：宁可红也不放过`).not.toBe('<无法解析>')
        expect(flag, `${file} 的容器带了 allow-same-origin，隔离等于没做`).not.toContain('allow-same-origin')
      }
    }
    // 显式点名三个已知容器，防止哪天整文件被改名后这条判据悄悄空转
    for (const file of [
      HARNESS_FILE,
      'src/components/video-code-sandbox.tsx',
    ]) {
      expect(authored, `${file} 不再自造文档内容了？判据范围要跟着改`).toContain(file)
    }
  })

  it('带 allow-same-origin 的容器全仓只有一个，且是外站内嵌（src= 而非自造）', () => {
    const withSameOrigin = SOURCES.filter((f) =>
      /sandbox\s*=\s*"[^"]*allow-same-origin/.test(read(f)),
    )
    expect(withSameOrigin).toEqual(['src/components/video-mini-player.tsx'])
    const embed = read('src/components/video-mini-player.tsx')
    // 那一处给的是对方站点自己源的文档：allow-same-origin 只是让它保住 YouTube 的源，
    // 摘掉会直接播不了；但它绝不能同时是我们写的 srcdoc。
    expect(embed).toContain('src={embedUrl}')
    expect(authorsDocument(embed)).toBe(false)
  })
})

/* --------------------------- C：回信必须验源 --------------------------- */

describe('C：父侧监听要认得自己那个帧', () => {
  it('沙盒客户端两处校验 event.source（hello 握手 + 会话回信）', () => {
    const text = read(HARNESS_FILE)
    expect((text.match(/event\.source\s*!==/g) ?? []).length).toBeGreaterThanOrEqual(2)
  })

  it('预览面板也只收自己 iframe 的消息', () => {
    const pane = read('src/components/video-code-sandbox.tsx')
    expect(pane).toMatch(/if\s*\(e\.source\s*!==\s*iframeRef\.current\?\.contentWindow\)\s*return/)
  })
})

/* --------------------------- D：不可用时不降级（行为） --------------------------- */

/* D-07（2026-12-11）：D 组「无隔离不跑」用例随消费者库 video-live-test-runner /
   video-code-sandbox-runtime（生产零引用已删）移除；隔离契约本体由 A/B/C/E 继续守卫。 */

/* D-07（2026-12-11）：E 组行为用例随消费者库删除移除（SandboxRuntime/runLiveCodeTest
   生产零引用）；沙盒隔离契约由 A/B/C/F 继续守卫。 */

describe('F：判据本身有效', () => {
  it('求值扫描能抓到重新引回来的同源执行', () => {
    expect(evalSites('const fn = new Function("console", code)')).toHaveLength(1)
    expect(evalSites('window.eval(payload)')).toHaveLength(1)
    expect(evalSites("const getter = Function('return this')()")).toHaveLength(1)
    // 而注释里讨论这个 API 不算（否则每个说明都要挂豁免）
    expect(evalSites('// 以前这里用 new Function 跑代码')).toEqual([])
    expect(evalSites(' * 严格 0-eval：永不执行 eval / new Function；')).toEqual([])
    // `\b` 挡住了标识符内部的 eval(（retrieval( 不含求值）
    expect(evalSites('const list = await getRetrieval(page)')).toEqual([])
  })

  it('脚本元素扫描认得出 harness 里的写法，也不误伤别的 createElement', () => {
    // harness 源文件里那对引号前面带反斜杠（它本身是字符串数组的元素）
    expect(SCRIPT_INJECTION.re.test("  '    var el = document.createElement(\\'script\\');',")).toBe(true)
    expect(SCRIPT_INJECTION.re.test('const el = document.createElement("script")')).toBe(true)
    expect(SCRIPT_INJECTION.re.test("const holder = document.createElement('div')")).toBe(false)
    expect(SCRIPT_INJECTION.re.test("// 用 createElement('script') 也行……如果只是想想")).toBe(true)
  })

  it('CSP 指令读取得到真值，取不到时如实为空而不是蒙混', () => {
    // §6.1 策略补全（2026-12-07）后真值：script-src 加 GA 精确域名、
    // img-src 加 blob:（marketplace 预览图）；2026-12-18 script-src 再加
    // YouTube 精确域名（iframe_api 播放器，见 csp-policy.ts）；2026-12-26
    // CSP hash 微缓存分支再加 zz.bdstatic.com 精确域名——百度自动推送
    // push.js（baidu-auto-push.ts 的 BAIDU_AUTO_PUSH_SRC，根布局门控加载）
    // 须在 nonce/hash/unsafe-inline 三档 script-src 均放行，否则百度收录
    // 推送脚本被 CSP 拦截。断言按新策略改写（不删守卫），判据意图不变：
    // script-src 逐字真值仍须与 csp-policy.ts 完全一致，多一域名即红。
    expect(cspDirective('script-src')).toBe(
      "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.youtube.com https://zz.bdstatic.com",
    )
    expect(cspDirective('img-src')).toBe("img-src 'self' data: blob: https:")
    expect(cspDirective('no-such-src')).toBe('')
  })

  it('sandbox 解析能认出被加回去的 allow-same-origin', () => {
    expect(sandboxFlagsOf('<iframe sandbox="allow-scripts allow-same-origin" />')).toEqual([
      'allow-scripts allow-same-origin',
    ])
    expect(sandboxFlagsOf("frame.setAttribute('sandbox', SANDBOX_FLAGS)")).toEqual([SANDBOX_FLAGS])
    expect(sandboxFlagsOf('<iframe sandbox={SOME_LOCAL} />')).toEqual(['<无法解析>'])
    expect(authorsDocument('iframe.srcdoc = harness')).toBe(true)
    expect(authorsDocument('f.src = URL.createObjectURL(blob)')).toBe(true)
    expect(authorsDocument('<iframe src={blobUrl} />')).toBe(true)
    // 纯下载链接不算——否则仓里十几处 CSV 导出全被误伤，判据会因为嫌烦而被删掉
    expect(authorsDocument('const url = URL.createObjectURL(blob); a.href = url')).toBe(false)
    expect(authorsDocument('<iframe src={embedUrl} />')).toBe(false)
  })

  it('自造内容的容器清单确实非空且都是预期那几个', () => {
    const authored = SOURCES.filter((f) => authorsDocument(read(f)))
    expect(authored).toContain(HARNESS_FILE)
    expect(authored).toContain('src/components/video-code-sandbox.tsx')
  })
})
