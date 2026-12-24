#!/usr/bin/env node
/**
 * scripts/gen-changelog.mjs 的判据自检（SPEC-更新日志-2026-12-14 AC-C1/C5/C7/C9/C10/C12）。
 *
 * 双跑法：同一份断言既能在 vitest 全量套件里跑（vitest.config.ts 的 include 含
 * "scripts/**\/*.test.mjs"），也能用 `node scripts/gen-changelog.test.mjs` 直接跑。
 * 为什么不用 node:test：vitest 不收集 node:test 的注册表，会报 "No test suite found"
 * 把默认套件判红（scripts/adaptDramas.ts 踩过，vitest.config.ts:96-101 有记录）。
 * 所以这里用 node:assert 写断言，vitest 环境用 describe/it 包一层，node 环境直接执行。
 */
import assert from 'node:assert/strict'
import {
  GROUP_LABELS,
  GROUP_ORDER,
  MAX_BYTES,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CODEPOINTS,
  buildChangelog,
  classifySubject,
  parseExport,
  serializeChangelog,
  stripPrefixAndClean,
  subjectPrefix,
  truncateTitle,
  validateChangelog,
  validateOverrides,
  versionForDate,
} from './gen-changelog.mjs'

/** 用例表：vitest 侧逐条 it()，node 侧逐条执行（断言逻辑只写一份） */
const cases = []

function test(name, fn) {
  cases.push({ name, fn })
}

// ---- 造数工具：拼一条符合 SPEC §3.8 导出格式的记录 ----
const REC = '\u001e'
const FLD = '\u001f'

/** 构造导出文本；sha 由序号补足 40 位十六进制，iso 默认递增 */
function makeExport(rows) {
  return rows
    .map((r, i) => {
      const sha = r.sha || String(i + 1).padStart(40, '0')
      const iso = r.iso || '2026-12-0' + ((i % 9) + 1) + 'T10:00:0' + (i % 10) + '+08:00'
      return [sha, iso, r.author || 'tester', r.subject].join(FLD) + REC
    })
    .join('')
}

/** 空 overrides（无人工摘要、无版本区间） */
function emptyOverrides() {
  return { schemaVersion: 1, releases: [], days: {} }
}

// ==================== AC-C5 分类逐值 ====================

test('AC-C5 四组规范前缀各自归位', () => {
  assert.equal(classifySubject('feat: 新增市场页'), 'feat')
  assert.equal(classifySubject('fix: 修登录态'), 'fix')
  assert.equal(classifySubject('perf: 首屏降到 300ms'), 'perf')
  assert.equal(classifySubject('security: 修 SSRF'), 'security')
})

test('AC-C5 带 scope 与 breaking 标记仍归原组', () => {
  assert.equal(classifySubject('feat(web): 新页面'), 'feat')
  assert.equal(classifySubject('fix(api)!: 破坏性修复'), 'fix')
  assert.equal(classifySubject('perf(search): 索引提速'), 'perf')
  assert.equal(classifySubject('security(hub-api): 权限收敛'), 'security')
})

test('AC-C5 非功能前缀一律 other', () => {
  const others = [
    'refactor: 拆模块',
    'style: 格式化',
    'polish: 打磨细节',
    'docs: 更新文档',
    'test: 补测试',
    'chore: 升依赖',
    'ci: 调流水线',
    'build: 改构建',
    'cleanup: 清垃圾',
    'revert: 回滚',
    'data: 补数据',
    'wip: 半成品',
    'sync: 同步镜像',
    'seo: 修 meta',
    'arch: 架构调整',
    'baseline: 基线',
    'checkpoint: 存档点',
    'evolve: 演进',
    'replace: 替换',
  ]
  for (const s of others) assert.equal(classifySubject(s), 'other', s)
})

