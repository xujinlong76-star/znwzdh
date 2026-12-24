/**
 * 站点卡片文案清洗纯函数（2026-12-20 Muse 终审小修）。
 *
 * - 只剥离已在数据集中高频复读（>=8 次）的分类模板尾缀，且仅当剥离后仍保留
 *   有效前句（>=4 字符）时才生效，绝不清空或篡改真实独有简介；
 * - extractDisplayDomain 安全解析官网主域名（去掉 www.），供卡片底部信息行统一补满。
 */

const REPEATED_TEMPLATE_TAILS: readonly string[] = [
  '，AI 智能体与自动化工具，任务执行与流程编排',
  '，AI 写作与办公工具，文案生成与内容处理',
  '，可把文字或图片变成动态视频内容',
  '，适合广告、短视频与动画创作',
  '，可生成插画、海报与创意图片',
  '，适合设计与内容创作',
  '，输入文字描述即可产出插画与图片作品',
  '，覆盖Logo、海报与社媒图片等场景',
  '，AI 对话助手，支持问答、写作与信息查询',
  '，可辅助完成海报、品牌或界面等视觉设计工作',
  '，文本生成图片与风格创作',
  '，适合视频配音、有声读物与客服场景',
  '，在线工具与服务入口',
  '，可把文字转成自然的人声',
  '，支持多音色朗读与声音克隆等能力',
  '，用AI生成和美化商品展示图，省去棚拍成本',
  '，任务执行与流程编排',
  '，文案生成与内容处理',
  '，支持问答、写作与信息查询',
  '，省去棚拍成本',
]

/** 安全提取用于卡片展示的主域名（去 www.），非法 URL 返回空串 */
export function extractDisplayDomain(href?: string | null): string {
  const raw = (href || '').trim()
  if (!raw) return ''
  try {
    return new URL(raw).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

/** 去除高频复读的分类模板尾缀，保留真实核心简介 */
export function stripTemplateDescriptionTail(raw?: string | null): string {
  let text = (raw || '').trim()
  if (!text) return ''
  for (const tail of REPEATED_TEMPLATE_TAILS) {
    if (text.endsWith(tail)) {
      const head = text.slice(0, -tail.length).replace(/[，,、；;。\s]+$/, '').trim()
      if (head.length >= 4) {
        text = head
      }
      // 命中一次最长尾缀即停止，避免整句均为模板时被更短尾缀二次剥成残句。
      break
    }
  }
  return text.replace(/^是(?=\s*AI)/i, '').replace(/[，,、；;\s]+$/, '').trim()
}

/** 卡片简介统一入口：优先去模板后的真实简介；空简介诚实退回域名（不再重复标签） */
export function formatCardDescription(description?: string | null, href?: string | null): string {
  const cleaned = stripTemplateDescriptionTail(description)
  if (cleaned) return cleaned
  const domain = extractDisplayDomain(href)
  return domain || '\u00A0'
}
