#!/usr/bin/env node
/**
 * 更新日志生成器（SPEC-更新日志-2026-12-14 §3.8，契约冻结 2026-12-14）。
 *
 * 唯一职责：把 git 历史按天确定性聚合成
 * apps/web-overlay/src/navsphere/content/changelog.json。
 * 人工只写 changelog-overrides.json（摘要 + 版本区间），生成物禁止手改（--check 判红）。
 * regen 顺序（2026-12-24 诚实化 F7）：生成物无部署状态字段，只在 both
 * 部署并公网回读后 regen；部署前 regen 会让已合并未部署提交以更新历史
 * 形态出现在公网，等于变相虚报上线。
 *
 * 用法：
 *   node scripts/gen-changelog.mjs [--input <git-log.txt>] [--out <path>] [--check]
 *
 * 为什么有 --input：本仓库 workspace-write 沙箱下 Node 子进程 git 被 EPERM 拦截
 * （execFileSync('git') → EPERM），沙箱内必须走预导出文件；CI（Linux）可直接跑。
 *
 * 退出码：0 成功 / --check 通过；1 数据校验失败 / 漂移 / 体积超限；2 用法错误或 git 不可得。
 *
 * 序列化取舍（2026-12-14 实测，与 SPEC §3.8 字面「null, 2」不同，需架构师裁定）：
 *   全量 4022 条时三种口径实测 —— compact 约 44.3 万 B、indent 1 约 57.4 万 B、
 *   indent 2 约 67.0 万 B。AC-C8 / §3.1 的体积上限是 600,000 B，indent 2 直接越界；
 *   而 SPEC §1.4 自报的原型体积 442,468 B 恰好等于 compact 口径，说明上限本来就是按
 *   compact 定的。故这里用 compact（JSON.stringify(obj) + '\n'），既满足 AC-C8，
 *   也给后续提交增长留出余量；若架构师裁定改回缩进，必须同步上调 AC-C8 上限。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = resolve(HERE, '..')

export const DEFAULT_OUT = 'apps/web-overlay/src/navsphere/content/changelog.json'
export const OVERRIDES_PATH = 'apps/web-overlay/src/navsphere/content/changelog-overrides.json'
export const ROOT_PACKAGE_JSON = 'package.json'

/** 五组固定顺序（页面渲染顺序同此：新增→修复→优化→安全→其他） */
export const GROUP_ORDER = ['feat', 'fix', 'perf', 'security', 'other']
export const GROUP_LABELS = { feat: '新增', fix: '修复', perf: '优化', security: '安全', other: '其他' }

/** 规范前缀正则（唯一口径，ASCII 冒号为界，SPEC §3.2） */
const PREFIX_RE = /^([A-Za-z]+)(\([^)]*\))?!?:\s*/
const MERGE_RE = /^Merge\b/i
const SEMVER_RE = /^\d+\.\d+\.\d+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/

export const MAX_TITLE_CODEPOINTS = 120
export const MAX_SUMMARY_CHARS = 280
// 2026-12-23 全量历史恢复：6865 条提交 compact 约 768KB，旧 600KB 上限系 4022 条时定；
// 页面默认只 SSR 最近 7 天、按月分页，全量 JSON 不进 HTML，故上限上调至 900KB（仍防失控膨胀）。
// 2026-12-25 触顶止血（线63 路径乙）：生成物 773,805 B / 6,910 条已达 900KB 的 86%，
// 按近期增速约 6-7 天触顶硬失败、regen 停摆；上限先行上调至 2.5MB 买窗口（约 2-3 个月），
// 全量历史与丰富排版一律不删不简化。治本是按月分片（线63 路径甲），触发线：json >1.2MB
// 或 2027-01 前先到为准；分片落地后本上限转为单片上限（MAX_SHARD_BYTES）。
export const MAX_BYTES = 2500000

const FEATURE_GROUPS = new Set(['feat', 'fix', 'perf', 'security'])

/**
 * 三处受检的 NAVHUB_APP_VERSION 副本（SPEC §3.6：根 package.json 是唯一事实源，
 * core 为源、overlay/web 由 sync-manifest-parity 生成，三处都必须与根一致）。
 */
export const VERSION_COPY_PATHS = [
  'packages/core/src/plugin-manifest.ts',
  'apps/web-overlay/src/lib/plugins/plugin-manifest.ts',
  'apps/web/src/lib/plugins/plugin-manifest.ts',
]

/**
 * 分类：只由 %s 决定，与 diff 内容无关（SPEC §3.2）。
 * @param {string} subject 原始提交标题
 * @returns {'feat'|'fix'|'perf'|'security'|'other'} 五组之一
 */