test('AC-C5 Merge 提交一律 other（不区分大小写）', () => {
  assert.equal(classifySubject('Merge branch main'), 'other')
  assert.equal(classifySubject("Merge commit 'abc' of https://x"), 'other')
  assert.equal(classifySubject('merge pull request #1'), 'other')
  assert.equal(classifySubject('MERGED feat: 不该算新增'), 'other')
})

test('AC-C5 非 conventional / 全角冒号 / 复合前缀一律 other', () => {
  assert.equal(classifySubject('随手改了点东西'), 'other')
  assert.equal(classifySubject('feat(web)：全角冒号'), 'other')
  assert.equal(classifySubject('feat(404)+perf(reader): 复合前缀'), 'other')
  assert.equal(classifySubject('feat 缺冒号'), 'other')
  assert.equal(classifySubject(''), 'other')
  assert.equal(classifySubject(null), 'other')
})

test('AC-C5 merge 与 chore 不进功能统计（只进 other 与 types）', () => {
  const text = makeExport([
    { subject: 'feat: 新增一' },
    { subject: 'chore: 升依赖' },
    { subject: 'Merge branch main' },
    { subject: 'Merge branch dev' },
  ])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  const g = cl.stats.groups
  assert.equal(g.feat, 1, '只有 1 条 feat 进新增')
  assert.equal(g.fix + g.perf + g.security, 0)
  assert.equal(g.other, 3, 'chore + 2 条 merge 归其他')
  assert.equal(cl.stats.featureCommits, g.feat, 'featureCommits 只等于 feat 组')
  assert.equal(cl.stats.types.merge, 2, 'types 保留 merge 原始计数')
  assert.equal(cl.stats.types.chore, 1, 'types 保留 chore 原始计数')
})

test('AC-C5 实测基线口径：五组合计 === 总提交数', () => {
  const cl = buildChangelog(parseExport(makeExport([{ subject: 'feat: a' }, { subject: 'fix: b' }, { subject: 'x' }])), emptyOverrides(), '0.1.0')
  const sum = GROUP_ORDER.reduce((acc, g) => acc + cl.stats.groups[g], 0)
  assert.equal(sum, cl.stats.totalCommits)
})

// ==================== AC-C7 标题清洗与截断 ====================

test('AC-C7 去前缀并折叠空白', () => {
  assert.equal(stripPrefixAndClean('feat(web):   多个   空格  '), '多个 空格')
  assert.equal(stripPrefixAndClean('fix: 换行\n也折叠\t制表'), '换行 也折叠 制表')
  assert.equal(stripPrefixAndClean('没有前缀的标题'), '没有前缀的标题')
})

test('AC-C7 清洗后为空则回退原始折叠串', () => {
  assert.equal(stripPrefixAndClean('feat:'), 'feat:')
  assert.equal(stripPrefixAndClean('feat:    '), 'feat:')
})

test('AC-C7 超长标题截为 119 码点 + 省略号', () => {
  const src = 'a'.repeat(1337)
  const out = truncateTitle(src, MAX_TITLE_CODEPOINTS)
  assert.equal(Array.from(out).length, MAX_TITLE_CODEPOINTS, '总长必须恰为 120 码点')
  assert.equal(Array.from(out).slice(0, 119).join(''), 'a'.repeat(119))
  assert.equal(Array.from(out)[119], '…', '第 120 个码点是省略号')
})

test('AC-C7 未超长时原样返回', () => {
  const src = 'x'.repeat(120)
  assert.equal(truncateTitle(src, MAX_TITLE_CODEPOINTS), src, '恰好 120 码点不截断')
  assert.equal(truncateTitle('短标题', MAX_TITLE_CODEPOINTS), '短标题')
})

