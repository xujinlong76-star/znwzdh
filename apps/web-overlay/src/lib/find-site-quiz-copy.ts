/**
 * 找站问卷 v1（P20 PoC）：文案常量。
 *
 * 问卷弹窗与结果页横幅的全部固定文案集中于此，供测试逐词扫描措辞黑名单；
 * 引用方直接 import 这些常量，不另写文案。规则表里的 hiddenCosts 文案同样
 * 受黑名单扫描约束（见测试 T8），改文案时两处一起过扫描。
 */

/** 结果页横幅两句必标文案之其一：筛选性质（与 W6 横幅统一写法，无句号）。 */
export const QUIZ_BANNER_RULE_MATCH = '规则匹配，非 AI 生成'

/** 结果页横幅两句必标文案之其二：核实程度（与 W6 横幅统一写法，无句号）。 */
export const QUIZ_BANNER_ROUGH_SCREEN = '粗筛、未逐站核实'

/** 结果页横幅弱溯源注明：计费信息只取各站记录更新时间作代理。 */
export const QUIZ_PRICING_PROVENANCE = '计费方式来自站点分面记录，记录更新于各站更新时间，非逐项核实时间；点进站详情看最新情况。'

/** 结果页横幅弱溯源注明之二：计费方式未标注的站的显示口径（与 W6 横幅逐字一致）。 */
export const QUIZ_PRICING_UNKNOWN_NOTE = '计费方式未标注的站显示为「未标注（尚未核实，不代表免费）」。'

/** 隐藏成本单独成行的前缀（结果页每站描述下方一行）。 */
export const QUIZ_HIDDEN_COST_PREFIX = '可能产生的费用：'

/** 全表出口：横幅内「查看全部小说站」链接文案（清掉问卷 facets）。 */
export const QUIZ_VIEW_ALL_NOVELS = '查看全部小说站'

/** 全表出口：横幅内「清除问卷筛选」链接文案（回 /search 空态）。 */
export const QUIZ_CLEAR_QUIZ_FILTER = '清除问卷筛选'

/** 空态标题：某偏好在 Tier A 下无站时显示。 */
export const QUIZ_EMPTY_TITLE = '该偏好下暂无完全免费的小说站。'

/** 空态补充：言情偏好无站的原因。 */
export const QUIZ_EMPTY_YANQING_NOTE = '言情站目前均为免费章节加付费章节，未列入本次筛选结果。'

/** 空态补充：同人偏好无站的原因。 */
export const QUIZ_EMPTY_TONGREN_NOTE = '同人站目前均为免费章节加付费章节，未列入本次筛选结果。'

/** 公版书选项的限制说明：数字图书馆以外文公版经典为主。 */
export const QUIZ_EBOOK_NOTE = '以外文公版经典为主，基本无中文网文连载。'

/** Q1 题干。 */
export const QUIZ_Q1_TITLE = '你想找什么站？'

/** Q1 唯一选项文案。 */
export const QUIZ_Q1_OPTION_LABEL = '找免费小说站'

/** Q2 题干。 */
export const QUIZ_Q2_TITLE = '偏好哪一类内容？（可多选，也可跳过）'

/** Q3 题干。 */
export const QUIZ_Q3_TITLE = '你在意哪些方面？（最多选 3 个，也可跳过）'

/** Q3 超选提示。 */
export const QUIZ_Q3_MAX_HINT = '最多选 3 个'

/** 每题底部次要按钮文案：永远可见、永远可点。 */
export const QUIZ_SKIP = '跳过'

/** 每题底部主按钮文案（非末题）。 */
export const QUIZ_NEXT = '下一步'

/** 每题底部主按钮文案（末题）。 */
export const QUIZ_VIEW_RESULTS = '查看结果'

/** 全部文案汇总：测试逐值扫描措辞黑名单用。 */
export const QUIZ_COPY: Record<string, string> = {
  QUIZ_BANNER_RULE_MATCH,
  QUIZ_BANNER_ROUGH_SCREEN,
  QUIZ_PRICING_PROVENANCE,
  QUIZ_PRICING_UNKNOWN_NOTE,
  QUIZ_HIDDEN_COST_PREFIX,
  QUIZ_VIEW_ALL_NOVELS,
  QUIZ_CLEAR_QUIZ_FILTER,
  QUIZ_EMPTY_TITLE,
  QUIZ_EMPTY_YANQING_NOTE,
  QUIZ_EMPTY_TONGREN_NOTE,
  QUIZ_EBOOK_NOTE,
  QUIZ_Q1_TITLE,
  QUIZ_Q1_OPTION_LABEL,
  QUIZ_Q2_TITLE,
  QUIZ_Q3_TITLE,
  QUIZ_Q3_MAX_HINT,
  QUIZ_SKIP,
  QUIZ_NEXT,
  QUIZ_VIEW_RESULTS,
}
