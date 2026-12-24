'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import { loadNavigationTree, saveNavigationTree } from '@/lib/navigation-client'
import { safeHref } from '@/lib/safe-url'
import {
  buildSiteCategoryIndex, buildSiteHaystacks, filterSitesByIndex, siteCategoryInfo, type SiteCategoryLike
} from '@/lib/admin/sitelist-index'
import { Button } from "@/registry/new-york/ui/button"
import { useToast } from "@/registry/new-york/hooks/use-toast"
import { Icons } from "@/components/icons"
import { EmptyState } from '@/components/ui/empty-state'
import {
  Input } from "@/registry/new-york/ui/input"

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/registry/new-york/ui/table"
import { Checkbox } from "@/registry/new-york/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/registry/new-york/ui/select"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/registry/new-york/ui/tooltip"

import { NavigationSubItem,
  NavigationItem
} from '@/types/navigation'
import { moveItem } from '@/lib/navigation-tree'
import { describeDegrade } from '@/lib/degrade'
import { SitelistDialogs } from './sitelist-dialogs'
import type { Category, Site, SubCategory } from './types'
import { Package } from 'lucide-react'

// 共享类型已抽到 ./types（SubCategory / Category / Site）

export default function SiteListPage() {
  const { toast } = useToast()
  const [sites, setSites] = useState<Site[]>([])
  const [searchQuery, setSearchQuery] = useState("")
  const [isLoading, setIsLoading] = useState(true)
  // 拉取失败必须能持续显示：不能只靠一个 5 秒后就消失的 toast
  const [loadError, setLoadError] = useState<unknown>(null)
  const [selectedSites, setSelectedSites] = useState<string[]>([])
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [isInitialLoading, setIsInitialLoading] = useState(true)
  const [showAddDialog, setShowAddDialog] = useState(false)
  const [showEditDialog, setShowEditDialog] = useState(false)
  const [editingSite, setEditingSite] = useState<Site | null>(null)
  const [navigationData, setNavigationData] = useState<Category[]>([])
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [subCategoryFilter, setSubCategoryFilter] = useState<string>('all')
  const [isAddingSubmitting, setIsAddingSubmitting] = useState(false)
  const [isEditingSubmitting, setIsEditingSubmitting] = useState(false)
  const [showDeleteSiteDialog, setShowDeleteSiteDialog] = useState(false)
  const [deletingSite, setDeletingSite] = useState<Site | null>(null)
  const [isUploadingAddIcon, setIsUploadingAddIcon] = useState(false)
  const [isUploadingEditIcon, setIsUploadingEditIcon] = useState(false)
  const [isBatchDeleting, setIsBatchDeleting] = useState(false)
  const [isBatchMoving, setIsBatchMoving] = useState(false)
  const [showMoveDialog, setShowMoveDialog] = useState(false)
  const [moveTargetCategoryId, setMoveTargetCategoryId] = useState<string>('')
  const [moveTargetSubCategoryId, setMoveTargetSubCategoryId] = useState<string>('')
  const [isFetchingAddMetadata, setIsFetchingAddMetadata] = useState(false)
  const [isFetchingEditMetadata, setIsFetchingEditMetadata] = useState(false)
  const lastFetchedAddUrl = useRef<string>('')
  const lastFetchedEditUrl = useRef<string>('')
  // 整包写乐观并发版本：load 时捕获，save 时回传（D-02）
  const navVersionRef = useRef<number | null>(null)
  const [newSite, setNewSite] = useState({
    name: '',
    url: '',
    description: '',
    icon: '',
    useDefaultIcon: false,
    categoryId: '',
    subCategoryId: ''
  })
  const [editSite, setEditSite] = useState({
    name: '',
    url: '',
    description: '',
    icon: '',
    useDefaultIcon: false,
    categoryId: '',
    subCategoryId: ''
  })





  const extractSites = (navigationItems: Category[]): Site[] => {
    let allSites: Site[] = [];

    navigationItems.forEach((category: Category) => {
      // Add sites from main category items
      if (category.items && Array.isArray(category.items)) {
        const sites: Site[] = category.items.map((item: NavigationSubItem): Site => ({
          id: item.id,
          name: item.title,
          url: item.href,
          description: item.description,
          createdAt: '',
          updatedAt: '',
        }));
        allSites = [...allSites, ...sites];
      }

      // Add sites from subcategories
      if (category.subCategories && Array.isArray(category.subCategories)) {
        category.subCategories.forEach((subCategory: SubCategory) => {
          if (subCategory.items && Array.isArray(subCategory.items)) {
            const subSites: Site[] = subCategory.items.map((item: NavigationSubItem): Site => ({
              id: item.id,
              name: item.title,
              url: item.href,
              description: item.description,
              createdAt: '',
              updatedAt: '',
            }));
            allSites = [...allSites, ...subSites];
          }
        });
      }
    });

    return allSites;
  };

  // 拉取导航并从中抽出全量站点；失败时保留旧列表并持续显示错误
  const fetchSites = async () => {
    if (!isInitialLoading) setIsLoading(true);
    try {
      const loaded = await loadNavigationTree();
      navVersionRef.current = loaded.version;
      // 本页 Category 是导航项的本地投影类型，与 NavigationData 同构
      const data = loaded.data as unknown as { navigationItems: Category[] };

      // Store navigation data for category selection
      setNavigationData(data.navigationItems);

      // Extract all sites from the navigation structure
      const allSites = extractSites(data.navigationItems);
      setSites(allSites);
      setLoadError(null);
    } catch (error) {
      console.error('Fetch error:', error);
      // 以前这里会 setSites([]) 并只弹一个 5 秒的 toast：toast 一过，页面就停在
      // 「暂无站点 · 开始添加您的第一个站点吧」—— 拉取失败被渲染成「一个站点都没有」，
      // 管理员甚至会以为数据被清空了。现在：保留上一次拿到的列表（刷新失败不该
      // 清空已有数据），并把失败原因交给界面**持续**显示。
      const notice = describeDegrade(error);
      toast({
        title: "错误",
        description: notice.message,
        variant: "destructive"
      });
      setLoadError(error);
    } finally {
      setIsLoading(false);
      setIsInitialLoading(false);
    }
  };

  // 一键将当前系统站点打包导出为标准 site-pack 插件清单
  const handleExportAsPlugin = () => {
    if (sites.length === 0) return
    const categories: Array<{ title: string; description?: string }> = []
    const packedSites: Array<{ url: string; title: string; description?: string; category?: string; subCategory?: string }> = []

    for (const cat of navigationData) {
      categories.push({ title: cat.title, description: cat.title })
      for (const item of cat.items || []) {
        packedSites.push({
          url: item.href,
          title: item.title,
          description: item.description,
          category: cat.title,
        })
      }
      for (const sub of cat.subCategories || []) {
        categories.push({ title: sub.title, description: `${cat.title} / ${sub.title}` })
        for (const item of sub.items || []) {
          packedSites.push({
            url: item.href,
            title: item.title,
            description: item.description,
            category: cat.title,
            subCategory: sub.title,
          })
        }
      }
    }

    const manifest = {
      manifestVersion: 1,
      kind: 'site-pack',
      name: '系统站点全量包',
      description: `包含 ${packedSites.length} 个站点的完整导航包，由58q8管理后台一键导出。`,
      icon: '🌐',
      author: '系统管理员',
      license: 'MIT',
      version: '1.0.0',
      tags: ['站点库', '导航包', '官方备份'],
      payload: {
        categories,
        sites: packedSites,
      },
    }

    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `navhub-plugin-sites-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast({
      title: '导出成功',
      description: `已将 ${packedSites.length} 个站点打包为标准插件清单（.json）`,
    })
  };

  /**
   * 站点归属索引：一次遍历分类树，之后所有查询都是 O(1)。
   *
   * 原先三个 `getSite*` 函数各自遍历「分类 × 子分类 × items」，而它们在每一行
   * 渲染里被调用 4 次（筛选 2 次 + 两个单元格各一次），500 站点规模下每次渲染
   * 是百万级比较，搜索输入明显掉帧。索引只随分类树变化重建，与站点数量无关。
   */
  const categoryIndex = useMemo(
    () => buildSiteCategoryIndex(navigationData as unknown as SiteCategoryLike[]),
    [navigationData]
  )

  // 获取站点的分类信息（用于显示）
  const getSiteCategoryInfo = (siteId: string) => siteCategoryInfo(categoryIndex, siteId)

  /**
   * 筛选结果按依赖缓存：页面里还有对话框开关、上传进度、表单草稿等十多个状态，
   * 原实现每次渲染都重算一遍筛选（6400 站点约 5ms），打开一个弹窗也要付这个成本。
   * 依赖只留「会改变筛选结果」的五项，其余状态变化不再触发。
   */
  // 小写化预计算：站点集合只在拉取/保存后变化，搜索按键不再对全站点重复 toLowerCase
  const siteHaystacks = useMemo(() => buildSiteHaystacks(sites), [sites])

  const filteredSites = useMemo(
    () => filterSitesByIndex(sites, { query: searchQuery, categoryFilter, subCategoryFilter }, categoryIndex, siteHaystacks),
    [sites, searchQuery, categoryFilter, subCategoryFilter, categoryIndex, siteHaystacks]
  )

  // A5：全量渲染数千行会把页面卡死（实测 60s+ 转圈）。渲染只挂当前页，
  // 筛选/全选语义仍按 filteredSites 全集，分页只影响 DOM 行数。
  const SITELIST_PAGE_SIZE = 100
  const [sitelistPage, setSitelistPage] = useState(1)
  const sitelistPageCount = Math.max(1, Math.ceil(filteredSites.length / SITELIST_PAGE_SIZE))
  const sitelistPageClamped = Math.min(sitelistPage, sitelistPageCount)
  const pagedSites = useMemo(
    () => filteredSites.slice((sitelistPageClamped - 1) * SITELIST_PAGE_SIZE, sitelistPageClamped * SITELIST_PAGE_SIZE),
    [filteredSites, sitelistPageClamped],
  )
  useEffect(() => {
    setSitelistPage(1)
  }, [searchQuery, categoryFilter, subCategoryFilter])

  // 键盘快捷键支持
  useEffect(() => {
    // 列表键盘操作：Delete 打开删除确认、Esc 取消选择、Ctrl+A 全选
    const handleKeyDown = (event: KeyboardEvent) => {
      // Delete 键删除选中的站点
      if (event.key === 'Delete' && selectedSites.length > 0 && !showDeleteDialog) {
        event.preventDefault()
        setShowDeleteDialog(true)
      }
      // Escape 键取消选择
      if (event.key === 'Escape' && selectedSites.length > 0) {
        event.preventDefault()
        setSelectedSites([])
      }
      // Ctrl+A 处理
      if (event.ctrlKey && event.key === 'a') {
        const activeElement = document.activeElement
        const isInputFocused = activeElement && (
          activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          activeElement.hasAttribute('contenteditable')
        )

        // 如果有弹窗打开或者输入框有焦点，让浏览器处理默认行为（选中输入框内容）
        if (showAddDialog || showEditDialog || isInputFocused) {
          return // 不阻止默认行为，让输入框正常选中内容
        }

        // 只有在主列表区域且有站点时才全选站点
        if (filteredSites.length > 0) {
          event.preventDefault()
          setSelectedSites(filteredSites.map(site => site.id))
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [selectedSites, showDeleteDialog, filteredSites, showAddDialog, showEditDialog])

  // 全选/清空当前筛选站点的勾选
  const handleSelectAll = (checked: boolean | string) => {
    if (checked === true) {
      setSelectedSites(filteredSites.map(site => site.id))
    } else {
      setSelectedSites([])
    }
  }

  // 勾选/取消勾选单个站点
  const handleSelectOne = (checked: boolean | string, siteId: string) => {
    if (checked === true) {
      setSelectedSites([...selectedSites, siteId])
    } else {
      setSelectedSites(selectedSites.filter(id => id !== siteId))
    }
  }

  // 批量删除勾选站点：从导航结构里移除后整体保存
  const handleBatchDelete = async () => {
    if (isBatchDeleting) return

    setIsBatchDeleting(true)
    try {
      // Create a copy of navigation data
      const updatedNavigationData = [...navigationData]

      // Remove all selected sites from the navigation structure
      for (const siteId of selectedSites) {
        let found = false

        for (let categoryIndex = 0; categoryIndex < updatedNavigationData.length; categoryIndex++) {
          const category = updatedNavigationData[categoryIndex]

          // Check main category items
          if (category.items) {
            const itemIndex = category.items.findIndex(item => item.id === siteId)
            if (itemIndex !== -1) {
              updatedNavigationData[categoryIndex].items!.splice(itemIndex, 1)
              found = true
              break
            }
          }

          // Check subcategory items
          if (category.subCategories && !found) {
            for (let subIndex = 0; subIndex < category.subCategories.length; subIndex++) {
              const subCategory = category.subCategories[subIndex]
              if (subCategory.items) {
                const itemIndex = subCategory.items.findIndex(item => item.id === siteId)
                if (itemIndex !== -1) {
                  updatedNavigationData[categoryIndex].subCategories![subIndex].items.splice(itemIndex, 1)
                  found = true
                  break
                }
              }
            }
          }

          if (found) break
        }
      }

      // Save to API
      await saveNavigationTree({ navigationItems: updatedNavigationData }, navVersionRef.current)

      toast({
        title: "成功",
        description: `已移入回收站 ${selectedSites.length} 个站点（可在「回收站」恢复）`,
      })

      // Refresh the sites list
      fetchSites()
      setSelectedSites([])
    } catch (error) {
      console.error('Batch delete error:', error)
      toast({
        title: "错误",
        description: "批量删除失败",
        variant: "destructive"
      })
    } finally {
      setIsBatchDeleting(false)
      setShowDeleteDialog(false)
    }
  }

  // 批量把勾选站点移到目标分类，成功后清空勾选
  const handleBatchMove = async () => {
    if (isBatchMoving) return

    if (!moveTargetCategoryId) {
      toast({
        title: "错误",
        description: "请选择目标分类",
        variant: "destructive"
      })
      return
    }

    setIsBatchMoving(true)
    try {
      // navigationData(本地 Category[])结构上可赋给规范 NavigationItem[]
      let updated: NavigationItem[] = navigationData
      for (const siteId of selectedSites) {
        updated = moveItem(updated, siteId, {
          categoryId: moveTargetCategoryId,
          subCategoryId: moveTargetSubCategoryId || undefined,
        })
      }

      await saveNavigationTree({ navigationItems: updated }, navVersionRef.current)

      toast({
        title: "成功",
        description: `已移动 ${selectedSites.length} 个站点`,
      })

      setShowMoveDialog(false)
      setMoveTargetCategoryId('')
      setMoveTargetSubCategoryId('')
      setSelectedSites([])
      fetchSites()
    } catch (error) {
      console.error('Batch move error:', error)
      toast({
        title: "错误",
        description: "批量移动失败",
        variant: "destructive"
      })
    } finally {
      setIsBatchMoving(false)
    }
  }

  // 新增站点：必填校验后插进目标分类并保存
  const handleAddSite = async () => {
    // 防止重复提交
    if (isAddingSubmitting) {
      return
    }

    if (!newSite.name || !newSite.url || !newSite.categoryId) {
      toast({
        title: "错误",
        description: "请填写必填字段",
        variant: "destructive"
      })
      return
    }

    setIsAddingSubmitting(true)
    try {
      // Create a copy of navigation data
      const updatedNavigationData = [...navigationData]

      // Find the target category
      const categoryIndex = updatedNavigationData.findIndex(cat => cat.id === newSite.categoryId)
      if (categoryIndex === -1) {
        throw new Error('Category not found')
      }

      const newItem: NavigationSubItem = {
        id: `site_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        title: newSite.name,
        href: newSite.url,
        description: newSite.description.trim().slice(0, 160),
        icon: newSite.icon,
        useDefaultIcon: newSite.useDefaultIcon,
        enabled: true
      }

      // Add to subcategory if specified, otherwise add to main category
      if (newSite.subCategoryId) {
        const subCategoryIndex = updatedNavigationData[categoryIndex].subCategories?.findIndex(
          sub => sub.id === newSite.subCategoryId
        )
        if (subCategoryIndex !== undefined && subCategoryIndex !== -1) {
          if (!updatedNavigationData[categoryIndex].subCategories![subCategoryIndex].items) {
            updatedNavigationData[categoryIndex].subCategories![subCategoryIndex].items = []
          }
          updatedNavigationData[categoryIndex].subCategories![subCategoryIndex].items.push(newItem)
        }
      } else {
        if (!updatedNavigationData[categoryIndex].items) {
          updatedNavigationData[categoryIndex].items = []
        }
        updatedNavigationData[categoryIndex].items.push(newItem)
      }

      // Save to API
      await saveNavigationTree({ navigationItems: updatedNavigationData }, navVersionRef.current)

      toast({
        title: "成功",
        description: "站点添加成功",
      })

      // Reset form and close dialog
      setNewSite({
        name: '',
        url: '',
        description: '',
        icon: '',
        useDefaultIcon: false,
        categoryId: '',
        subCategoryId: ''
      })
      setShowAddDialog(false)

      // Refresh the sites list
      fetchSites()
    } catch (error) {
      console.error('Add site error:', error)
      toast({
        title: "错误",
        description: "添加站点失败",
        variant: "destructive"
      })
    } finally {
      setIsAddingSubmitting(false)
    }
  }

  // 保存编辑后的站点：按新分类/子分类搬移后整体保存
  const handleEditSite = async () => {
    // 防止重复提交
    if (isEditingSubmitting) {
      return
    }

    if (!editSite.name || !editSite.url || !editSite.categoryId || !editingSite) {
      toast({
        title: "错误",
        description: "请填写必填字段",
        variant: "destructive"
      })
      return
    }

    setIsEditingSubmitting(true)
    try {
      // Create a copy of navigation data
      const updatedNavigationData = [...navigationData]

      // Create updated item
      const updatedItem: NavigationSubItem = {
        id: editingSite.id,
        title: editSite.name,
        href: editSite.url,
        description: editSite.description.trim().slice(0, 160),
        icon: editSite.icon,
        useDefaultIcon: editSite.useDefaultIcon,
        enabled: true
      }

      // Find current location and target location
      let currentLocation: { categoryIndex: number; subCategoryIndex?: number; itemIndex: number } | null = null
      let targetLocation: { categoryIndex: number; subCategoryIndex?: number } | null = null

      // Find current location
      for (let categoryIndex = 0; categoryIndex < updatedNavigationData.length; categoryIndex++) {
        const category = updatedNavigationData[categoryIndex]

        // Check main category items
        if (category.items) {
          const itemIndex = category.items.findIndex(item => item.id === editingSite.id)
          if (itemIndex !== -1) {
            currentLocation = { categoryIndex, itemIndex }
            break
          }
        }

        // Check subcategory items
        if (category.subCategories) {
          for (let subIndex = 0; subIndex < category.subCategories.length; subIndex++) {
            const subCategory = category.subCategories[subIndex]
            if (subCategory.items) {
              const itemIndex = subCategory.items.findIndex(item => item.id === editingSite.id)
              if (itemIndex !== -1) {
                currentLocation = { categoryIndex, subCategoryIndex: subIndex, itemIndex }
                break
              }
            }
          }
          if (currentLocation) break
        }
      }

      // Find target location
      const targetCategoryIndex = updatedNavigationData.findIndex(cat => cat.id === editSite.categoryId)
      if (targetCategoryIndex === -1) {
        throw new Error('Target category not found')
      }

      if (editSite.subCategoryId && editSite.subCategoryId !== "none") {
        const targetSubCategoryIndex = updatedNavigationData[targetCategoryIndex].subCategories?.findIndex(
          sub => sub.id === editSite.subCategoryId
        )
        if (targetSubCategoryIndex !== undefined && targetSubCategoryIndex !== -1) {
          targetLocation = { categoryIndex: targetCategoryIndex, subCategoryIndex: targetSubCategoryIndex }
        }
      } else {
        targetLocation = { categoryIndex: targetCategoryIndex }
      }

      if (!currentLocation || !targetLocation) {
        throw new Error('Could not find current or target location')
      }

      // Check if location changed
      const locationChanged =
        currentLocation.categoryIndex !== targetLocation.categoryIndex ||
        currentLocation.subCategoryIndex !== targetLocation.subCategoryIndex

      if (locationChanged) {
        // Remove from current location
        if (currentLocation.subCategoryIndex !== undefined) {
          updatedNavigationData[currentLocation.categoryIndex].subCategories![currentLocation.subCategoryIndex].items.splice(currentLocation.itemIndex, 1)
        } else {
          updatedNavigationData[currentLocation.categoryIndex].items!.splice(currentLocation.itemIndex, 1)
        }

        // Add to target location
        if (targetLocation.subCategoryIndex !== undefined) {
          if (!updatedNavigationData[targetLocation.categoryIndex].subCategories![targetLocation.subCategoryIndex].items) {
            updatedNavigationData[targetLocation.categoryIndex].subCategories![targetLocation.subCategoryIndex].items = []
          }
          updatedNavigationData[targetLocation.categoryIndex].subCategories![targetLocation.subCategoryIndex].items.push(updatedItem)
        } else {
          if (!updatedNavigationData[targetLocation.categoryIndex].items) {
            updatedNavigationData[targetLocation.categoryIndex].items = []
          }
          updatedNavigationData[targetLocation.categoryIndex].items.push(updatedItem)
        }
      } else {
        // Update in place (same location)：splice 替换并显式验界，
        // 下标来自 findIndex，越界时如实报错而不是写出稀疏数组
        const itemsRef = currentLocation.subCategoryIndex !== undefined
          ? updatedNavigationData[currentLocation.categoryIndex].subCategories![currentLocation.subCategoryIndex].items
          : updatedNavigationData[currentLocation.categoryIndex].items!
        if (currentLocation.itemIndex < 0 || currentLocation.itemIndex >= itemsRef.length) {
          throw new Error('Could not find current or target location')
        }
        itemsRef.splice(currentLocation.itemIndex, 1, updatedItem)
      }

      // Save to API
      await saveNavigationTree({ navigationItems: updatedNavigationData }, navVersionRef.current)

      toast({
        title: "成功",
        description: "站点更新成功",
      })

      // Reset form and close dialog
      setEditSite({
        name: '',
        url: '',
        description: '',
        icon: '',
        useDefaultIcon: false,
        categoryId: '',
        subCategoryId: ''
      })
      setEditingSite(null)
      setShowEditDialog(false)

      // Refresh the sites list
      fetchSites()
    } catch (error) {
      console.error('Edit site error:', error)
      toast({
        title: "错误",
        description: "更新站点失败",
        variant: "destructive"
      })
    } finally {
      setIsEditingSubmitting(false)
    }
  }

  // 打开编辑弹窗：先定位站点所在分类，预填表单
  const openEditDialog = (site: Site) => {
    setEditingSite(site)

    // Find the category and subcategory for this site, and get the icon
    let categoryId = ''
    let subCategoryId = ''
    let icon = ''
    let useDefaultIcon = false

    for (const category of navigationData) {
      // Check main category items
      const mainItem = category.items?.find(item => item.id === site.id)
      if (mainItem) {
        categoryId = category.id
        icon = mainItem.icon || ''
        useDefaultIcon = mainItem.useDefaultIcon ?? false
        break
      }
      // Check subcategory items
      if (category.subCategories) {
        for (const subCategory of category.subCategories) {
          const subItem = subCategory.items?.find(item => item.id === site.id)
          if (subItem) {
            categoryId = category.id
            subCategoryId = subCategory.id
            icon = subItem.icon || ''
            useDefaultIcon = subItem.useDefaultIcon ?? false
            break
          }
        }
        if (categoryId) break
      }
    }

    setEditSite({
      name: site.name,
      url: site.url,
      description: site.description || '',
      icon: icon,
      useDefaultIcon,
      categoryId,
      subCategoryId
    })
    setShowEditDialog(true)
  }

  // 删除待删站点：从导航结构里移除后整体保存
  const handleDeleteSite = async () => {
    if (!deletingSite) return

    try {
      // Create a copy of navigation data
      const updatedNavigationData = [...navigationData]

      // Find and remove the site
      let found = false
      for (let categoryIndex = 0; categoryIndex < updatedNavigationData.length; categoryIndex++) {
        const category = updatedNavigationData[categoryIndex]

        // Check main category items
        if (category.items) {
          const itemIndex = category.items.findIndex(item => item.id === deletingSite.id)
          if (itemIndex !== -1) {
            updatedNavigationData[categoryIndex].items!.splice(itemIndex, 1)
            found = true
            break
          }
        }

        // Check subcategory items
        if (category.subCategories && !found) {
          for (let subIndex = 0; subIndex < category.subCategories.length; subIndex++) {
            const subCategory = category.subCategories[subIndex]
            if (subCategory.items) {
              const itemIndex = subCategory.items.findIndex(item => item.id === deletingSite.id)
              if (itemIndex !== -1) {
                updatedNavigationData[categoryIndex].subCategories![subIndex].items.splice(itemIndex, 1)
                found = true
                break
              }
            }
          }
        }

        if (found) break
      }

      if (!found) {
        throw new Error('Site not found')
      }

      // Save to API
      await saveNavigationTree({ navigationItems: updatedNavigationData }, navVersionRef.current)

      toast({
        title: "成功",
        description: "站点已移入回收站（可恢复）",
      })

      // Close dialog and refresh
      setShowDeleteSiteDialog(false)
      setDeletingSite(null)
      fetchSites()
    } catch (error) {
      console.error('Delete site error:', error)
      toast({
        title: "错误",
        description: "删除站点失败",
        variant: "destructive"
      })
    }
  }

  // 打开单个站点的删除确认弹窗
  const openDeleteDialog = (site: Site) => {
    setDeletingSite(site)
    setShowDeleteSiteDialog(true)
  }

  // 描述显示组件
  const DescriptionCell = ({ description }: { description?: string }) => {
    if (!description) return <span className="text-muted-foreground">-</span>

    const maxLength = 50
    const isLong = description.length > maxLength
    const truncated = isLong ? description.substring(0, maxLength) + '...' : description

    if (!isLong) {
      return <span className="text-sm">{description}</span>
    }

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="text-sm cursor-help hover:text-primary transition-colors">
            {truncated}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          <p className="whitespace-pre-wrap">{description}</p>
        </TooltipContent>
      </Tooltip>
    )
  }

  const isValidUrl = (string: string): boolean => {
    try {
      new URL(string)
      return true
    } catch {
      return false
    }
  }

  // 调 /api/website-metadata 抓标题/描述/图标，只在拿到内容时覆盖，空值不回填
  const fetchWebsiteMetadata = async (url: string, isEdit: boolean = false, forceUpdate: boolean = false) => {
    const setFetching = isEdit ? setIsFetchingEditMetadata : setIsFetchingAddMetadata
    const setSite = isEdit ? setEditSite : setNewSite
    const site = isEdit ? editSite : newSite

    const isFetching = isEdit ? isFetchingEditMetadata : isFetchingAddMetadata
    if (isFetching) return

    setFetching(true)
    try {
      const response = await fetch('/api/website-metadata', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url }),
      })

      if (!response.ok) {
        throw new Error('获取网站信息失败')
      }

      const metadata = await response.json()

      /**
       * 自动抓取只在**真的拿到内容**时覆盖，不能拿空值回填。
       *
       * 真实缺陷（E2E 测出来的）：自动抓取走 forceUpdate=true，原实现无条件
       * `updates.name = metadata.title`。抓不到标题的站点很常见——JS 渲染页、
       * 反爬拦截、超时降级都会返回空字符串，于是：
       *
       *   用户填 URL → 1 秒后自动抓取 → 用户正在输入的名称被清空；
       *   或用户已填好名称 → 保存时后端收到空标题 → 校验报「请填写必填字段」。
       *
       * 表现成「表单校验不让我提交」，查半天才发现是自动抓取把内容抹掉了。
       * 空值不是「最新信息」，只是「没拿到」，必须保留用户已填的内容。
       */
      const updates: Partial<{ name: string; description: string; icon: string }> = {}
      const fetchedTitle = typeof metadata.title === 'string' ? metadata.title.trim() : ''
      if ((forceUpdate || !site.name) && fetchedTitle) {
        updates.name = fetchedTitle
      }
      if (forceUpdate || !site.description) {
        const fetchedDescription =
          typeof metadata.description === 'string' ? metadata.description.trim().slice(0, 160) : ''
        if (fetchedDescription) updates.description = fetchedDescription
      }
      if ((forceUpdate || !site.icon) && metadata.icon) {
        updates.icon = metadata.icon
      }

      if (Object.keys(updates).length > 0) {
        setSite({ ...site, ...updates })
        toast({
          title: "成功",
          description: "已自动获取网站信息"
        })
      } else {
        /**
         * 区分「拿到的和现有一样」与「根本没拿到」。
         *
         * 前者说「已是最新」是对的；后者（空标题 + 空描述 + 无图标）如果也说
         * 「已是最新」，用户会以为抓取成功了、只是内容没变——实际上这个站点的
         * 元信息一直是空的，得手动填。两种情况的下一步动作完全不同。
         */
        const fetchedAnything = Boolean(
          fetchedTitle ||
          (typeof metadata.description === 'string' && metadata.description.trim()) ||
          metadata.icon,
        )
        toast({
          title: "提示",
          description: fetchedAnything
            ? "网站信息已是最新，无需更新"
            : "未获取到网站信息，请手动填写名称、描述与图标"
        })
      }
    } catch (error) {
      console.error('Failed to fetch website metadata:', error)
      toast({
        title: "提示",
        description: "自动获取网站信息失败，请手动填写",
        variant: "destructive"
      })
    }

    // 确保在所有操作完成后设置loading状态为false
    // 使用setTimeout确保状态更新不被批处理影响
    setTimeout(() => {
      setFetching(false)
    }, 0)
  }

  // 上传图标文件：转 base64 调 /api/resource，成功后写回站点图标
  const handleIconUpload = async (file: File, isEdit: boolean = false) => {
    const setUploading = isEdit ? setIsUploadingEditIcon : setIsUploadingAddIcon
    const setSite = isEdit ? setEditSite : setNewSite
    const site = isEdit ? editSite : newSite

    try {
      setUploading(true)

      // 将文件转换为 base64
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = reject
        reader.readAsDataURL(file)
      })

      const response = await fetch('/api/resource', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          image: base64
        }),
      })

      if (!response.ok) {
        throw new Error(`上传失败: ${response.status} ${response.statusText}`)
      }

      const data = await response.json()

      if (data.imageUrl) {
        setSite({ ...site, icon: data.imageUrl })
        toast({
          title: "成功",
          description: "图标上传成功",
        })
      } else {
        throw new Error('未获取到上传后的图片URL')
      }

    } catch (error) {
      console.error('上传失败:', error)
      toast({
        title: "错误",
        description: error instanceof Error ? error.message : '上传失败，请重试',
        variant: "destructive"
      })
    } finally {
      setUploading(false)
    }
  }

  const degradeNotice = loadError ? describeDegrade(loadError) : null


  useEffect(() => {
    fetchSites()
  }, [])

  // 监听添加站点URL变化，自动获取网站信息；isFetching 进依赖：抓取中改 URL 时本轮被守卫挡下，抓取结束须重跑补抓新 URL，否则永不自动填充
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (newSite.url &&
        isValidUrl(newSite.url) &&
        showAddDialog &&
        !isFetchingAddMetadata &&
        newSite.url !== lastFetchedAddUrl.current) {
        lastFetchedAddUrl.current = newSite.url
        // forceUpdate=false：自动抓取只填空，不能覆盖用户已经输入的名称/描述。
        // 只有用户点右侧刷新按钮（下面 1269 行那处）才是「我确认要覆盖」。
        fetchWebsiteMetadata(newSite.url, false, false)
      }
    }, 1000) // 延迟1秒执行，避免频繁请求

    return () => clearTimeout(timeoutId)
  }, [newSite.url, showAddDialog, isFetchingAddMetadata])

  // 监听编辑站点URL变化，自动获取网站信息；isFetching 进依赖同上（抓取中改 URL，结束后补抓）
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (editSite.url &&
        isValidUrl(editSite.url) &&
        showEditDialog &&
        editingSite &&
        !isFetchingEditMetadata &&
        editSite.url !== lastFetchedEditUrl.current) {
        // 只有当URL与原始URL不同时才自动获取
        if (editSite.url !== editingSite.url) {
          lastFetchedEditUrl.current = editSite.url
          // 同上：自动抓取只填空，不覆盖用户已编辑的内容
          fetchWebsiteMetadata(editSite.url, true, false)
        }
      }
    }, 1000)

    return () => clearTimeout(timeoutId)
  }, [editSite.url, showEditDialog, editingSite, isFetchingEditMetadata])

  // 弹窗组件的透传集合（见 sitelist-dialogs.tsx：标识符与页面同名）
  const onAddDialogOpenChange = (open: boolean) => {
    if (open) {
      // 与拆分前的 DialogTrigger 行为一致：打开即重置表单（自动抓取去重水位也复位）
      setNewSite({
        name: '',
        url: '',
        description: '',
        icon: '',
        useDefaultIcon: false,
        categoryId: '',
        subCategoryId: ''
      })
      lastFetchedAddUrl.current = ''
      setShowAddDialog(true)
    } else if (!isAddingSubmitting) {
      setShowAddDialog(false)
    }
  }

  const dialogProps = {
    sites, filteredSites, navigationData, selectedSites, degradeNotice,
    newSite, setNewSite, editSite, setEditSite, editingSite, deletingSite,
    showAddDialog, onAddDialogOpenChange, setShowAddDialog, showEditDialog, setShowEditDialog,
    showDeleteSiteDialog, setShowDeleteSiteDialog, showDeleteDialog, setShowDeleteDialog,
    showMoveDialog, setShowMoveDialog,
    moveTargetCategoryId, setMoveTargetCategoryId, moveTargetSubCategoryId, setMoveTargetSubCategoryId,
    isAddingSubmitting, isEditingSubmitting, isUploadingAddIcon, isUploadingEditIcon,
    isFetchingAddMetadata, isFetchingEditMetadata, isBatchDeleting, isBatchMoving,
    handleAddSite, handleEditSite, handleDeleteSite, handleBatchDelete, handleBatchMove,
    handleSelectOne, handleIconUpload, fetchWebsiteMetadata,
    fetchSites, isValidUrl, DescriptionCell, getSiteCategoryInfo,
  }

  return (
    <TooltipProvider>
      <div className="space-y-4">
        <div>
          <h1 className="text-xl font-bold">站点列表与录入</h1>
          <p className="text-xs text-muted-foreground mt-1">
            检索、录入、批量编辑与状态变更，支持按分类筛选与批量移动。
          </p>
        </div>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 mb-2">
              <span className="inline-block min-w-44 text-sm text-muted-foreground">
                共 {sites.length} 个站点
                {filteredSites.length !== sites.length && (
                  <span>，显示 {filteredSites.length} 个</span>
                )}
              </span>
            </div>
            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5 sm:gap-4 w-full lg:w-auto">
              <div className="relative w-full sm:w-64 max-w-sm">
                <Input aria-label="搜索站点"
                  placeholder="搜索站点..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pr-8"
                />
                {searchQuery && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 p-0 hover:bg-muted" aria-label="清除搜索"
                    onClick={() => setSearchQuery('')}
                  >
                    <Icons.x className="h-3 w-3" />
                  </Button>
                )}
              </div>
              <Select
                value={categoryFilter}
                onValueChange={(value) => {
                  setCategoryFilter(value)
                  setSubCategoryFilter('all') // 重置子分类筛选
                }}
              >
                <SelectTrigger className="w-full sm:w-[180px]" aria-label="按分类筛选">
                  <SelectValue placeholder="按分类筛选" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部分类</SelectItem>
                  {navigationData.map((category) => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {/* 子分类筛选器 */}
              <Select
                value={subCategoryFilter}
                onValueChange={setSubCategoryFilter}
              >
                <SelectTrigger className="w-full sm:w-[180px]" aria-label="按子分类筛选">
                  <SelectValue placeholder="按子分类筛选" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部子分类</SelectItem>
                  <SelectItem value="none">无子分类</SelectItem>
                  {categoryFilter !== 'all' &&
                    navigationData
                      .find(cat => cat.id === categoryFilter)
                      ?.subCategories?.map((subCategory) => (
                        <SelectItem key={subCategory.id} value={subCategory.id}>
                          {subCategory.title}
                        </SelectItem>
                      ))
                  }
                  {categoryFilter === 'all' &&
                    navigationData
                      .flatMap(cat => cat.subCategories || [])
                      .map((subCategory) => (
                        <SelectItem key={subCategory.id} value={subCategory.id}>
                          {subCategory.title}
                        </SelectItem>
                      ))
                  }
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {selectedSites.length > 0 && (
              <Button
                variant="destructive"
                onClick={() => setShowDeleteDialog(true)}
                className="whitespace-nowrap"
                disabled={isBatchDeleting}
              >
                {isBatchDeleting ? (
                  <>
                    <Icons.loader2 className="mr-2 h-4 w-4 animate-spin" />
                    删除中...
                  </>
                ) : (
                  <>
                    <Icons.trash className="mr-2 h-4 w-4" />
                    删除选中 ({selectedSites.length})
                  </>
                )}
              </Button>
            )}

            <Button
              variant="outline"
              onClick={handleExportAsPlugin}
              disabled={sites.length === 0}
              className="border-sky-500/30 text-sky-700 dark:text-sky-400 hover:bg-sky-500/10"
              title="将系统站点全量打包导出为插件市场规范的清单文件（.json）"
            >
              <Package className="mr-2 h-4 w-4" />
              导出插件包
            </Button>

            <Button
              onClick={() => {
                setNewSite({
                  name: '',
                  url: '',
                  description: '',
                  icon: '',
                  useDefaultIcon: false,
                  categoryId: '',
                  subCategoryId: ''
                })
                lastFetchedAddUrl.current = ''
                setShowAddDialog(true)
              }}
            >
              <Icons.plus className="mr-2 h-4 w-4" />
              添加站点
            </Button>

            <SitelistDialogs {...dialogProps} />




        {/* 选择状态栏 */}
        {selectedSites.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 bg-blue-50 dark:bg-blue-950/20 rounded-lg border border-blue-200 dark:border-blue-800">
            <div className="flex flex-wrap items-center gap-2">
              <Icons.check className="h-4 w-4 text-blue-600" />
              <span className="text-sm font-medium text-blue-900 dark:text-blue-100">
                已选择 {selectedSites.length} 个站点
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedSites([])}
                className="text-blue-600 border-blue-200 hover:bg-blue-100"
              >
                取消选择
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowMoveDialog(true)}
                disabled={isBatchMoving || isBatchDeleting}
                className="text-blue-600 border-blue-200 hover:bg-blue-100"
              >
                <Icons.folderOpen className="mr-2 h-4 w-4" />
                批量移动
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setShowDeleteDialog(true)}
                disabled={isBatchDeleting}
              >
                {isBatchDeleting ? (
                  <>
                    <Icons.loader2 className="mr-2 h-4 w-4 animate-spin" />
                    删除中...
                  </>
                ) : (
                  <>
                    <Icons.trash className="mr-2 h-4 w-4" />
                    批量删除
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* 刷新失败但列表还有内容：明说这是旧数据，而不是静静显示过时列表 */}
        {degradeNotice && sites.length > 0 && (
          <div
            role="status"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/20 dark:text-red-300"
          >
            <span>本次刷新失败，下面是上一次成功获取的站点列表。{degradeNotice.message}</span>
            <Button variant="outline" size="sm" className="h-7 shrink-0 text-xs" onClick={() => void fetchSites()}>
              重试
            </Button>
          </div>
        )}

        {isInitialLoading ? (
          <div className="flex items-center justify-center h-[400px]">
            <Icons.loader2 className="h-8 w-8 animate-spin" />
          </div>
        ) : isLoading ? (
          <div className="opacity-50 pointer-events-none">
            <div className="min-h-[50vh] rounded-md border overflow-x-auto no-scrollbar touch-pan-x">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[50px]">
                      <Checkbox
                        className="h-6 w-6"
                        checked={
                          filteredSites.length > 0 &&
                          selectedSites.length === filteredSites.length
                        }
                        onCheckedChange={handleSelectAll}
                        aria-label="Select all"
                      />
                    </TableHead>
                    <TableHead className="w-[200px]">名称</TableHead>
                    <TableHead className="w-[250px]">链接</TableHead>
                    <TableHead className="w-[120px]">一级分类</TableHead>
                    <TableHead className="w-[120px]">二级分类</TableHead>
                    <TableHead className="w-[200px]">描述</TableHead>
                    <TableHead className="w-[120px]">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedSites.map((site) => (
                    <TableRow key={site.id}>
                      <TableCell>
                        <Checkbox
                          className="h-6 w-6"
                          checked={selectedSites.includes(site.id)}
                          onCheckedChange={(checked) => handleSelectOne(checked, site.id)}
                          aria-label={`Select ${site.name}`}
                        />
                      </TableCell>
                      <TableCell className="font-medium">
                        <div className="flex flex-wrap items-center gap-2">
                          {getSiteCategoryInfo(site.id).categoryName && (
                            <div className="w-2 h-2 rounded-full bg-primary/20"></div>
                          )}
                          <span className="truncate">{site.name}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <a
                          href={safeHref(site.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-500 hover:text-blue-700 hover:underline text-sm truncate block max-w-[230px] py-1"
                          title={site.url}
                        >
                          {site.url}
                        </a>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">
                          {getSiteCategoryInfo(site.id).categoryName || '-'}
                        </span>
                      </TableCell>
                      <TableCell>
                        {getSiteCategoryInfo(site.id).subCategoryName ? (
                          <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200">
                            {getSiteCategoryInfo(site.id).subCategoryName}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-xs">-</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <DescriptionCell description={site.description} />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEditDialog(site)}
                            title="编辑"
                          >
                            <Icons.pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={() => openDeleteDialog(site)}
                            title="删除"
                          >
                            <Icons.trash className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        ) : filteredSites.length > 0 ? (
          <>
          <div className="min-h-[50vh] rounded-md border overflow-x-auto no-scrollbar touch-pan-x">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[50px]">
                    <Checkbox
                      className="h-6 w-6"
                      checked={
                        filteredSites.length > 0 &&
                        selectedSites.length === filteredSites.length
                      }
                      onCheckedChange={handleSelectAll}
                      aria-label="Select all"
                    />
                  </TableHead>
                  <TableHead className="w-[200px]">名称</TableHead>
                  <TableHead className="w-[250px]">链接</TableHead>
                  <TableHead className="w-[120px]">一级分类</TableHead>
                  <TableHead className="w-[120px]">二级分类</TableHead>
                  <TableHead className="w-[200px]">描述</TableHead>
                  <TableHead className="w-[120px]">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedSites.map((site) => (
                  <TableRow key={site.id}>
                    <TableCell>
                      <Checkbox
                        className="h-6 w-6"
                        checked={selectedSites.includes(site.id)}
                        onCheckedChange={(checked) => handleSelectOne(checked, site.id)}
                        aria-label={`Select ${site.name}`}
                      />
                    </TableCell>
                    <TableCell className="font-medium">
                      <div className="flex flex-wrap items-center gap-2">
                        {getSiteCategoryInfo(site.id).categoryName && (
                          <div className="w-2 h-2 rounded-full bg-primary/20"></div>
                        )}
                        <span className="truncate">{site.name}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <a
                        href={safeHref(site.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-500 hover:text-blue-700 hover:underline text-sm truncate block max-w-[230px] py-1"
                        title={site.url}
                      >
                        {site.url}
                      </a>
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">
                        {getSiteCategoryInfo(site.id).categoryName || '-'}
                      </span>
                    </TableCell>
                    <TableCell>
                      {getSiteCategoryInfo(site.id).subCategoryName ? (
                        <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200">
                          {getSiteCategoryInfo(site.id).subCategoryName}
                        </span>
                      ) : (
                        <span className="text-muted-foreground text-xs">-</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <DescriptionCell description={site.description} />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => openEditDialog(site)}
                          title="编辑"
                        >
                          <Icons.pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
                          onClick={() => openDeleteDialog(site)}
                          title="删除"
                        >
                          <Icons.trash className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {sitelistPageCount > 1 && (
            <div className="flex items-center justify-between gap-3 pt-3">
              <span className="text-sm text-muted-foreground">
                第 {sitelistPageClamped} / {sitelistPageCount} 页 · 每页 {SITELIST_PAGE_SIZE} 条 · 共 {filteredSites.length} 条
              </span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={sitelistPageClamped <= 1} onClick={() => setSitelistPage(sitelistPageClamped - 1)}>
                  上一页
                </Button>
                <Button variant="outline" size="sm" disabled={sitelistPageClamped >= sitelistPageCount} onClick={() => setSitelistPage(sitelistPageClamped + 1)}>
                  下一页
                </Button>
              </div>
            </div>
          )}
          </>
        ) : degradeNotice && sites.length === 0 ? (
          <div
            role="status"
            className="rounded-md border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/20 px-6 py-16 text-center"
          >
            <h3 className="text-lg font-medium text-red-700 dark:text-red-300 mb-2">
              站点列表没能加载出来
            </h3>
            <p className="text-sm text-red-600 dark:text-red-400 mb-6">{degradeNotice.message}</p>
            <Button variant="outline" onClick={() => void fetchSites()}>
              重试
            </Button>
          </div>
        ) : (
          <EmptyState
            icon={Icons.search}
            title={sites.length === 0 ? "暂无站点" : "未找到匹配的站点"}
            description={
              sites.length === 0
                ? "开始添加您的第一个站点吧"
                : "尝试调整搜索条件或筛选器"
            }
            action={
              sites.length === 0 ? (
                <Button onClick={() => setShowAddDialog(true)}>
                  <Icons.plus className="mr-2 h-4 w-4" />
                  添加站点
                </Button>
              ) : filteredSites.length === 0 ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setSearchQuery('')
                    setCategoryFilter('all')
                    setSubCategoryFilter('all')
                  }}
                >
                  清除筛选
                </Button>
              ) : undefined
            }
          />
        )}
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
} 