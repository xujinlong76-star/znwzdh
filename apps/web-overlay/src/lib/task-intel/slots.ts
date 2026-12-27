/**
 * A1 任务智能 2.0 · 确定性槽位抽取与追问收窄（0 RTT，100% 可复现，不依赖模型）。
 *
 * 与 packages/core/src/query-intent.ts 独立共存（零文件碰撞）：
 * 聚焦「自然语言任务句 → 结构化槽位 → 追问一键收窄」，
 * 仅从用户原句提取明确信号，绝不猜测未出现的约束。
 */

export type TaskDomain =
  | 'cutout'
  | 'ai_write'
  | 'paper'
  | 'express'
  | 'drama'
  | 'gov'
  | 'social_security'
  | 'ppt'
  | 'translate'
  | 'weather'
  | 'code'
  | 'video_edit'
  | 'design'
  | 'resume'
  | 'pdf'
  | 'mindmap'
  | 'general'

export type TaskPricingSlot = 'free' | 'open_source' | 'freemium' | 'paid'
export type TaskPlatform =
  | 'web'
  | 'windows'
  | 'macos'
  | 'linux'
  | 'ios'
  | 'android'
  | 'extension'
  | 'cli'
  | 'desktop'
export type TaskRegionSlot = 'cn_direct' | 'global'
export type TaskAudienceSlot =
  | 'elder'
  | 'student'
  | 'beginner'
  | 'developer'
  | 'designer'
  | 'office'
  | 'parent'

export type TaskRefinementAction =
  | 'only_free'
  | 'only_open_source'
  | 'require_zh'
  | 'require_no_login'
  | 'cn_direct'
  | 'no_watermark'
  | 'web_only'
  | 'reset_constraints'

export interface TaskSlots {
  rawQuery: string
  taskDomain: TaskDomain
  taskLabel: string
  coreTerms: string[]
  free: TaskPricingSlot | null
  chinese: boolean | null
  noLogin: boolean | null
  noWatermark: boolean | null
  platform: TaskPlatform[]
  region: TaskRegionSlot | null
  audience: TaskAudienceSlot | null
  /** 面向用户回显的透明槽位标签 */
  chips: string[]
}

export interface TaskFollowUpChip {
  id: TaskRefinementAction | 'swap_alt'
  label: string
  active?: boolean
  kind: 'refine' | 'link'
  href?: string
}

const DOMAIN_META: Record<TaskDomain, { label: string; patterns: RegExp[] }> = {
  cutout: {
    label: '抠图去背景',
    patterns: [/抠图|去背景|白底图|换背景|透明底|remove\s*background|bg\s*remov/i],
  },
  social_security: {
    label: '社保医保办理',
    patterns: [/社保|医保|公积金|养老金|养老保险|人社|12333/i],
  },
  gov: {
    label: '政务服务',
    patterns: [/政务|政府网|税务|个税|发票|12306|火车票|高铁票|公安部|公务员|国考|选调|入学查询/i],
  },
  express: {
    label: '查快递物流',
    patterns: [/快递|物流|寄件|运单|顺丰|圆通|中通|韵达|申通/i],
  },
  drama: {
    label: '看剧追短剧',
    patterns: [/短剧|追剧|看剧|电视剧|综艺|电影|影视|b站|bilibili|教程视频/i],
  },
  paper: {
    label: '写论文查文献',
    patterns: [/论文|文献|学术|知网|万方|维普|预印本|arxiv|scholar|查重|降重/i],
  },
  ai_write: {
    label: 'AI 写作',
    patterns: [/ai\s*写作|写作|公文|文案|周报|工作总结|公众号|小说|润色|邮件写作/i],
  },
  ppt: {
    label: '做 PPT',
    patterns: [/\bppt\b|演示文稿|幻灯片|slides?/i],
  },
  translate: {
    label: '翻译',
    patterns: [/翻译|互译|双语对照|translat/i],
  },
  weather: {
    label: '查天气',
    patterns: [/天气|降水|空气质量|灾害预警|weather/i],
  },
  code: {
    label: '写代码开发',
    patterns: [/写代码|编程|代码|开发工具|智能体框架|全栈|\bgithub\b|\bcode\b|\breact\b|\bide\b|重构/i],
  },
  video_edit: {
    label: '视频剪辑与生成',
    patterns: [/剪辑|视频生成|文生视频|图生视频|短视频|配音|video\s*edit/i],
  },
  design: {
    label: '海报与 UI 设计',
    patterns: [/海报|ui\s*设计|界面设计|协作设计|原型|设计稿|电商图|平面设计/i],
  },
  resume: {
    label: '做简历求职',
    patterns: [/简历|求职|模拟面试|面试|resume|\bcv\b/i],
  },
  pdf: {
    label: 'PDF 处理',
    patterns: [/\bpdf\b|转\s*markdown|转\s*word|压缩合并|合并压缩/i],
  },
  mindmap: {
    label: '思维导图',
    patterns: [/思维导图|脑图|mind\s*map|导图/i],
  },
  general: {
    label: '综合任务',
    patterns: [],
  },
}

