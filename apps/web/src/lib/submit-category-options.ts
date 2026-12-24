import type { NavigationCategory, NavigationData, NavigationItem } from '@/types/navigation'

/**
 * 投稿表单只需要分类骨架：主分类 id/title/description/enabled + 子分类同字段。
 * 站点条目（items）、图标、采集策略、替换历史等一次都不用。
 * 在 Server Component 侧投影后再传给客户端组件，避免整份导航树被 RSC flight
 * 序列化进 /submit 的 HTML（基线 572KB wire 的主要来源）。
 */
export type SubmitSubCategoryOption = Pick<NavigationCategory, 'id' | 'title' | 'description' | 'enabled'>
export type SubmitCategoryOption = Pick<NavigationItem, 'id' | 'title' | 'description' | 'enabled'> & {
    subCategories: SubmitSubCategoryOption[]
}
export type SubmitCategoryOptions = { navigationItems: SubmitCategoryOption[] }

/**
 * 把导航数据投影为投稿分类选项：只保留 id、标题、描述与启用态（含子分类）。
 * @param data 导航数据
 * @returns 投稿用的分类选项
 */
export function projectSubmitCategories(data: NavigationData): SubmitCategoryOptions {
    return {
        navigationItems: (data.navigationItems ?? []).map((item) => ({
            id: item.id,
            title: item.title,
            description: item.description,
            enabled: item.enabled,
            subCategories: (item.subCategories ?? []).map((sub) => ({
                id: sub.id,
                title: sub.title,
                description: sub.description,
                enabled: sub.enabled,
            })),
        })),
    }
}