export function classifySubject(subject) {
  const s = typeof subject === 'string' ? subject.trim() : ''
  if (MERGE_RE.test(s)) return 'other'
  const m = PREFIX_RE.exec(s)
  if (!m) return 'other'
  const prefix = m[1].toLowerCase()
  return FEATURE_GROUPS.has(prefix) ? prefix : 'other'
}

/**
 * 取原始前缀名（小写）；Merge 归 merge，非规范写法归 other（仅用于 stats.types 透明计数）。
 * @param {string} subject 原始提交标题
 * @returns {string}
 */
export function subjectPrefix(subject) {
  const s = typeof subject === 'string' ? subject.trim() : ''
  if (!s) return 'other'
  if (MERGE_RE.test(s)) return 'merge'
  const m = PREFIX_RE.exec(s)
  return m ? m[1].toLowerCase() : 'other'
}

/**
 * 空白折叠（含换行）+ trim，不改其它字符。
 * @param {unknown} input 任意文本
 * @returns {string}
 */
export function collapseWhitespace(input) {
  return String(input == null ? '' : input).replace(/\s+/g, ' ').trim()
}

/** 标题里的完整 40 位 sha（AC-C7：t 只存 7 位） */
const SHA40_RE = /(?<![0-9a-fA-F])[0-9a-fA-F]{40}(?![0-9a-fA-F])/g

/** 标题里的邮箱（AC-C7：t 不含作者邮箱；公开页面不留内部账号地址） */
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

/** 邮箱脱敏占位串 */
export const EMAIL_PLACEHOLDER = '[邮箱已隐藏]'

/**
 * 收敛标题里两类违反 AC-C7 的片段：完整 40 位 sha 截成 7 位、邮箱脱敏。
 * 真实数据（2026-12-14 导出实测）确实存在：2 条 merge 标题内嵌 40 位 sha
 * （`Merge commit '<sha>' of https://…`）、1 条提交标题写了内部账号邮箱。
 * @param {string} text 已折叠的标题
 * @returns {string}
 */
export function redactTitle(text) {
  return String(text).replace(SHA40_RE, (m) => m.slice(0, 7)).replace(EMAIL_RE, EMAIL_PLACEHOLDER)
}

/**
 * 去规范前缀 + 空白折叠 + trim；清洗后为空则回退原始折叠串（SPEC §3.2 / AC-C7）；
 * 末尾收敛 sha / 邮箱两条 AC-C7 不变量（见 redactTitle）。
 * @param {string} subject 原始提交标题
 * @returns {string}
 */
export function stripPrefixAndClean(subject) {
  const raw = collapseWhitespace(subject)
  const m = PREFIX_RE.exec(raw)
  const body = m ? collapseWhitespace(raw.slice(m[0].length)) : raw
  return redactTitle(body || raw)
}

/**
 * 按 Unicode 码点截断：超限取 max-1 码点 + 「…」，总长不超过 max（AC-C7）。
 * 用 Array.from 而非 slice，避免把代理对劈开（Turbopack 的 serde 会拒绝孤立代理）。
 * @param {string} text 标题
 * @param {number} max 码点上限，默认 120
 * @returns {string}
 */
export function truncateTitle(text, max) {
  const limit = typeof max === 'number' && max > 0 ? max : MAX_TITLE_CODEPOINTS
  const points = Array.from(String(text == null ? '' : text))
  if (points.length <= limit) return points.join('')
  return points.slice(0, limit - 1).join('') + '…'
}

/**
 * 解析 --input 导出文本：记录分隔 \u001e，字段分隔 \u001f，最多切 3 刀（余下归 %s）。
 * 字段顺序：40 位 %H、%aI、%an、%s（SPEC §3.8 导出格式冻结）。
 * 会剥掉 UTF-8 BOM：pwsh 的 `Out-File -Encoding utf8` 在 PowerShell 5.1 上带 BOM，
 * 不剥会让首条记录 sha 校验失败（本机实测）。
 * @param {string} text 导出文件全文
 * @returns {{sha:string,iso:string,author:string,subject:string}[]}
 */
export function parseExport(text) {
  const records = []
  const source = String(text == null ? '' : text).replace(/^\uFEFF/, '')
  const chunks = source.split('\u001e')
  let index = 0
  for (const chunk of chunks) {
    const raw = chunk.replace(/^\r?\n/, '')
    if (!raw.trim()) continue
    index += 1
    const parts = raw.split('\u001f')
    if (parts.length < 4) throw new Error('第 ' + index + ' 条记录字段不足 4 段（期望 %H/%aI/%an/%s）')
    const sha = parts[0].trim()
    const iso = parts[1].trim()
    const author = parts[2].trim()
    const subject = parts.slice(3).join('\u001f').replace(/\r?\n$/, '')
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('第 ' + index + ' 条记录 sha 非法：' + sha)
    if (!ISO_RE.test(iso)) throw new Error('第 ' + index + ' 条记录 %aI 非法：' + iso)
    if (!author) throw new Error('第 ' + index + ' 条记录 %an 为空（sha=' + sha.slice(0, 7) + '）')
    records.push({ sha, iso, author, subject })
  }
  return records
}

