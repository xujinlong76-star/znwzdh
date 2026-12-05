'use client'

/**
 * /search 主搜索的历史记录岛（DS1204-A6）。
 *
 * 此前只有页内筛选（目录/分类/热榜/标签/合集）经 useLocalSearchRecorder
 * 落历史，首页搜索面板与 /search 主搜索从不记录——真人点击扫描实测：
 * 首页搜「考研」进结果后，/me/history 查无此词。最近搜索 chips 与
 * /me/history 读的都是服务端历史，主搜索不落库等于这两个功能对
 * 最主要的一条搜索路径失效。
 *
 * 本岛只做记录、不渲染：身份就绪后停手 800ms 记一次（hook 语义与
 * 页内筛选一致），服务端 5 分钟去重折叠重复提交。enabled=false
 *（中枢取数失败）时不记——失败的搜索不是一次真实查询结果。
 */
import { useLocalSearchRecorder } from '@/lib/local-search-record'

export function SearchHistoryRecorder({
  q,
  resultCount,
  enabled,
}: {
  q: string
  resultCount: number
  enabled: boolean
}) {
  useLocalSearchRecorder(enabled ? q : '', resultCount)
  return null
}