test('AC-C7 截断不得劈开 emoji（孤儿代理会让 next build 红）', () => {
  // 每个 emoji 占 2 个 UTF-16 单元、1 个码点；若用 slice 会劈成孤立代理
  const src = '😀'.repeat(200)
  const out = truncateTitle(src, MAX_TITLE_CODEPOINTS)
  assert.equal(Array.from(out).length, MAX_TITLE_CODEPOINTS)
  for (let i = 0; i < out.length; i += 1) {
    const c = out.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = out.charCodeAt(i + 1)
      assert.ok(n >= 0xdc00 && n <= 0xdfff, '出现孤立高位代理')
      i += 1
    } else {
      assert.ok(!(c >= 0xdc00 && c <= 0xdfff), '出现孤立低位代理')
    }
  }
})

test('AC-C7 标题不含完整 40 位 sha（merge 标题内嵌情形）', () => {
  const sha = '57798b60fc04872528b333e52d069137014d84d9'
  const out = stripPrefixAndClean("Merge commit '" + sha + "' of https://github.com/x/y into fix/a")
  assert.ok(!/[0-9a-fA-F]{40}/.test(out), '不得残留 40 位 sha，实际：' + out)
  assert.ok(out.includes(sha.slice(0, 7)), '应保留 7 位短 sha 线索')
  assert.ok(out.includes('Merge commit'), '正文其余部分保留')
})

test('AC-C7 标题不含邮箱（公开页面不留内部账号地址）', () => {
  const out = stripPrefixAndClean('fix(auth): 旁路登录改走播种账号 admin@navhub.local，E2E 注入种子 env')
  assert.ok(!/admin@navhub\.local/.test(out), '不得残留邮箱，实际：' + out)
  assert.ok(out.includes('旁路登录改走播种账号'), '正文其余部分保留')
})

// ==================== AC-C1 不变量 ====================

test('AC-C1 生成物通过全部不变量校验', () => {
  const text = makeExport([
    { subject: 'feat: 一', iso: '2026-12-01T10:00:00+08:00' },
    { subject: 'fix: 二', iso: '2026-12-01T11:00:00+08:00' },
    { subject: 'chore: 三', iso: '2026-12-02T09:00:00+08:00' },
  ])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  assert.deepEqual(validateChangelog(cl), [])
  assert.equal(cl.schemaVersion, 1)
  assert.equal(cl.stats.totalCommits, 3)
  assert.equal(cl.stats.activeDays, 2)
  assert.equal(cl.days.length, 2)
  assert.equal(cl.days[0].date, '2026-12-02', 'days 必须日期倒序')
  assert.equal(cl.days[0].count, cl.days[0].commits.length)
  assert.equal(cl.days[0].count, GROUP_ORDER.reduce((a, g) => a + cl.days[0].counts[g], 0))
  assert.deepEqual(cl.stats.range, { start: '2026-12-01', end: '2026-12-02' })
  assert.equal(cl.stats.featureCommits, cl.stats.groups.feat)
})

test('AC-C1 篡改任意不变量都会被校验器判红', () => {
  const text = makeExport([{ subject: 'feat: 一' }, { subject: 'fix: 二' }])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  assert.deepEqual(validateChangelog(cl), [], '基线必须先绿')

  const badTotal = JSON.parse(JSON.stringify(cl))
  badTotal.stats.totalCommits += 1
  assert.ok(validateChangelog(badTotal).length > 0, 'totalCommits 被改要判红')

  const badCount = JSON.parse(JSON.stringify(cl))
  badCount.days[0].count += 1
  assert.ok(validateChangelog(badCount).length > 0, 'day.count 被改要判红')

  const badCounts = JSON.parse(JSON.stringify(cl))
  badCounts.days[0].counts.feat += 1
  assert.ok(validateChangelog(badCounts).length > 0, 'counts 被改要判红')

  const badDate = JSON.parse(JSON.stringify(cl))
  badDate.days.push(JSON.parse(JSON.stringify(badDate.days[0])))
  assert.ok(validateChangelog(badDate).length > 0, '日期重复要判红')

  const badTitle = JSON.parse(JSON.stringify(cl))
  badTitle.days[0].commits[0].t = 'y'.repeat(121)
  assert.ok(validateChangelog(badTitle).length > 0, '标题超 120 码点要判红')

  const badSha = JSON.parse(JSON.stringify(cl))
  badSha.days[0].commits[0].s = 'zzzzzzz'
  assert.ok(validateChangelog(badSha).length > 0, '非 7 位短 sha 要判红')

  const badVersion = JSON.parse(JSON.stringify(cl))
  badVersion.days[0].version = 'v0.1'
  assert.ok(validateChangelog(badVersion).length > 0, '非法 SemVer 要判红')
})

