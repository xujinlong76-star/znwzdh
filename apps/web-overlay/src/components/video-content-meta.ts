// 自 video-content.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
export const PLATFORM_FILTER_OPTIONS: Array<{ id: 'all' | 'bilibili' | 'youtube'; label: string; shortLabel: string }> = [
    { id: 'all', label: '全部平台', shortLabel: '全部' },
    { id: 'bilibili', label: '哔哩哔哩 (Bilibili)', shortLabel: 'B站' },
    { id: 'youtube', label: 'YouTube (海外精选)', shortLabel: 'YouTube' },
]

export const SORT_OPTIONS: Array<{ id: 'default' | 'views' | 'latest' | 'duration_desc' | 'duration_asc'; label: string }> = [
    { id: 'default', label: '综合推荐' },
    { id: 'views', label: '播放量最高' },
    { id: 'latest', label: '最新发布/收录' },
    { id: 'duration_desc', label: '长视频/系统课优先' },
    { id: 'duration_asc', label: '短平快/速查优先' },
]
