import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 用户中心「降级语义」守卫：故障 ≠ 匿名 ≠ 空。
 *
 * 历史事故：会话端点非 2xx 被渲染成「你是匿名，登录后可同步」；历史取数失败被
 * 渲染成「还没有搜索记录」。两者都是把故障说成事实，用户会据此做出错误判断
 * （以为账号掉了 / 历史被清空）。本文件把修复锁死。
 *
 * P1-1 分层：本文件只保留**分支与接线**断言（哪条路径落哪个 state、重试接到哪个
 * 函数）。渲染出来的文案由 `e2e/user-center.spec.ts` 断言——那里跑的是真实页面，
 * 改文案但改错分支会红在 E2E，改分支但文案没跟上也会红在 E2E。
 *
 * 会话探测后来收敛成唯一入口 `src/lib/client-session.ts`（同一次页面加载里
 * `/api/auth/session` 原来被打三次，「非 2xx / 解析失败 / 断网」的判据各写一份，
 * 改一处漏两处）。四态语义一个字没改，只是判据搬到了探测器、页面只把 `kind`
 * 落到 state。所以这里的守卫也连着读探测器：把判据改回压成一个 null 会红，
 * 页面把 error 排到 anonymous 后面同样会红。
 */

const ROOT = resolve(__dirname, '..')
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