test('AC-C1 generatedAt 取最新提交时间，不依赖运行时钟', () => {
  const text = makeExport([
    { subject: 'feat: 早', iso: '2026-11-01T08:00:00+08:00' },
    { subject: 'feat: 晚', iso: '2026-12-14T21:52:27+08:00' },
  ])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  assert.equal(cl.generatedAt, '2026-12-14T21:52:27+08:00')
})

test('AC-C2 同一输入两次生成字节一致', () => {
  const text = makeExport([
    { subject: 'feat: 一', iso: '2026-12-01T10:00:00+08:00' },
    { subject: 'fix: 二', iso: '2026-12-01T10:00:00+08:00' },
    { subject: 'chore: 三', iso: '2026-11-01T10:00:00+08:00' },
  ])
  const a = JSON.stringify(buildChangelog(parseExport(text), emptyOverrides(), '0.1.0'))
  const b = JSON.stringify(buildChangelog(parseExport(text), emptyOverrides(), '0.1.0'))
  assert.equal(a, b)
})

test('AC-C2 同一天内按时间倒序、同秒按 sha 升序', () => {
  const text = makeExport([
    { sha: 'b'.repeat(40), subject: 'feat: 后者', iso: '2026-12-01T10:00:00+08:00' },
    { sha: 'a'.repeat(40), subject: 'feat: 同秒', iso: '2026-12-01T10:00:00+08:00' },
    { sha: 'c'.repeat(40), subject: 'feat: 更晚', iso: '2026-12-01T12:00:00+08:00' },
  ])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  assert.deepEqual(
    cl.days[0].commits.map((c) => c.s),
    ['ccccccc', 'aaaaaaa', 'bbbbbbb'],
  )
})

// ==================== AC-C9 人工摘要源 ====================

test('AC-C9 合法 overrides 通过校验', () => {
  const ov = {
    schemaVersion: 1,
    releases: [{ version: '0.1.0', startDate: '2026-10-12', endDate: '2026-12-14' }],
    days: { '2026-12-14': { summary: '首访埋点接线与 SPEC 冻结。' } },
  }
  const dates = new Set(['2026-12-14', '2026-12-13'])
  assert.deepEqual(validateOverrides(ov, { commitDates: dates, currentVersion: '0.1.0' }), [])
})

test('AC-C9 孤儿摘要（当天无提交）判红并点名日期', () => {
  const ov = { schemaVersion: 1, releases: [], days: { '2026-12-13': { summary: '写错了' } } }
  const errors = validateOverrides(ov, { commitDates: new Set(['2026-12-14']), currentVersion: '0.1.0' })
  assert.ok(errors.some((e) => e.includes('2026-12-13') && e.includes('孤儿')), '实际：' + errors.join('; '))
})