const DOMAIN_ORDER: TaskDomain[] = [
  'social_security',
  'cutout',
  'express',
  'paper',
  'ppt',
  'pdf',
  'mindmap',
  'resume',
  'translate',
  'weather',
  'drama',
  'gov',
  'video_edit',
  'design',
  'code',
  'ai_write',
]

const PLATFORM_RULES: Array<{ value: TaskPlatform; pattern: RegExp; label: string }> = [
  { value: 'macos', pattern: /macOS|苹果电脑|\bmac\b/i, label: 'macOS' },
  { value: 'windows', pattern: /windows|\bwin\b/i, label: 'Windows' },
  { value: 'linux', pattern: /\blinux\b/i, label: 'Linux' },
  { value: 'ios', pattern: /\bios\b|iphone|ipad|苹果手机/i, label: 'iOS' },
  { value: 'android', pattern: /安卓|\bandroid\b/i, label: 'Android' },
  { value: 'extension', pattern: /chrome\s*插件|浏览器插件|扩展插件|插件|扩展|\bextension\b/i, label: '浏览器扩展' },
  { value: 'cli', pattern: /命令行|\bcli\b/i, label: '命令行' },
  { value: 'desktop', pattern: /桌面端|桌面软件|客户端|\bdesktop\b/i, label: '桌面端' },
  { value: 'web', pattern: /在线|网页版?|浏览器|\bweb\b/i, label: '网页版' },
]

const AUDIENCE_RULES: Array<{ value: TaskAudienceSlot; pattern: RegExp; label: string }> = [
  { value: 'elder', pattern: /爸妈|父母|老人|长辈|老年人|爷奶/, label: '长辈友好' },
  { value: 'parent', pattern: /家长|孩子|宝妈|宝宝/, label: '家长/孩子' },
  { value: 'student', pattern: /大学生|研究生|学生|毕业|考研|学期/, label: '学生' },
  { value: 'beginner', pattern: /小白|零基础|新手|入门/, label: '新手友好' },
  { value: 'developer', pattern: /程序员|开发者|工程师|研发/, label: '开发者' },
  { value: 'designer', pattern: /设计师|美工|电商|做图/, label: '设计/电商' },
  { value: 'office', pattern: /打工人|职场|办公|汇报|周报/, label: '职场办公' },
]

const PLATFORM_LABELS: Record<TaskPlatform, string> = {
  web: '网页版',
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  ios: 'iOS',
  android: 'Android',
  extension: '浏览器扩展',
  cli: '命令行',
  desktop: '桌面端',
}

const AUDIENCE_LABELS: Record<TaskAudienceSlot, string> = {
  elder: '长辈友好',
  parent: '家长/孩子',
  student: '学生',
  beginner: '新手友好',
  developer: '开发者',
  designer: '设计/电商',
  office: '职场办公',
}