describe('/me：会话探测失败必须落 error，不得落 anonymous', () => {
  const probe = read('src/lib/client-session.ts')
  // T1 起四态取数状态机唯一实现是 useMeOverview（me-view 只消费不再自带一份），守卫跟着搬到 hook
  const island = read('src/hooks/use-me-overview.ts')
  // M5 起概览页 = 服务端壳（page.tsx）+ 客户端岛（me-view.tsx）。四态机整体搬到
  // 岛里，所以这里读联合文本：断言原意不变，代码在哪一半都能被看见。
  const src = ['src/app/me/page.tsx', 'src/app/me/me-view.tsx'].map(read).join('\n')

  it('非 2xx 与解析失败各有独立故障类别（不压成同一个 null）', () => {
    expect(probe).toContain("if (!res.ok) return { kind: 'http' }")
    expect(probe).toContain("return { kind: 'parse' }")
    // 解析失败也不能当匿名：catch(() => ({})) 会把失败吞成"无 user"
    expect(probe).not.toContain('json().catch(() => ({}))')
  })

  /** 剥离注释（保留字符串字面量） */
  function stripSourceComments(code: string): string {
    let out = ''
    let i = 0
    let quote = ''
    while (i < code.length) {
      const c = code[i]
      const n = code[i + 1]
      if (quote) {
        out += c
        if (c === '\\') {
          out += n ?? ''
          i += 2
          continue
        }
        if (c === quote) quote = ''
        i++
        continue
      }
      if (c === '/' && n === '*') {
        const end = code.indexOf('*/', i + 2)
        if (end === -1) break
        out += code.slice(i, end + 2).replace(/[^\n]/g, ' ')
        i = end + 2
        continue
      }
      if (c === '/' && n === '/') {
        const end = code.indexOf('\n', i + 2)
        if (end === -1) break
        out += ' '.repeat(end - i)
        i = end
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      out += c
      i++
    }
    return out
  }

  function extractBalancedRange(code: string, openIdx: number, openCh: string, closeCh: string): { inner: string; end: number } {
    if (code[openIdx] !== openCh) throw new Error(`预期 ${openCh}`)
    let depth = 0
    let quote = ''
    for (let i = openIdx; i < code.length; i++) {
      const c = code[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = ''
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      else if (c === openCh) depth++
      else if (c === closeCh) {
        depth--
        if (depth === 0) return { inner: code.slice(openIdx + 1, i), end: i }
      }
    }
    throw new Error(`括号未闭合：${openCh}...${closeCh}`)
  }

  /** 解析块内顶层按序出现的 `if (<cond>) { <body> }` 守卫语句 */
  function extractTopLevelIfBlocks(block: string): Array<{ cond: string; body: string }> {
    const out: Array<{ cond: string; body: string }> = []
    let i = 0
    let quote = ''
    while (i < block.length) {
      const c = block[i]
      if (quote) {
        if (c === '\\') i += 2
        else {
          if (c === quote) quote = ''
          i++
        }
        continue
      }
      if (c === "'" || c === '"' || c === '`') {
        quote = c
        i++
        continue
      }
      if (c === '{') {
        i = extractBalancedRange(block, i, '{', '}').end + 1
        continue
      }
      const m = block.slice(i).match(/^if\s*\(/)
      if (m && (i === 0 || !/[\w$]/.test(block[i - 1]))) {
        const parenOpen = i + m[0].length - 1
        const condRange = extractBalancedRange(block, parenOpen, '(', ')')
        let afterCond = condRange.end + 1
        while (afterCond < block.length && /\s/.test(block[afterCond])) afterCond++
        if (block[afterCond] === '{') {
          const bodyRange = extractBalancedRange(block, afterCond, '{', '}')
          out.push({ cond: condRange.inner.trim(), body: bodyRange.inner.trim() })
          i = bodyRange.end + 1
          continue
        }
        i = condRange.end + 1
        continue
      }
      i++
    }
    return out
  }

  it('岛把任何非 ok 探测落 error，且排在匿名判定之前', () => {
    const clean = stripSourceComments(island)
    const loadAt = clean.indexOf('const load = useCallback(async () =>')
    expect(loadAt).toBeGreaterThan(-1)
    const loadBody = extractBalancedRange(clean, clean.indexOf('{', loadAt), '{', '}').inner
    const tryMatch = loadBody.match(/\btry\s*\{/)
    expect(tryMatch?.index, 'load 缺少 try 块').toBeDefined()
    const tryBody = extractBalancedRange(loadBody, tryMatch!.index! + tryMatch![0].lastIndexOf('{'), '{', '}').inner
    const probeStmt = 'const probe = await probeClientSession()'
    const probeAt = tryBody.indexOf(probeStmt)
    expect(probeAt).toBeGreaterThan(-1)
    // 解析 await probeClientSession() 之后的顶层 if 分支序列：
    // 顺序即语义——先判故障并早退，再判「有没有 user」；反过来或漏 return，断网就会被说成匿名。
    const guards = extractTopLevelIfBlocks(tryBody.slice(probeAt + probeStmt.length)).filter(
      (g) => g.cond === "probe.kind !== 'ok'" || g.cond === '!probe.session.user?.id',
    )
    expect(guards.map((g) => g.cond)).toEqual(["probe.kind !== 'ok'", '!probe.session.user?.id'])
    expect(guards[0].body).toMatch(/setState\('error'\);?\s*return\b/)
    expect(guards[1].body).toMatch(/setState\('anonymous'\);?\s*return\b/)
  })

  it('未登录返回的字面量 null 是「没有会话」，不是故障', () => {
    // 回归锁（2026-10-22 E2E 抓到）：NextAuth 未登录时 /api/auth/session 返回
    // body 为字面量 null 的 200。把它当解析失败，会让每一个匿名访客都看到
    // 「登录状态暂时无法确认」——那是把事实说成故障，比原来的反向错误更糟。
    // 因此只用「解析抛错」当故障：body 为 null / {} 一律走匿名分支。
    expect(probe).toContain("session: parsed ?? {}")
    expect(probe).not.toContain('session === null')
    expect(island).toContain('!probe.session.user?.id')
  })

  it('解析失败与断网是两条可分的文案（故障种类不丢）', () => {
    expect(island).toContain('isNetworkSessionFailure(probe)')
    expect(island).toContain('网络不可用，未能加载用户中心')
    expect(island).toContain('登录状态暂时无法确认，请稍后重试')
  })

  it('error 态提供重试入口', () => {
    expect(src).toMatch(/state === 'error'[\s\S]{0,800}重试/)
  })
})

describe('/me/data：会话探测失败必须落 error（可重试）', () => {
  const src = read('src/app/me/data/page.tsx')

  it("ViewState 包含 'error' 且不复用 anonymous", () => {
    expect(src).toMatch(/type ViewState = .*'error'/)
    expect(src).toContain("if (probe.kind !== 'ok') {")
    expect(src).toContain('setState(\'error\')')
  })

  it('未登录返回的字面量 null 走 anonymous，不是 error', () => {
    expect(src).not.toContain("session === null ? 'error'")
    // 「有没有 user」由探测器归成 ok 之后才判：null body 落这一支，不落 error
    expect(src).toMatch(/if \(probe\.session\.user\?\.id\) \{[\s\S]{0,120}setState\('ready'\)/)
    expect(src).toMatch(/setState\('anonymous'\)/)
  })

  it('error 分支独立，重试接回 loadSession（文案由 E2E 断言）', () => {
    expect(src).toContain("state === 'error'")
    expect(src).toMatch(/state === 'error'[\s\S]{0,800}void loadSession\(\)/)
    expect(src).toContain('loadSession')
  })
})

describe('/me：服务端已确认匿名时，首帧直接 anonymous，不依赖会话端点', () => {
  // 2026-12-03 实况故障 U-1：/api/auth/session 全站 404。服务端壳其实已经
  // 用 auth() 读过会话——读成功且无用户 = 服务端确认的匿名，不该再让客户端
  // 去打一个已坏的端点、把「已确认匿名」渲染成「登录状态暂时无法确认」。
  // 但 auth() 抛错（读不出）≠ 匿名：那条路径必须继续让客户端探测落 error，
  // 否则已登录用户会被告知「你是匿名」。两条路径必须在壳里分开。
  const shell = read('src/app/me/page.tsx')
  const island = read('src/hooks/use-me-overview.ts')
  const view = read('src/app/me/me-view.tsx')

  it('壳只在 auth() 正常返回且无身份时注入 initialAnonymous，抛错不注入', () => {
    expect(shell).toContain('initialAnonymous')
    // 抛错分支必须把「已确认」标记清掉（catch 里不得把匿名当事实注入）
    expect(shell).toMatch(/catch \{[\s\S]{0,400}sessionKnown = false/)
    expect(shell).toMatch(/initialAnonymous=\{sessionKnown && !identity\}/)
    expect(view).toContain('initialAnonymous')
  })

  it('岛拿到 initialAnonymous 时首帧即 anonymous 且不发初始探测', () => {
    expect(island).toContain('initialAnonymous')
    expect(island).toMatch(/initialOverview \? 'ready' : initialAnonymous \? 'anonymous' : 'loading'/)
    // 初始 effect：已确认匿名时跳过 load()（load 会打会话端点）；手动 reload 仍走探测
    expect(island).toMatch(/if \(initialAnonymous\) \{[\s\S]{0,300}return/)
    expect(island).toContain('reload: load')
  })

  it('没有服务端确认时旧语义不变：探测失败仍落 error（不许顺手放宽）', () => {
    expect(island).toMatch(/if \(probe\.kind !== 'ok'\) \{[\s\S]{0,400}setState\('error'\)\s*\n\s*return/)
  })
})

describe('/me/history：降级必须落 error，不得渲染成空历史', () => {
  const src = read('src/app/me/history/page.tsx')

  it('load 传入 onDegraded 并在降级时提前返回', () => {
    expect(src).toContain('fetchSearchHistoryPage(id, { limit: PAGE_SIZE, offset: 0 }, () => {')
    // T24 起降级分支先试离线快照：快照态必须可分辨（offlineSnapshotAt 置位），
    // 没有快照才落纯 error——两条出口都不允许把故障渲染成「没有记录」
    expect(src).toMatch(/if \(degraded\) \{[\s\S]{0,900}readHistorySnapshot\(\)/)
    expect(src).toMatch(/if \(degraded\) \{[\s\S]{0,900}setState\('error'\)/)
  })

  it('降级与「确实为空」是两个互斥分支，不会共用同一段渲染', () => {
    expect(src).toMatch(/if \(snapshot\) \{[\s\S]{0,300}setOfflineSnapshotAt\(snapshot.at\)/)
    expect(src).toContain("state === 'ready' && items.length === 0")
    expect(src).toContain("state === 'error'")
    // 快照态明确标注「不是实时数据」，且写操作在快照态被禁用（快照不可作为写基础）
    expect(src).toContain('正在展示本机离线快照')
    expect(src).toMatch(/if \(!identity \|\| offlineSnapshotAt\) return/)
  })
})