test('AC-C9 摘要超长 / 尖括号 / 空串判红', () => {
  const long = 'a'.repeat(MAX_SUMMARY_CHARS + 1)
  const e1 = validateOverrides({ schemaVersion: 1, days: { '2026-12-14': { summary: long } } }, { commitDates: new Set(['2026-12-14']), currentVersion: '0.1.0' })
  assert.ok(e1.some((e) => e.includes('超长')), '实际：' + e1.join('; '))

  const e2 = validateOverrides({ schemaVersion: 1, days: { '2026-12-14': { summary: '<script>x</script>' } } }, { commitDates: new Set(['2026-12-14']), currentVersion: '0.1.0' })
  assert.ok(e2.some((e) => e.includes('拒绝 HTML 注入')), '实际：' + e2.join('; '))

  const e3 = validateOverrides({ schemaVersion: 1, days: { '2026-12-14': { summary: '   ' } } }, { commitDates: new Set(['2026-12-14']), currentVersion: '0.1.0' })
  assert.ok(e3.some((e) => e.includes('为空')), '实际：' + e3.join('; '))
})

test('AC-C9 schemaVersion 必须为 1', () => {
  const errors = validateOverrides({ schemaVersion: 2 }, { commitDates: new Set(), currentVersion: '0.1.0' })
  assert.ok(errors.some((e) => e.includes('schemaVersion')), '实际：' + errors.join('; '))
})

test('AC-C9 summary 只来自 overrides，git 明细不被覆盖', () => {
  const text = makeExport([{ subject: 'feat: 真标题', iso: '2026-12-14T10:00:00+08:00' }])
  const ov = { schemaVersion: 1, releases: [], days: { '2026-12-14': { summary: '人工摘要', title: '人工想改标题' } } }
  const cl = buildChangelog(parseExport(text), ov, '0.1.0')
  assert.equal(cl.days[0].summary, '人工摘要')
  assert.equal(cl.days[0].commits[0].t, '真标题', '人工不得覆盖 git 明细标题')
})

test('AC-C9 无摘要时 summary 为 null（不渲染占位）', () => {
  const text = makeExport([{ subject: 'feat: 一' }])
  const cl = buildChangelog(parseExport(text), emptyOverrides(), '0.1.0')
  assert.equal(cl.days[0].summary, null)
})

// ==================== AC-C10 / C12 版本号 ====================

test('AC-C10 SemVer 只接受 MAJOR.MINOR.PATCH', () => {
  const ok = ['0.1.0', '1.0.0', '10.20.30']
  for (const v of ok) {
    const cl = buildChangelog(parseExport(makeExport([{ subject: 'feat: a' }])), emptyOverrides(), v)
    assert.deepEqual(validateChangelog(cl), [], v + ' 应合法')
  }
  for (const v of ['v0.1', '0.1', '0.1.0-beta', '01.2.3x', '']) {
    const cl = buildChangelog(parseExport(makeExport([{ subject: 'feat: a' }])), emptyOverrides(), v)
    assert.ok(validateChangelog(cl).length > 0, v + ' 应判红')
  }
})

test('AC-C12 区间闭区间判定与未覆盖回退', () => {
  const releases = [
    { version: '0.1.0', startDate: '2026-10-12', endDate: '2026-11-30' },
    { version: '0.2.0', startDate: '2026-12-01', endDate: '2026-12-14' },
  ]
  assert.equal(versionForDate('2026-10-12', releases, '0.2.0'), '0.1.0', '起始日闭区间')
  assert.equal(versionForDate('2026-11-30', releases, '0.2.0'), '0.1.0', '结束日闭区间')
  assert.equal(versionForDate('2026-12-01', releases, '0.2.0'), '0.2.0')
  assert.equal(versionForDate('2026-12-15', releases, '0.2.0'), '0.2.0', '未覆盖回退 currentVersion')
  assert.equal(versionForDate('2026-10-11', releases, '0.2.0'), '0.2.0', '区间之前也回退 currentVersion')
})

