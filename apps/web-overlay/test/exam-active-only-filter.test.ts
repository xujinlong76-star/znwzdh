/**
 * /exam「只看进行中」筛选测试（2026-12-02 进化轮 W3）：
 *  - 口径 = 可办级 hasActionableNodes（W2 实测裁决：2026-12-02 当天
 *    考试级 ongoing/today 为 0 场、不可用；节点级会漏军队文职、考研）；
 *  - 门控/计数/默认态/URL 参数/挂载/空态，now 注入写法仿 exam-urgency.test.ts；
 *  - 计数与真实数据一致：2026-12-02 进行中 8 场、全部 12 场；
 *  - exam-calendar.ts 零改动：筛选只做消费层谓词（新文件
 *    src/lib/exam-active-filter.ts + page.tsx 内调用）。
 *  - 2026-12-02 10:22 轮：删 nextActionableNode/formatMonthDay（F1/F2），
 *    aria-pressed → aria-current（F3/C4），口径说明行（C1），标题跟随
 *    筛选态（C3），focus-visible（C5）；用例 20 → 19。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EXAMS } from '../src/lib/exam-calendar'
import {
  activeExams,
  filterExams,
  parseExamFilter,
} from '../src/lib/exam-active-filter'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 2026-12-02 09:28 北京时间（W2 实测同一时刻，UTC 01:28） */
const DEC_02_0928_CST = Date.UTC(2026, 11, 2, 1, 28, 0)
/** 2026-12-07 08:00 北京时间：ended 增至 8 场、可办场 8 → 5（W2 快照） */
const DEC_07_0800_CST = Date.UTC(2026, 11, 7, 0, 0, 0)

describe('parseExamFilter（?filter= 参数解析）', () => {
  it('缺省回落 active：默认只看进行中', () => {
    expect(parseExamFilter(undefined)).toBe('active')
  })

  it("'all' 看全部，'active' 显式进行中", () => {
    expect(parseExamFilter('all')).toBe('all')
    expect(parseExamFilter('active')).toBe('active')
  })

  it("非法值回落 active：'ended' / 'ALL' / 空串都不认", () => {
    expect(parseExamFilter('ended')).toBe('active')
    expect(parseExamFilter('ALL')).toBe('active')
    expect(parseExamFilter('')).toBe('active')
  })

  it('数组值回落 active（?filter=all&filter=active 不歧义）', () => {
    expect(parseExamFilter(['all', 'active'])).toBe('active')
  })
})

describe('activeExams / filterExams（可办级口径，真实数据）', () => {
  it('2026-12-02 进行中 8 场、全部 12 场，计数与 W2 实测一致', () => {
    expect(activeExams(EXAMS, DEC_02_0928_CST)).toHaveLength(8)
    expect(filterExams(EXAMS, 'active', DEC_02_0928_CST)).toHaveLength(8)
    expect(filterExams(EXAMS, 'all', DEC_02_0928_CST)).toHaveLength(12)
    expect(EXAMS).toHaveLength(12)
  })

  it('进行中 8 场 id 与 W2 实测一致，且保持 EXAMS 原顺序', () => {
    expect(activeExams(EXAMS, DEC_02_0928_CST).map((e) => e.id)).toEqual([
      'cet',
      'shengkao',
      'jiaoshi-mianshi',
      'jundui-wenzhi',
      'jingkao',
      'kaoyan',
      'guangdong-zikao-2027-01',
      'shanghai-zikao',
    ])
  })

  it('滤掉 4 场彻底办完的：国考、成考、江苏自考、广东自考', () => {
    const ids = activeExams(EXAMS, DEC_02_0928_CST).map((e) => e.id)
    expect(ids).not.toContain('guokao')
    expect(ids).not.toContain('chengkao')
    expect(ids).not.toContain('jiangsu-zikao')
    expect(ids).not.toContain('guangdong-zikao')
  })

  it('R1 前例保留：上海自考统考已结束、成绩查询仍可办，仍在进行中', () => {
    const ids = activeExams(EXAMS, DEC_02_0928_CST).map((e) => e.id)
    expect(ids).toContain('shanghai-zikao')
  })

  it('节点级口径会漏的两场在可办级里：军队文职、考研（准考证节点尚未开始）', () => {
    const ids = activeExams(EXAMS, DEC_02_0928_CST).map((e) => e.id)
    expect(ids).toContain('jundui-wenzhi')
    expect(ids).toContain('kaoyan')
  })

  it('12-07 快照：可办场 8 → 5，谓词随 now 自动跟随翻日', () => {
    expect(activeExams(EXAMS, DEC_07_0800_CST).map((e) => e.id)).toEqual([
      'cet',
      'jundui-wenzhi',
      'kaoyan',
      'guangdong-zikao-2027-01',
      'shanghai-zikao',
    ])
  })
})

