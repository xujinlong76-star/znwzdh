'use client'

/**
 * 简报页的关注词岛（同屏唯一入口）：添加/删除关注词（只存本机
 * localStorage、免登录、不上传不推送），命中的热榜标题在本区置顶
 * 成组并高亮命中词；未命中条目仍在下方原榜可见，本岛不隐藏、
 * 不重排原榜。无关注词时只剩一行紧凑入口，榜单与现状一致。
 *
 * 条目由服务端页以 props 传入（今日精选 + 全网热榜的标题/链接/来源），
 * 本岛不发请求；关注词只在挂载后从本机读，SSR 壳不带用户数据。
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BellPlus, X } from 'lucide-react'
import { safeHref } from '@/lib/safe-url'
import {
  BRIEF_FOLLOW_MAX_KEYWORDS,
  BRIEF_FOLLOW_MAX_LENGTH,
  addFollowKeyword,
  clearFollowKeywords,
  readFollowKeywords,
  removeFollowKeyword,
  selectFollowMatches,
  writeFollowKeywords,
  type BriefFollowItem,
} from '@/lib/brief-follow-keywords'

/** 标题里高亮第一个命中的关注词（大小写不敏感，只标一处不刷屏）。 */
function highlightTitle(title: string, matchedKeywords: string[]): ReactNode {
  const keyword = matchedKeywords[0]
  if (!keyword) return title
  const index = title.toLowerCase().indexOf(keyword.toLowerCase())
  if (index < 0) return title
  return (
    <>
      {title.slice(0, index)}
      <mark className="rounded-sm bg-primary/15 px-0.5 text-foreground">
        {title.slice(index, index + keyword.length)}
      </mark>
      {title.slice(index + keyword.length)}
    </>
  )
}

export default function BriefFollowKeywords({ items }: { items: BriefFollowItem[] }) {
  const [keywords, setKeywords] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    setKeywords(readFollowKeywords())
    setLoaded(true)
  }, [])

  const matches = useMemo(() => selectFollowMatches(items, keywords), [items, keywords])

  function persist(next: string[]): boolean {
    if (next.length === 0) return clearFollowKeywords()
    return writeFollowKeywords(next)
  }

  function apply(next: string[], successNotice: string | null) {
    if (!persist(next)) {
      setNotice('关注词没能存到本机（浏览器存储不可用），这次修改没有生效。')
      return
    }
    setKeywords(next)
    setNotice(successNotice)
  }

  function onAdd() {
    const result = addFollowKeyword(keywords, draft)
    if (!result.ok) {
      setNotice(
        result.reason === 'empty'
          ? '先输入一个关注词再添加。'
          : result.reason === 'duplicate'
            ? '这个词已经在关注了。'
            : `最多关注 ${BRIEF_FOLLOW_MAX_KEYWORDS} 个词，先删掉不看的再加。`,
      )
      return
    }
    apply(result.keywords, null)
    setDraft('')
  }

  if (!loaded) return null

  return (
    <section aria-label="我的关注" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <BellPlus className="h-4 w-4 text-primary" aria-hidden /> 我的关注
        </h2>
        <span className="text-xs text-muted-foreground">
          关注词只存在这台设备的浏览器里，命中的热榜标题会置顶到这里；没命中的照常在下方榜单里。
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor="brief-follow-keyword-input">
          添加关注词
        </label>
        <input
          id="brief-follow-keyword-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onAdd()
            }
          }}
          maxLength={BRIEF_FOLLOW_MAX_LENGTH}
          placeholder="输入关注词，如：人工智能"
          className="min-h-11 min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm sm:max-w-xs"
        />
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex min-h-11 items-center rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          添加关注
        </button>
        {keywords.length > 0 ? (
          <button
            type="button"
            onClick={() => apply([], '关注词已清空，榜单恢复原样。')}
            className="inline-flex min-h-11 items-center rounded-md border px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            清空全部
          </button>
        ) : null}
      </div>

      {notice ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {keywords.length > 0 ? (
        <ul aria-label="已关注的词" className="mt-3 flex flex-wrap gap-1.5">
          {keywords.map((keyword) => (
            <li
              key={keyword}
              className="inline-flex items-center gap-1 rounded-full border bg-accent/60 py-0.5 pl-2.5 pr-1 text-xs"
            >
              {keyword}
              <button
                type="button"
                aria-label={`删除关注词「${keyword}」`}
                onClick={() => apply(removeFollowKeyword(keywords, keyword), null)}
                className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {keywords.length > 0 ? (
        matches.length > 0 ? (
          <div className="mt-3 border-t pt-3">
            <p className="mb-2 text-xs font-medium text-foreground">
              今日命中 {matches.length} 条（已置顶，未命中的仍在下方榜单）
            </p>
            <ol className="space-y-0.5">
              {matches.map(({ item, matchedKeywords }) => (
                <li key={`${item.sourceName}-${item.url}-${item.title}`} className="flex items-center gap-1">
                  <a
                    href={safeHref(item.url)}
                    target="_blank"
                    rel="nofollow noopener noreferrer"
                    className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1 py-1 transition-colors hover:bg-accent"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm">
                      {highlightTitle(item.title, matchedKeywords)}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{item.sourceName}</span>
                  </a>
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
            今天的热榜里暂时没有命中这些关注词的标题，下方榜单照常可看。
          </p>
        )
      ) : null}
    </section>
  )
}
