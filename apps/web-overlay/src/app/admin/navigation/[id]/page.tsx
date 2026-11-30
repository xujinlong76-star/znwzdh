'use client'

import { useState, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { Button } from "@/registry/new-york/ui/button"
import { useToast } from "@/registry/new-york/hooks/use-toast"
import { NavigationItem, NavigationCategory } from '@/types/navigation'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/registry/new-york/ui/table"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/registry/new-york/ui/dropdown-menu"
import { Skeleton } from "@/registry/new-york/ui/skeleton"
import { Input } from "@/registry/new-york/ui/input"
import {
  MoreHorizontal,
  Search,
  Inbox,
  FolderTree,
  List,
  Trash2,
  ArrowLeft
} from "lucide-react"

/**
 * 一级导航详情：子分类总览。
 *
 * 来源：上游旧版 `apps/web` 镜像残留页（W3-01 恢复进 overlay）。
 * 恢复时按 overlay 现状改写，原版以下三处不能原样采用：
 *   1. 原版 GET `/api/navigation/${id}/items`（返回扁平站点数组）却按
 *      NavigationItem[] 渲染 `subCategories`（恒为 0），且删除按钮调
 *      DELETE `/api/navigation/${id}`（忽略 body，按 params.id 删整条
 *      一级导航）——点一行即删整站。现改为 GET `/api/navigation/${id}`
 *      列子分类，删除走 DELETE `/api/navigation/${id}/categories`
 *     （按 categoryId 只删该分类）。
 *   2. 原版下拉菜单跳 `/items/${itemId}` 与 `/categories/${itemId}`，
 *      两条路由都不存在。现指到已存在的分类子项目页与分类管理页。
 *   3. 原版 searchQuery 状态无输入框（死状态）。现补搜索框。
 * 其余行为（分类管理、子项目管理入口）与 NavigationCard 的跳转一致。
 */
export default function NavigationPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const { toast } = useToast()
  const [navigation, setNavigation] = useState<NavigationItem | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState("")

  useEffect(() => {
    if (!params?.id) {
      router.push('/admin/navigation')
      return
    }
    fetchNavigation()
  }, [params?.id, router])

  const fetchNavigation = async () => {
    try {
      setIsLoading(true)
      const response = await fetch(`/api/navigation/${params!.id}`)
      if (!response.ok) throw new Error('Failed to fetch')
      const data = await response.json()
      setNavigation(data)
    } catch (error) {
      toast({
        title: "错误",
        description: "加载数据失败",
        variant: "destructive"
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleDeleteCategory = async (category: NavigationCategory) => {
    if (!confirm(`确定要删除分类“${category.title}”吗？分类下的所有项目也将被删除。`)) return

    try {
      const response = await fetch(`/api/navigation/${params!.id}/categories`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryId: category.id })
      })

      if (!response.ok) throw new Error('Failed to delete')

      await fetchNavigation()
      toast({
        title: "成功",
        description: "删除成功"
      })
    } catch (error) {
      toast({
        title: "错误",
        description: "删除失败",
        variant: "destructive"
      })
    }
  }

  const filteredCategories = (navigation?.subCategories || []).filter(category =>
    category.title.toLowerCase().includes(searchQuery.toLowerCase())
  )

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => router.back()}
          className="h-8 w-8"
          title="返回"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        {isLoading ? (
          <Skeleton className="h-7 w-32" />
        ) : (
          <h2 className="text-lg font-semibold">{navigation?.title || '未命名导航'}</h2>
        )}
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="搜索子分类..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-8"
            disabled={isLoading}
          />
        </div>
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>序号</TableHead>
              <TableHead>标题</TableHead>
              <TableHead>项目数</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              [1, 2, 3].map((i) => (
                <TableRow key={i}>
                  <TableCell><Skeleton className="h-4 w-6" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-8" /></TableCell>
                  <TableCell className="text-right"><Skeleton className="ml-auto h-8 w-8" /></TableCell>
                </TableRow>
              ))
            ) : filteredCategories.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-center py-8">
                  {searchQuery ? (
                    <div className="text-muted-foreground">
                      <Search className="mx-auto h-12 w-12 opacity-50" />
                      <p className="mt-2">没有找到匹配的子分类</p>
                    </div>
                  ) : (
                    <div className="text-muted-foreground">
                      <Inbox className="mx-auto h-12 w-12 opacity-50" />
                      <p className="mt-2">暂无子分类</p>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              filteredCategories.map((category, index) => (
                <TableRow key={category.id}>
                  <TableCell>{index + 1}</TableCell>
                  <TableCell>{category.title}</TableCell>
                  <TableCell>{category.items?.length || 0}</TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 hover:bg-muted"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                          <span className="sr-only">打开菜单</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-[160px]">
                        <DropdownMenuItem
                          onClick={() => router.push(`/admin/navigation/${params!.id}/categories/${category.id}/items`)}
                        >
                          <List className="mr-2 h-4 w-4" />
                          子项目管理
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => router.push(`/admin/navigation/${params!.id}/categories`)}
                        >
                          <FolderTree className="mr-2 h-4 w-4" />
                          分类管理
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => handleDeleteCategory(category)}
                          className="text-destructive focus:text-destructive"
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          删除分类
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