describe('F1/F2 删除守卫（10:22 轮）：预告函数与不可达分支已删干净', () => {
  it('lib 不再导出 nextActionableNode / formatMonthDay', () => {
    const lib = read('src/lib/exam-active-filter.ts')
    expect(lib).not.toContain('export function nextActionableNode')
    expect(lib).not.toContain('export function formatMonthDay')
    expect(lib).not.toContain('nextExamNode(')
  })

  it('page 不再引用预告函数与日期格式化，空态只留「已全部结束」', () => {
    const page = read('src/app/exam/page.tsx')
    expect(page).not.toContain('nextAction')
    expect(page).not.toContain('formatMonthDay')
    expect(page).toContain('近期暂无进行中的考试')
    expect(page).toContain('本轮{EXAMS.length}场考试已全部结束')
    expect(page).toContain('查看全部{EXAMS.length}场')
  })
})

describe('page.tsx 挂载守卫（服务端直出 + tab + 空态）', () => {
  const page = read('src/app/exam/page.tsx')

  it('服务端组件读 searchParams：签名 await、无 useState、无客户端过滤', () => {
    expect(page).toContain('searchParams?: Promise<')
    expect(page).toContain('await searchParams')
    expect(page).toContain('parseExamFilter(')
    expect(page).not.toContain('useState')
    expect(page).not.toContain('useSearchParams')
  })

  it('倒计时 section 标题行附近挂 tab 组：带计数、aria-current、44px 触达、focus-visible、口径说明', () => {
    const headingAt = page.indexOf('exam-countdown-heading')
    const tabAt = page.indexOf('aria-label="考试筛选"')
    const gridAt = page.indexOf('shownExams.map((exam)')
    expect(headingAt).toBeGreaterThan(0)
    expect(tabAt).toBeGreaterThan(headingAt)
    expect(gridAt).toBeGreaterThan(tabAt)
    expect(page).toContain('进行中（{activeList.length}）')
    expect(page).toContain('全部（{EXAMS.length}）')
    // F3/C4：链接上不用 aria-pressed，当前 tab 用 aria-current="page"
    expect(page).toContain("aria-current={filter === 'active' ? 'page' : undefined}")
    expect(page).toContain("aria-current={filter === 'all' ? 'page' : undefined}")
    expect(page).not.toContain('aria-pressed')
    expect(page).toContain('min-h-11')
    expect(page).toContain('href="/exam?filter=all"')
    // C5：键盘焦点可见描边；C1：口径说明行写清「进行中」的含义
    expect(page).toContain('focus-visible:outline-2')
    expect(page).toContain('focus-visible:outline-sky-500')
    expect(page).toContain('「进行中」指仍有可办事项')
    expect(page).toContain('已办完的场次收进「全部」里备查')
    // 390px 不溢出：tab 组横向滚动、tab 不换行收缩
    expect(page).toContain('overflow-x-auto')
    expect(page).toContain('shrink-0')
  })

  it('C3：标题与导语跟随筛选态，不再恒写 12 场', () => {
    expect(page).toContain('`${shownExams.length}场大考倒计时`')
    expect(page).toContain('进行中 ${shownExams.length} 场：')
    expect(page).toContain('已办完的场次在「全部」里备查')
    expect(page).not.toContain('`${EXAMS.length}场大考倒计时`')
  })

  it('列表渲染过滤后的 shownExams，不再直接渲染 EXAMS 全量', () => {
    expect(page).toContain('shownExams.map((exam)')
    expect(page).toContain('filterExams(EXAMS, filter, nowMs)')
    expect(page).not.toContain('{EXAMS.map((exam)')
  })

  it('进行中为空时显示「已全部结束」而非空白页，不再有不可达的预告分支', () => {
    expect(page).toContain('近期暂无进行中的考试')
    expect(page).toContain('本轮{EXAMS.length}场考试已全部结束')
    expect(page).toContain('查看全部{EXAMS.length}场')
    expect(page).not.toContain('nextAction')
    expect(page).not.toContain('下一个：')
    // C10：空态 CTA 与国考「打印前清单」链接也有 focus-visible（不只 tab 有）
    expect(page).toContain(
      'border-sky-500/25 bg-sky-500/5 px-3.5 text-sm font-medium text-sky-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-400',
    )
    expect(page).toContain(
      'hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-400',
    )
  })

  it('不碰 C8 双考卡挂载区：本基底无双考卡，不引入其代码', () => {
    expect(page).not.toContain('WeekendDualExamCard')
  })

  it('exam-calendar.ts 零改动：筛选只做消费层谓词', () => {
    const lib = read('src/lib/exam-active-filter.ts')
    expect(lib).toContain("from './exam-calendar'")
    expect(lib).toContain('hasActionableNodes')
    expect(lib).not.toContain('examNodeStatus(')
    expect(lib).not.toContain('export function examStatus')
  })
})