/**
 * 从 %aI 取日期部分：作者本地时区，不转 UTC（SPEC §3.1）。
 * @param {string} iso 完整 ISO8601
 * @returns {string} YYYY-MM-DD
 */
export function isoDate(iso) {
  return String(iso).slice(0, 10)
}

/**
 * 给某天找所属版本：闭区间包含判定，未命中回退 currentVersion（SPEC §3.7）。
 * @param {string} date YYYY-MM-DD
 * @param {{version:string,startDate:string,endDate:string}[]} releases
 * @param {string} currentVersion
 * @returns {string}
 */
export function versionForDate(date, releases, currentVersion) {
  for (const r of releases) {
    if (r.startDate <= date && date <= r.endDate) return r.version
  }
  return currentVersion
}

/**
 * 校验人工源 changelog-overrides.json（SPEC §3.4）。只读校验，绝不修复。
 * @param {any} overrides 解析后的对象
 * @param {{commitDates?: Set<string>, currentVersion?: string}} [opts]
 * @returns {string[]} 错误串（空数组=通过）
 */
export function validateOverrides(overrides, opts) {
  const options = opts || {}
  const errors = []
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    return ['changelog-overrides.json 顶层必须是对象']
  }
  if (overrides.schemaVersion !== 1) {
    errors.push('changelog-overrides.json schemaVersion 必须是 1，实为 ' + JSON.stringify(overrides.schemaVersion))
  }
  const releases = overrides.releases === undefined ? [] : overrides.releases
  if (!Array.isArray(releases)) {
    errors.push('changelog-overrides.json releases 必须是数组')
  } else {
    let prev = null
    for (let i = 0; i < releases.length; i += 1) {
      const rel = releases[i]
      const where = 'releases[' + i + ']'
      if (!rel || typeof rel !== 'object') {
        errors.push(where + ' 必须是对象')
        continue
      }
      if (typeof rel.version !== 'string' || !SEMVER_RE.test(rel.version)) {
        errors.push(where + ' version 非法（需 MAJOR.MINOR.PATCH）：' + JSON.stringify(rel.version))
      } else if (options.currentVersion && compareSemver(rel.version, options.currentVersion) > 0) {
        errors.push(where + ' version ' + rel.version + ' 高于根 package.json 的 ' + options.currentVersion)
      }
      if (!DATE_RE.test(String(rel.startDate || ''))) errors.push(where + ' startDate 非法（需 YYYY-MM-DD）：' + JSON.stringify(rel.startDate))
      if (!DATE_RE.test(String(rel.endDate || ''))) errors.push(where + ' endDate 非法（需 YYYY-MM-DD）：' + JSON.stringify(rel.endDate))
      if (DATE_RE.test(String(rel.startDate || '')) && DATE_RE.test(String(rel.endDate || '')) && rel.startDate > rel.endDate) {
        errors.push(where + ' 区间倒序：' + rel.startDate + ' > ' + rel.endDate)
      }
      if (prev) {
        if (!(rel.startDate > prev.startDate)) errors.push(where + ' 未按 startDate 升序（' + prev.startDate + ' → ' + rel.startDate + '）')
        else if (rel.startDate <= prev.endDate) errors.push(where + ' 与上一条区间重叠：' + prev.startDate + '..' + prev.endDate + ' vs ' + rel.startDate + '..' + rel.endDate)
      }
      prev = rel
    }
  }
  const days = overrides.days === undefined ? {} : overrides.days
  if (!days || typeof days !== 'object' || Array.isArray(days)) {
    errors.push('changelog-overrides.json days 必须是对象')
  } else {
    for (const date of Object.keys(days)) {
      const entry = days[date]
      if (!DATE_RE.test(date)) {
        errors.push('days 的 key 非法（需 YYYY-MM-DD）：' + JSON.stringify(date))
        continue
      }
      if (options.commitDates && !options.commitDates.has(date)) {
        errors.push('days[' + date + '] 是孤儿摘要：git 历史里当天没有任何提交')
      }
      if (!entry || typeof entry !== 'object') {
        errors.push('days[' + date + '] 必须是对象')
        continue
      }
      if (typeof entry.summary !== 'string') {
        errors.push('days[' + date + '].summary 必须是字符串')
        continue
      }
      const folded = collapseWhitespace(entry.summary)
      if (!folded) errors.push('days[' + date + '].summary 为空（不允许空摘要）')
      else if (Array.from(folded).length > MAX_SUMMARY_CHARS) errors.push('days[' + date + '].summary 超长：' + Array.from(folded).length + ' > ' + MAX_SUMMARY_CHARS)
      if (/[<>]/.test(entry.summary)) errors.push('days[' + date + '].summary 含 < 或 >（拒绝 HTML 注入）')
    }
  }
  return errors
}

