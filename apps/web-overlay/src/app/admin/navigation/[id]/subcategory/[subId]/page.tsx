'use client'

import * as React from "react"
import { useState, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useToast } from '@/components/ui/use-toast'
import { NavigationItem, NavigationCategory } from '@/types/navigation'

/**
 * 子分类子项目页（旧版残留页，W3-01 恢复进 overlay）。
 *
 * 恢复时只做 overlay 适配，不补功能：
 *   - 上游原版引用的 `@/components/ui/table` 在 overlay 不存在（overlay
 *     用 `@/registry/new-york/ui/table`），且原版根本没渲染表格，连同
 *     其余未用导入（Link/Button/Input/Icons/Table）一并去掉；
 *   - 子分类类型由错写的 NavigationSubItem 改为 NavigationCategory
 *    （`subCategories` 数组元素的真实类型；原版标注在 `find` 回调里
 *     与数组元素类型不符）。
 *   - 去掉从未读写的 `isLoading` / `editingId` 死状态。
 * 本页目前只有标题头（桩）：真正的子项目管理在
 * `/admin/navigation/[id]/categories/[categoryId]/items`。补表是
 * 后续工作，不在本轮恢复范围内。
 */
export default function SubCategoryItemsPage() {
  const params = useParams<{ id: string; subId: string }>()
  const router = useRouter()
  const { toast } = useToast()
  const [category, setCategory] = useState<NavigationItem | null>(null)
  const [subCategory, setSubCategory] = useState<NavigationCategory | null>(null)

  useEffect(() => {
    fetchData()
  }, [])

  const fetchData = async () => {
    try {
      if (!params?.id) {
        throw new Error('Navigation ID not found')
      }

      const navigationId = Array.isArray(params.id) ? params.id[0] : params.id
      const response = await fetch(`/api/navigation/${navigationId}`)
      if (!response.ok) throw new Error('Failed to fetch')
      const data = await response.json()
      setCategory(data)

      const sub = data.subCategories?.find((s: NavigationCategory) => String(s.id) === params.subId)
      if (sub) {
        setSubCategory(sub)
      } else {
        throw new Error('Subcategory not found')
      }
    } catch (error) {
      toast({
        title: '错误',
        description: '加载数据失败',
        variant: 'destructive'
      })
      router.back()
    }
  }

  // ... 添加其他必要的函数

  if (!category || !subCategory) return null

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-medium">
            {category.title} - {subCategory.title} - 子项目管理
          </h3>
          <p className="text-sm text-muted-foreground">
            管理子分类的子项目
          </p>
        </div>
        {/* ... 添加操作按钮 */}
      </div>

      {/* ... 添加表格和其他内容 */}
    </div>
  )
}