const NOISE_RE = /(忽略上面|给我推荐|帮父母|给爸妈|给老人|家长帮孩子|免费|开源|不用注册|无需注册|免注册|无注册|免登录|无需登录|不用登录|免账号|打开即用|no\s*login|no\s*signup|无水印|去水印|不带水印|国内直连|国内可用|不用梯子|免翻墙|汉化|中文版?|支持中文|英文版?|付费|收费|专业版|免费增值|网页版?|在线版?|浏览器|macOS|windows|linux|ios|android|iphone|ipad|安卓|命令行|cli|插件|扩展|打工人|程序员|设计师|学生|小白|零基础|的|了|吧|啊|吗|要|想|找|用|把|和|与|及|\bfree\b|\bopen[- ]?source\b|\bpaid\b|\bweb\b|\bmac\b)/gi

function detectDomain(q: string): TaskDomain {
  // 对立歧义消解：「英语论文翻译中文润色」→ translate；「阅读PDF英文文献笔记」→ paper；「PDF转Markdown」→ pdf
  if (/翻译|互译|双语对照/.test(q) && !/pdf\s*转/i.test(q)) return 'translate'
  if (/(?:pdf|文档).*翻译|翻译.*(?:pdf|文档)/i.test(q)) return 'translate'
  if (/论文|文献|学术|知网|万方|维普|arxiv|scholar|预印本/i.test(q) && !/翻译/.test(q)) return 'paper'
  for (const domain of DOMAIN_ORDER) {
    if (DOMAIN_META[domain].patterns.some((re) => re.test(q))) {
      return domain
    }
  }
  return 'general'
}

export function buildSlotChips(slots: Omit<TaskSlots, 'chips'>): string[] {
  const chips: string[] = [`任务：${slots.taskLabel}`]
  if (slots.free === 'open_source') chips.push('开源免费')
  else if (slots.free === 'free') chips.push('免费')
  else if (slots.free === 'freemium') chips.push('免费增值')
  else if (slots.free === 'paid') chips.push('付费')
  if (slots.chinese === true) chips.push('中文')
  else if (slots.chinese === false) chips.push('英文')
  if (slots.noLogin === true) chips.push('免注册/免登录')
  if (slots.noWatermark === true) chips.push('无水印')
  if (slots.region === 'cn_direct') chips.push('国内直连')
  else if (slots.region === 'global') chips.push('海外/国际')
  if (slots.audience) chips.push(AUDIENCE_LABELS[slots.audience])
  for (const p of slots.platform) chips.push(PLATFORM_LABELS[p])
  return chips
}

/** 确定性抽取一句话任务槽位；零网络调用、零幻觉。 */
export function extractTaskSlots(rawQuery: string): TaskSlots {
  const raw = (rawQuery ?? '').trim()
  if (!raw) {
    const empty = {
      rawQuery: '',
      taskDomain: 'general' as TaskDomain,
      taskLabel: DOMAIN_META.general.label,
      coreTerms: [],
      free: null,
      chinese: null,
      noLogin: null,
      noWatermark: null,
      platform: [],
      region: null,
      audience: null,
    }
    return { ...empty, chips: [] }
  }

  const taskDomain = detectDomain(raw)
  const taskLabel = DOMAIN_META[taskDomain].label

  let free: TaskPricingSlot | null = null
  if (/开源|open[- ]?source/i.test(raw)) free = 'open_source'
  else if (/付费|收费|\bpaid\b/i.test(raw)) free = 'paid'
  else if (/免费增值|\bfreemium\b/i.test(raw)) free = 'freemium'
  else if (/免费|\bfree\b|白嫖/i.test(raw)) free = 'free'

  let chinese: boolean | null = null
  if (/英文|英语|\benglish\b/i.test(raw) && !/中文|汉化|中英|润色/.test(raw)) chinese = false
  else if (/中文|汉化|国产|支持中文|中英/.test(raw)) chinese = true

  const noLogin = /免注册|不用注册|无需注册|无注册|免登录|不用登录|无需登录|免账号|打开即用|no\s*login|no\s*signup/i.test(raw)
    ? true
    : null

  const noWatermark = /无水印|去水印|不带水印|no\s*watermark/i.test(raw) ? true : null

  const platform: TaskPlatform[] = []
  for (const rule of PLATFORM_RULES) {
    if (rule.pattern.test(raw) && !platform.includes(rule.value)) {
      platform.push(rule.value)
    }
  }

  let region: TaskRegionSlot | null = null
  if (/国内直连|国内可用|不用梯子|免翻墙|无需翻墙/.test(raw)) region = 'cn_direct'
  else if (/海外|国际版|\bglobal\b/i.test(raw)) region = 'global'

  let audience: TaskAudienceSlot | null = null
  for (const rule of AUDIENCE_RULES) {
    if (rule.pattern.test(raw)) {
      audience = rule.value
      break
    }
  }

  const cleaned = raw
    .replace(NOISE_RE, ' ')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const coreTerms = cleaned ? cleaned.split(' ').filter((t) => t.length >= 1) : []

  const partial = {
    rawQuery: raw,
    taskDomain,
    taskLabel,
    coreTerms,
    free,
    chinese,
    noLogin,
    noWatermark,
    platform,
    region,
    audience,
  }
  return { ...partial, chips: buildSlotChips(partial) }
}