/** SemVer 比较：a<b 返回 -1，相等 0，a>b 返回 1 */
function compareSemver(a, b) {
  const pa = String(a).split('.').map(Number)
  const pb = String(b).split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

/** 取某天的人工摘要（折叠后）；无则 null（SPEC §3.4 合并优先级：summary 只来自 overrides） */
function summaryForDate(overrides, date) {
  const entry = overrides && overrides.days ? overrides.days[date] : null
  if (!entry || typeof entry.summary !== 'string') return null
  const folded = collapseWhitespace(entry.summary)
  return folded || null
}

/**
 * 组装 changelog.json 对象（SPEC §3.1 字段集冻结，键序固定以保证字节确定性）。
 * 纯函数：不读盘、不看时钟；同一输入必然得到同一输出。
 * @param {{sha:string,iso:string,author:string,subject:string}[]} records parseExport 的结果
 * @param {any} overrides 人工源对象
 * @param {string} version 根 package.json 的版本
 * @returns {object} ChangelogFile
 */
export function buildChangelog(records, overrides, version) {
  const releases = ((overrides && overrides.releases) || []).map((r) => ({
    version: r.version,
    startDate: r.startDate,
    endDate: r.endDate,
  }))

  // 全局排序：时间倒序，同秒按 sha 升序（SPEC §3.8 确定性要求）
  const sorted = records
    .map((r) => ({ rec: r, ts: Date.parse(r.iso) }))
    .sort((a, b) => b.ts - a.ts || (a.rec.sha < b.rec.sha ? -1 : a.rec.sha > b.rec.sha ? 1 : 0))
    .map((x) => x.rec)

  const byDate = new Map()
  const types = {}
  const authorCount = {}
  for (const rec of sorted) {
    const date = isoDate(rec.iso)
    const group = classifySubject(rec.subject)
    const title = truncateTitle(stripPrefixAndClean(rec.subject), MAX_TITLE_CODEPOINTS)
    const type = subjectPrefix(rec.subject)
    types[type] = (types[type] || 0) + 1
    authorCount[rec.author] = (authorCount[rec.author] || 0) + 1
    let day = byDate.get(date)
    if (!day) {
      day = { date, summary: summaryForDate(overrides, date), count: 0, counts: { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }, commits: [] }
      byDate.set(date, day)
    }
    day.commits.push({ s: rec.sha.slice(0, 7), t: title, g: group })
    day.counts[group] += 1
    day.count += 1
  }

  const days = Array.from(byDate.values())
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((day) => ({
      date: day.date,
      version: versionForDate(day.date, releases, version),
      summary: day.summary,
      count: day.count,
      counts: day.counts,
      commits: day.commits,
    }))

  const groups = { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
  const monthMap = new Map()
  let total = 0
  for (const day of days) {
    total += day.count
    for (const g of GROUP_ORDER) groups[g] += day.counts[g]
    const month = day.date.slice(0, 7)
    let bucket = monthMap.get(month)
    if (!bucket) {
      bucket = { month, total: 0, feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
      monthMap.set(month, bucket)
    }
    bucket.total += day.count
    for (const g of GROUP_ORDER) bucket[g] += day.counts[g]
  }
  const months = Array.from(monthMap.values()).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))

  const sortedTypes = {}
  for (const key of Object.keys(types).sort()) sortedTypes[key] = types[key]

  const authors = Object.keys(authorCount)
    .map((name) => ({ name, count: authorCount[name] }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, 10)

  const dates = days.map((d) => d.date)
  return {
    schemaVersion: 1,
    generatedAt: sorted[0].iso,
    currentVersion: version,
    stats: {
      totalCommits: total,
      activeDays: days.length,
      range: { start: dates[dates.length - 1], end: dates[0] },
      featureCommits: groups.feat,
      groups,
      types: sortedTypes,
      months,
      authorCount: Object.keys(authorCount).length,
      authors,
    },
    releases,
    days,
  }
}

/** 序列化：compact + 结尾换行（口径见文件头「序列化取舍」，保证字节确定性） */
export function serializeChangelog(changelog) {
  return JSON.stringify(changelog) + '\n'
}

/**
 * 校验生成物的全部不变量（SPEC §3.1 / §3.3 / AC-C1 / AC-C6 / AC-C12）。
 * @param {any} changelog 生成物对象
 * @returns {string[]} 错误串（空数组=通过）
 */
export function validateChangelog(changelog) {
  const errors = []
  if (!changelog || typeof changelog !== 'object') return ['changelog 必须是对象']
  if (changelog.schemaVersion !== 1) errors.push('schemaVersion 必须是 1，实为 ' + JSON.stringify(changelog.schemaVersion))
  if (typeof changelog.currentVersion !== 'string' || !SEMVER_RE.test(changelog.currentVersion)) {
    errors.push('currentVersion 非法：' + JSON.stringify(changelog.currentVersion))
  }
  const days = Array.isArray(changelog.days) ? changelog.days : null
  if (!days) return errors.concat(['days 必须是数组'])
  const stats = changelog.stats
  if (!stats || typeof stats !== 'object') return errors.concat(['stats 必须是对象'])

  const seen = new Set()
  let prevDate = null
  let sumCount = 0
  const groupSum = { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
  const monthAgg = new Map()

  for (const day of days) {
    const where = 'days[' + (day && day.date) + ']'
    if (!DATE_RE.test(String((day && day.date) || ''))) {
      errors.push(where + ' date 非法')
      continue
    }
    if (seen.has(day.date)) errors.push(where + ' 日期重复')
    seen.add(day.date)
    if (prevDate !== null && !(day.date < prevDate)) errors.push(where + ' 未按日期严格倒序（上一条 ' + prevDate + '）')
    prevDate = day.date

    if (typeof day.version !== 'string' || !SEMVER_RE.test(day.version)) errors.push(where + ' version 非法：' + JSON.stringify(day.version))
    if (day.summary !== null && typeof day.summary !== 'string') errors.push(where + ' summary 必须为 string|null')
    if (typeof day.summary === 'string' && /[<>]/.test(day.summary)) errors.push(where + ' summary 含尖括号（拒绝 HTML 注入）')

    const commits = Array.isArray(day.commits) ? day.commits : []
    const counts = day.counts
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
      errors.push(where + ' counts 必须是对象')
    } else {
      const keys = Object.keys(counts).sort()
      if (keys.join(',') !== GROUP_ORDER.slice().sort().join(',')) errors.push(where + ' counts 字段集必须恰为五组，实为 ' + keys.join(','))
      let sum = 0
      for (const g of GROUP_ORDER) {
        const n = counts[g]
        if (!Number.isInteger(n) || n < 0) errors.push(where + ' counts.' + g + ' 非法：' + JSON.stringify(n))
        else {
          sum += n
          groupSum[g] += n
        }
      }
      if (sum !== commits.length) errors.push(where + ' Σcounts(' + sum + ') !== commits.length(' + commits.length + ')')
    }
    if (day.count !== commits.length) errors.push(where + ' count(' + day.count + ') !== commits.length(' + commits.length + ')')
    sumCount += commits.length

    for (const c of commits) {
      if (!/^[0-9a-f]{7}$/.test(String((c && c.s) || ''))) errors.push(where + ' 存在非 7 位短 sha：' + JSON.stringify(c && c.s))
      if (GROUP_ORDER.indexOf(c && c.g) === -1) errors.push(where + ' 存在非法分组 g：' + JSON.stringify(c && c.g))
      const t = String((c && c.t) || '')
      if (Array.from(t).length > MAX_TITLE_CODEPOINTS) errors.push(where + ' 标题超 ' + MAX_TITLE_CODEPOINTS + ' 码点：' + Array.from(t).length)
      if (/[0-9a-fA-F]{40}/.test(t)) errors.push(where + ' 标题里出现完整 40 位 sha')
      if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(t)) errors.push(where + ' 标题里出现邮箱')
    }

    const month = day.date.slice(0, 7)
    const bucket = monthAgg.get(month) || { total: 0, feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
    bucket.total += commits.length
    for (const c of commits) if (GROUP_ORDER.indexOf(c && c.g) !== -1) bucket[c.g] += 1
    monthAgg.set(month, bucket)
  }

  if (stats.totalCommits !== sumCount) errors.push('stats.totalCommits(' + stats.totalCommits + ') !== Σ days.count(' + sumCount + ')')
  if (stats.activeDays !== days.length) errors.push('stats.activeDays(' + stats.activeDays + ') !== days.length(' + days.length + ')')

  const groups = stats.groups || {}
  for (const g of GROUP_ORDER) {
    if (groups[g] !== groupSum[g]) errors.push('stats.groups.' + g + '(' + groups[g] + ') !== Σ counts(' + groupSum[g] + ')')
  }
  let groupTotal = 0
  for (const g of GROUP_ORDER) groupTotal += groups[g] || 0
  if (groupTotal !== stats.totalCommits) errors.push('Σ stats.groups(' + groupTotal + ') !== stats.totalCommits(' + stats.totalCommits + ')')
  if (stats.featureCommits !== groups.feat) errors.push('stats.featureCommits(' + stats.featureCommits + ') !== stats.groups.feat(' + groups.feat + ')')

  const typeKeys = Object.keys(stats.types || {})
  let typeTotal = 0
  let prevType = null
  for (const k of typeKeys) {
    if (prevType !== null && !(k > prevType)) errors.push('stats.types 键未按升序：' + prevType + ' → ' + k)
    prevType = k
    const n = stats.types[k]
    if (!Number.isInteger(n) || n < 1) errors.push('stats.types[' + k + '] 非法：' + JSON.stringify(n))
    else typeTotal += n
  }
  if (typeTotal !== stats.totalCommits) errors.push('Σ stats.types(' + typeTotal + ') !== stats.totalCommits(' + stats.totalCommits + ')')

  // generatedAt 必须是最新提交的 %aI；天级结构拿不回秒，秒级由 --check 逐字节比对兜底
  if (!ISO_RE.test(String(changelog.generatedAt || ''))) errors.push('generatedAt 不是 ISO8601：' + JSON.stringify(changelog.generatedAt))
  else if (days.length > 0 && isoDate(changelog.generatedAt) !== days[0].date) {
    errors.push('generatedAt(' + changelog.generatedAt + ') 的日期不是最新提交日 ' + days[0].date)
  }

  const range = stats.range || {}
  if (days.length > 0) {
    if (range.end !== days[0].date) errors.push('stats.range.end(' + range.end + ') !== 最新日期 ' + days[0].date)
    if (range.start !== days[days.length - 1].date) errors.push('stats.range.start(' + range.start + ') !== 最早日期 ' + days[days.length - 1].date)
  }

  const months = Array.isArray(stats.months) ? stats.months : []
  let monthSum = 0
  let prevMonth = null
  for (const m of months) {
    if (prevMonth !== null && !(m.month > prevMonth)) errors.push('stats.months 未按 month 升序：' + prevMonth + ' → ' + m.month)
    prevMonth = m.month
    monthSum += m.total || 0
    const agg = monthAgg.get(m.month)
    if (!agg) {
      errors.push('stats.months 含多余月份 ' + m.month)
      continue
    }
    if (m.total !== agg.total) errors.push('months[' + m.month + '].total(' + m.total + ') !== Σ days(' + agg.total + ')')
    for (const g of GROUP_ORDER) {
      if (m[g] !== agg[g]) errors.push('months[' + m.month + '].' + g + '(' + m[g] + ') !== Σ(' + agg[g] + ')')
    }
  }
  for (const key of monthAgg.keys()) {
    if (!months.some((m) => m.month === key)) errors.push('stats.months 缺少月份 ' + key)
  }
  if (monthSum !== stats.totalCommits) errors.push('Σ months.total(' + monthSum + ') !== stats.totalCommits(' + stats.totalCommits + ')')

  const authors = Array.isArray(stats.authors) ? stats.authors : []
  if (authors.length > 10) errors.push('stats.authors 超过 10 条：' + authors.length)
  if (!Number.isInteger(stats.authorCount) || stats.authorCount < 1) errors.push('stats.authorCount 非法：' + JSON.stringify(stats.authorCount))
  if (authors.length > (stats.authorCount || 0)) errors.push('stats.authors(' + authors.length + ') 多于去重作者数(' + stats.authorCount + ')')
  const seenNames = new Set()
  let authorSum = 0
  for (const a of authors) {
    const name = String((a && a.name) || '')
    if (!name) errors.push('stats.authors 含无名条目')
    else if (seenNames.has(name)) errors.push('stats.authors 作者重复：' + name)
    else seenNames.add(name)
    if (!Number.isInteger(a && a.count) || a.count < 1) errors.push('stats.authors[' + name + '].count 非法：' + JSON.stringify(a && a.count))
    else authorSum += a.count
    if (/@/.test(name)) errors.push('stats.authors 含邮箱特征：' + name)
  }
  if (authorSum > stats.totalCommits) errors.push('Σ stats.authors(' + authorSum + ') 超过 totalCommits(' + stats.totalCommits + ')')
  for (let i = 1; i < authors.length; i += 1) {
    const a = authors[i - 1]
    const b = authors[i]
    if (a.count < b.count) errors.push('stats.authors 未按 count 降序')
    else if (a.count === b.count && !(a.name < b.name)) errors.push('stats.authors 同条数未按 name 升序')
  }

  const releases = Array.isArray(changelog.releases) ? changelog.releases : []
  let prevRel = null
  for (let i = 0; i < releases.length; i += 1) {
    const rel = releases[i]
    const where = 'releases[' + i + ']'
    if (typeof (rel && rel.version) !== 'string' || !SEMVER_RE.test(rel.version)) errors.push(where + ' version 非法：' + JSON.stringify(rel && rel.version))
    if (!DATE_RE.test(String((rel && rel.startDate) || '')) || !DATE_RE.test(String((rel && rel.endDate) || ''))) {
      errors.push(where + ' 日期非法：' + JSON.stringify(rel))
      continue
    }
    if (rel.startDate > rel.endDate) errors.push(where + ' 区间倒序')
    if (prevRel) {
      if (!(rel.startDate > prevRel.startDate)) errors.push(where + ' 未按 startDate 升序')
      else if (rel.startDate <= prevRel.endDate) errors.push(where + ' 与上一条区间重叠')
    }
    prevRel = rel
  }

  // 每一天的 version 必须与区间推导一致（未覆盖回退 currentVersion）
  for (const day of days) {
    if (!DATE_RE.test(String((day && day.date) || ''))) continue
    const expect = versionForDate(day.date, releases, changelog.currentVersion)
    if (day.version !== expect) errors.push('days[' + day.date + '].version(' + day.version + ') !== 区间推导值(' + expect + ')')
  }

  return errors
}

/** 读根 package.json 的 version；读不到或非法直接抛错（不静默兜底） */
export function readRootVersion(absPath) {
  const target = absPath || join(REPO_ROOT, ROOT_PACKAGE_JSON)
  let pkg
  try {
    pkg = JSON.parse(readFileSync(target, 'utf8'))
  } catch (e) {
    throw new Error('根 package.json 读取失败：' + target + ' —— ' + (e instanceof Error ? e.message : String(e)))
  }
  if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
    throw new Error('根 package.json 的 version 非法（需 MAJOR.MINOR.PATCH）：' + JSON.stringify(pkg.version))
  }
  return pkg.version
}

/** 在某个文件里定位 NAVHUB_APP_VERSION 的值与行号；找不到返回 missing */
export function findVersionConstant(absPath) {
  if (!existsSync(absPath)) return { path: absPath, line: null, value: null, missing: true }
  const lines = readFileSync(absPath, 'utf8').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const m = /NAVHUB_APP_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(lines[i])
    if (m) return { path: absPath, line: i + 1, value: m[1], missing: false }
  }
  return { path: absPath, line: null, value: null, missing: true }
}

