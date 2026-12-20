import { describe, expect, it } from 'vitest'
import {
  extractDisplayDomain,
  formatCardDescription,
  stripTemplateDescriptionTail,
} from '@/lib/site-card-text'

describe('site-card-text（去模板复读 + 域名提取）', () => {
  it('剥离高频重复分类模板尾缀，保留有效前句', () => {
    expect(
      stripTemplateDescriptionTail('开源跨平台编程配置管理，AI 智能体与自动化工具，任务执行与流程编排'),
    ).toBe('开源跨平台编程配置管理')
    expect(
      stripTemplateDescriptionTail('内容创作服务平台、腾讯，AI 写作与办公工具，文案生成与内容处理'),
    ).toBe('内容创作服务平台、腾讯')
  })

  it('无模板尾缀或前句过短时保持原文不清空', () => {
    const unique = 'Google 的 AI 研究笔记本（曾用名 NotebookLM），基于自有资料问答、摘要与生成音频概览'
    expect(stripTemplateDescriptionTail(unique)).toBe(unique)
    expect(stripTemplateDescriptionTail('，AI 智能体与自动化工具，任务执行与流程编排')).toBe(
      '，AI 智能体与自动化工具，任务执行与流程编排',
    )
  })

  it('extractDisplayDomain 安全去 www，非法 URL 返回空串', () => {
    expect(extractDisplayDomain('https://www.cursor.com/pricing')).toBe('cursor.com')
    expect(extractDisplayDomain('https://github.com/langchain-ai/langgraph')).toBe('github.com')
    expect(extractDisplayDomain('not-a-url')).toBe('')
  })

  it('formatCardDescription 空简介仅回退真实域名，不复读标签', () => {
    expect(formatCardDescription('', 'https://www.example.com/app')).toBe('example.com')
    expect(formatCardDescription('AI 助手', 'https://example.com')).toBe('AI 助手')
  })
})