test('AC-C12 区间倒序 / 重叠 / 未升序判红', () => {
  const bad1 = validateOverrides({ schemaVersion: 1, releases: [{ version: '0.1.0', startDate: '2026-12-14', endDate: '2026-10-12' }] }, { commitDates: new Set(), currentVersion: '0.1.0' })
  assert.ok(bad1.some((e) => e.includes('倒序')), '实际：' + bad1.join('; '))

  const bad2 = validateOverrides({ schemaVersion: 1, releases: [
    { version: '0.1.0', startDate: '2026-10-12', endDate: '2026-12-01' },
    { version: '0.2.0', startDate: '2026-11-30', endDate: '2026-12-14' },
  ] }, { commitDates: new Set(), currentVersion: '0.2.0' })
  assert.ok(bad2.some((e) => e.includes('升序') || e.includes('重叠')), '实际：' + bad2.join('; '))
})

test('AC-C11 overrides 版本不得高于根 package.json', () => {
  const errors = validateOverrides(
    { schemaVersion: 1, releases: [{ version: '0.2.0', startDate: '2026-10-12', endDate: '2026-12-14' }] },
    { commitDates: new Set(), currentVersion: '0.1.0' },
  )
  assert.ok(errors.some((e) => e.includes('高于')), '实际：' + errors.join('; '))
})

test('AC-C12 days[].version 与区间不一致时校验器判红', () => {
  const text = makeExport([{ subject: 'feat: a', iso: '2026-12-01T10:00:00+08:00' }])
  const ov = { schemaVersion: 1, releases: [{ version: '0.2.0', startDate: '2026-12-01', endDate: '2026-12-14' }], days: {} }
  const cl = buildChangelog(parseExport(text), ov, '0.2.0')
  assert.equal(cl.days[0].version, '0.2.0')
  const tampered = JSON.parse(JSON.stringify(cl))
  tampered.days[0].version = '0.1.0'
  assert.ok(validateChangelog(tampered).length > 0, '手改 version 要判红')
})

// ==================== 导出格式与体积 ====================

test('导出解析：BOM 可用、字段不足/非法 sha/非法 %aI 要抛错', () => {
  const good = makeExport([{ subject: 'feat: 一' }])
  assert.equal(parseExport('\uFEFF' + good).length, 1, 'PowerShell Out-File 带 BOM 必须能解析')

  assert.throws(() => parseExport('\u001a\u001f2026-12-01T10:00:00+08:00' + FLD + 'x' + FLD + 'feat: a' + REC), /sha 非法/)
  assert.throws(() => parseExport('0'.repeat(40) + FLD + 'not-a-date' + FLD + 'x' + FLD + 'feat: a' + REC), /%aI 非法/)
  assert.throws(() => parseExport('0'.repeat(40) + FLD + '2026-12-01T10:00:00+08:00' + FLD + 'x' + REC), /字段不足/)
})

test('AC-C8 体积口径：compact 序列化，且标题截断真的压住体积', () => {
  // 直接对比「生成器产出」与「同结构但标题未截断」的体积差，差值必须可量化。
  // 不用正则回填对照：那样算的是字符串替换，不是生成路径，容易得出假结论（本用例初版即如此）。
  const rows = []
  for (let i = 0; i < 500; i += 1) rows.push({ subject: 'feat(scope): ' + 'x'.repeat(1337), sha: String(i + 1).padStart(40, '0') })
  const cl = buildChangelog(parseExport(makeExport(rows)), emptyOverrides(), '0.1.0')
  const truncated = Buffer.byteLength(JSON.stringify(cl) + '\n', 'utf8')

  // 同结构、标题取满 1337 码点（模拟未截断），其余字段完全一致
  const untruncated = JSON.parse(JSON.stringify(cl))
  for (const day of untruncated.days) for (const c of day.commits) c.t = 'x'.repeat(1337)
  const naiveBytes = Buffer.byteLength(JSON.stringify(untruncated) + '\n', 'utf8')

  assert.ok(truncated < naiveBytes, '截断后体积必须小于未截断（truncated=' + truncated + ' naive=' + naiveBytes + '）')
  // 每条省下 (1337-120) 码点 × 500 条；每码点 1 字节，至少省 500 * 1200 = 600000 字节
  assert.ok(naiveBytes - truncated >= 600000, '截断每条应省下 ≥1200 B，实省 ' + (naiveBytes - truncated) + ' B')
  for (const day of cl.days) for (const c of day.commits) assert.ok(Array.from(c.t).length <= MAX_TITLE_CODEPOINTS)
})