/** 取根 package.json 里 version 所在行号（错误信息要报 文件:行） */
function rootVersionLine(absPath) {
  try {
    const lines = readFileSync(absPath || join(REPO_ROOT, ROOT_PACKAGE_JSON), 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) if (/"version"\s*:/.test(lines[i])) return i + 1
  } catch {
    return '?'
  }
  return '?'
}

/**
 * 校验版本号单一事实源同步（SPEC §3.6 / AC-C11）：根 package.json.version 必须与三处
 * NAVHUB_APP_VERSION 副本一致，不一致时报出两边 文件:行。
 * @returns {string[]} 错误串（空数组=通过）
 */
export function checkVersionSync(rootVersion, root) {
  const base = root || REPO_ROOT
  const errors = []
  const pkgLine = rootVersionLine(join(base, ROOT_PACKAGE_JSON))
  for (const rel of VERSION_COPY_PATHS) {
    const found = findVersionConstant(join(base, rel))
    if (found.missing) {
      errors.push(rel + ': 未找到 NAVHUB_APP_VERSION 常量（期望 = 根 package.json:' + pkgLine + ' 的 ' + rootVersion + '）')
      continue
    }
    if (found.value !== rootVersion) {
      errors.push(rel + ':' + found.line + ' NAVHUB_APP_VERSION = ' + JSON.stringify(found.value) + ' 与根 package.json:' + pkgLine + ' = ' + JSON.stringify(rootVersion) + ' 不一致')
    }
  }
  return errors
}