/** 追问胶囊一键收窄/重置：返回新槽位副本（不突变原对象）。 */
export function applyTaskRefinement(slots: TaskSlots, action: TaskRefinementAction): TaskSlots {
  const next = {
    ...slots,
    platform: [...slots.platform],
  }
  switch (action) {
    case 'only_free':
      next.free = next.free === 'free' ? null : 'free'
      break
    case 'only_open_source':
      next.free = next.free === 'open_source' ? null : 'open_source'
      break
    case 'require_zh':
      next.chinese = next.chinese === true ? null : true
      break
    case 'require_no_login':
      next.noLogin = next.noLogin === true ? null : true
      break
    case 'cn_direct':
      next.region = next.region === 'cn_direct' ? null : 'cn_direct'
      break
    case 'no_watermark':
      next.noWatermark = next.noWatermark === true ? null : true
      break
    case 'web_only':
      next.platform = next.platform.includes('web') ? next.platform.filter((p) => p !== 'web') : [...next.platform, 'web']
      break
    case 'reset_constraints':
      next.free = null
      next.chinese = null
      next.noLogin = null
      next.noWatermark = null
      next.region = null
      next.platform = []
      break
  }
  return { ...next, chips: buildSlotChips(next) }
}

/** 按当前槽位生成「傻瓜式」追问胶囊（含平替直达）。 */
export function buildTaskFollowUpChips(
  slots: TaskSlots,
  _resultCount: number,
  topHost?: string | null,
): TaskFollowUpChip[] {
  const hasConstraint =
    slots.free !== null ||
    slots.chinese !== null ||
    slots.noLogin !== null ||
    slots.noWatermark !== null ||
    slots.region !== null ||
    slots.platform.length > 0
  const chips: TaskFollowUpChip[] = [
    { id: 'only_free', label: '只要免费', active: slots.free === 'free', kind: 'refine' },
    { id: 'require_zh', label: '要中文', active: slots.chinese === true, kind: 'refine' },
    { id: 'require_no_login', label: '免注册', active: slots.noLogin === true, kind: 'refine' },
    { id: 'cn_direct', label: '国内直连', active: slots.region === 'cn_direct', kind: 'refine' },
  ]
  if (slots.taskDomain === 'cutout' || slots.taskDomain === 'video_edit' || slots.taskDomain === 'design') {
    chips.push({ id: 'no_watermark', label: '无水印', active: slots.noWatermark === true, kind: 'refine' })
  } else if (slots.taskDomain === 'code') {
    chips.push({ id: 'only_open_source', label: '只要开源', active: slots.free === 'open_source', kind: 'refine' })
  }
  chips.push({
    id: 'swap_alt',
    label: '换平替',
    kind: 'link',
    href: topHost ? `/similar/${encodeURIComponent(topHost)}` : '/similar',
  })
  if (hasConstraint) {
    chips.push({ id: 'reset_constraints', label: '重置条件', kind: 'refine' })
  }
  return chips
}