test('AC-C8 触顶止血（2026-12-25 线63 路径乙）：上限 2.5MB，超旧 900KB 的全量历史不得被硬失败拦下', () => {
  // 真实旧错：2026-12-24 生成物 773,805 B / 6,910 条已达旧上限 900,000 B 的 86%，
  // 按近期增速约 6-7 天触顶，生成器 main() 超限 exit 1，regen 全线停摆。
  // 止血口径（线63 乙）：MAX_BYTES 900KB → 2,500,000 B 买窗口，分片（路径甲）在
  // json >1.2MB 或 2027-01 前落地；上限仍是有限硬顶，防失控膨胀，不许再静默回退或无限放宽。
  assert.equal(MAX_BYTES, 2500000, 'MAX_BYTES 须为线63 乙定值 2,500,000，实得 ' + MAX_BYTES)
  // 合成约 1.45MB 全量历史（> 旧上限、< 新上限）：旧上限下此断言必红（触顶复现），
  // 新上限下转绿；标题长度贴近真实均值（773,805/6,910 ≈ 112 B/条）。
  const rows = []
  for (let i = 0; i < 12000; i += 1) {
    rows.push({ subject: 'fix(scope): ' + '修'.repeat(28) + i, sha: String(i + 1).padStart(40, '0') })
  }
  const cl = buildChangelog(parseExport(makeExport(rows)), emptyOverrides(), '0.1.0')
  assert.deepEqual(validateChangelog(cl), [], '合成全量历史须先过全部不变量校验')
  const bytes = Buffer.byteLength(serializeChangelog(cl), 'utf8')
  assert.ok(bytes > 900000, '合成数据须真超旧上限才算触顶复现，实得 ' + bytes + ' B')
  assert.ok(bytes <= MAX_BYTES, '超旧上限的全量历史在新上限内不得触顶：' + bytes + ' B > ' + MAX_BYTES + ' B')
})

test('GROUP_ORDER / GROUP_LABELS 与 SPEC §3.1 一致', () => {
  assert.deepEqual(GROUP_ORDER, ['feat', 'fix', 'perf', 'security', 'other'])
  assert.deepEqual(GROUP_LABELS, { feat: '新增', fix: '修复', perf: '优化', security: '安全', other: '其他' })
})

test('subjectPrefix 透明计数：merge 独立、非规范记 other', () => {
  assert.equal(subjectPrefix('Merge branch main'), 'merge')
  assert.equal(subjectPrefix('feat(web): a'), 'feat')
  assert.equal(subjectPrefix('chore: a'), 'chore')
  assert.equal(subjectPrefix('随手改'), 'other')
})

// ==================== 双跑法执行 ====================

const inVitest = typeof globalThis.__vitest_worker__ !== 'undefined' || process.env.VITEST === 'true' || process.env.VITEST === '1'

if (inVitest) {
  const { describe, it } = await import('vitest')
  describe('gen-changelog（SPEC-更新日志-2026-12-14）', () => {
    for (const c of cases) it(c.name, c.fn)
  })
} else {
  let passed = 0
  const failed = []
  for (const c of cases) {
    try {
      await c.fn()
      passed += 1
    } catch (e) {
      failed.push({ name: c.name, error: e instanceof Error ? e.message : String(e) })
    }
  }
  for (const f of failed) process.stdout.write('FAIL ' + f.name + '\n  ' + f.error + '\n')
  process.stdout.write('\ntests ' + (passed + failed.length) + '\npass ' + passed + '\nfail ' + failed.length + '\n')
  process.exit(failed.length === 0 ? 0 : 1)
}