/** 读 overrides；文件不存在返回空壳（首次落地允许尚无人工摘要） */
export function readOverrides(absPath) {
  const target = absPath || join(REPO_ROOT, OVERRIDES_PATH)
  if (!existsSync(target)) return { schemaVersion: 1, releases: [], days: {} }
  try {
    return JSON.parse(readFileSync(target, 'utf8'))
  } catch (e) {
    throw new Error(target + ' 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)))
  }
}

const EXPORT_HINT = [
  '本机 Node 子进程 git 不可用（沙箱 EPERM）。请先在 pwsh 里导出，再用 --input 传入：',
  '',
  '  git log --format="%H%x1f%aI%x1f%an%x1f%s%x1e" | Out-File -Encoding utf8 -NoNewline $env:TEMP\\navhub-changelog-export.txt',
  '  node scripts/gen-changelog.mjs --input $env:TEMP\\navhub-changelog-export.txt',
].join('\n')

/** 取提交记录：优先 --input；否则直接跑 git；git 不可得时 exit 2 并打印导出命令 */
export function loadRecords(inputPath) {
  if (inputPath) {
    if (!existsSync(inputPath)) {
      process.stderr.write('--input 指定的文件不存在：' + inputPath + '\n\n' + EXPORT_HINT + '\n')
      process.exit(2)
    }
    return parseExport(readFileSync(inputPath, 'utf8'))
  }
  try {
    const out = execFileSync('git', ['log', '--format=%H%x1f%aI%x1f%an%x1f%s%x1e'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      cwd: REPO_ROOT,
    })
    return parseExport(out)
  } catch (e) {
    const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : 'unknown'
    process.stderr.write('无法直接运行 git（' + code + '）。\n\n' + EXPORT_HINT + '\n')
    process.exit(2)
  }
}

/** 把相对路径按仓库根解析，绝对路径原样 */
function toAbs(p) {
  return isAbsolute(p) ? p : resolve(REPO_ROOT, p)
}

function parseArgs(argv) {
  const opts = { input: null, out: DEFAULT_OUT, check: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--input') opts.input = toAbs(argv[(i += 1)] || '')
    else if (a === '--out') opts.out = toAbs(argv[(i += 1)] || '')
    else if (a === '--check') opts.check = true
    else if (a === '--help' || a === '-h') opts.help = true
    else {
      process.stderr.write('未知参数：' + a + '\n用法：node scripts/gen-changelog.mjs [--input <git-log.txt>] [--out <path>] [--check]\n')
      process.exit(2)
    }
  }
  return opts
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write('用法：node scripts/gen-changelog.mjs [--input <git-log.txt>] [--out <path>] [--check]\n')
    return
  }
  const records = loadRecords(opts.input)
  if (records.length === 0) {
    process.stderr.write('导出文件里没有任何提交记录（0 条），拒绝生成空数据\n')
    process.exit(1)
  }
  const rootVersion = readRootVersion()
  const overrides = readOverrides()
  const commitDates = new Set(records.map((r) => isoDate(r.iso)))

  const preErrors = checkVersionSync(rootVersion).concat(validateOverrides(overrides, { commitDates, currentVersion: rootVersion }))
  if (preErrors.length > 0) {
    process.stderr.write('校验失败：\n  ' + preErrors.join('\n  ') + '\n')
    process.exit(1)
  }

  const changelog = buildChangelog(records, overrides, rootVersion)
  const invariantErrors = validateChangelog(changelog)
  if (invariantErrors.length > 0) {
    process.stderr.write('生成结果不满足不变量：\n  ' + invariantErrors.join('\n  ') + '\n')
    process.exit(1)
  }

  const text = serializeChangelog(changelog)
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_BYTES) {
    process.stderr.write('体积超限：' + bytes + ' B > ' + MAX_BYTES + ' B（不得删记录压体积；已达止血上限，须落地按月分片，见线63 路径甲）\n')
    process.exit(1)
  }

  const outAbs = opts.out
  if (opts.check) {
    if (!existsSync(outAbs)) {
      process.stderr.write('--check 失败：生成物不存在 ' + outAbs + '\n')
      process.exit(1)
    }
    const disk = readFileSync(outAbs, 'utf8')
    if (disk !== text) {
      let at = 0
      const max = Math.min(disk.length, text.length)
      while (at < max && disk[at] === text[at]) at += 1
      const line = disk.slice(0, at).split('\n').length
      process.stderr.write(
        '--check 失败：磁盘 changelog.json 与重算结果不一致\n' +
          '  磁盘 ' + Buffer.byteLength(disk, 'utf8') + ' B / 重算 ' + bytes + ' B；首个差异在第 ' + line + ' 行附近\n' +
          '  磁盘：' + JSON.stringify(disk.slice(Math.max(0, at - 40), at + 60)) + '\n' +
          '  重算：' + JSON.stringify(text.slice(Math.max(0, at - 40), at + 60)) + '\n' +
          '  生成物只能由本生成器重出，禁止手改。\n',
      )
      process.exit(1)
    }
    process.stdout.write('OK changelog.json 与重算结果一致（' + bytes + ' B，' + changelog.stats.totalCommits + ' 条 / ' + changelog.stats.activeDays + ' 天）\n')
    return
  }

  writeFileSync(outAbs, text, 'utf8')
  process.stdout.write(
    '已生成 ' + outAbs + '\n' +
      '  ' + bytes + ' B，' + changelog.stats.totalCommits + ' 条提交 / ' + changelog.stats.activeDays + ' 个活跃日 / ' + changelog.stats.range.start + '..' + changelog.stats.range.end + '\n' +
      '  五组 ' + GROUP_ORDER.map((g) => g + '=' + changelog.stats.groups[g]).join(' ') + '\n' +
      '  当前版本 ' + changelog.currentVersion + '，generatedAt ' + changelog.generatedAt + '\n',
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
