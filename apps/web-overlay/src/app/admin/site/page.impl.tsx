'use client'

import { useCallback, useEffect, useRef, useState } from "react"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm, useWatch } from "react-hook-form"
import { z } from "zod"
import { Card, CardContent, CardHeader, CardTitle } from "@/registry/new-york/ui/card"
import { Input } from "@/registry/new-york/ui/input"
import { Button } from "@/registry/new-york/ui/button"
import { useToast } from "@/registry/new-york/hooks/use-toast"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/registry/new-york/ui/tabs"
import { Icons } from "@/components/icons"
import { Textarea } from "@/registry/new-york/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/registry/new-york/ui/select"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/registry/new-york/ui/form"
import {
  deleteSiteAsset,
  listSiteAssets,
  loadSiteSettings,
  saveSiteSettings,
  uploadSiteAsset,
  SiteSettingsError,
  type AssetKind,
  type SiteAsset,
} from "@/services/siteConfigService"
import { Checkbox } from "@/registry/new-york/ui/checkbox"
import {
  FEATURE_KEYS,
  HOME_SECTION_KEYS,
  type FeatureKey,
  type HomeSectionKey,
  type SiteSettings,
  type SiteSettingsPatch,
} from "@/lib/site-settings"
// 表单 schema 依赖 zod；本页自己也要用 zod 建 uiSchema，所以走 schema 模块不增负担，
// 而站点设置的类型/纯函数仍从 @/lib/site-settings 取（保持客户端安全的单一来源）。
import { pwaAssetField } from "@/lib/site-settings.schema"
import { formatZhDate } from "@/lib/date-format"

/**
 * 站点设置中心。
 *
 * 与旧版的三点关键差别（都是实测缺陷的直接回应）：
 * 1. **降级不保存**：中枢不可达时读到的是构建期基线，旧版把它当真实配置渲染，
 *    一次保存就覆盖真实配置。现在降级会显式横幅 + 禁用保存。
 * 2. **按 tab 校验**：旧版三个 tab 共用一份全量 schema，外观字段为空时
 *    「保存导航设置」静默失败，错误信息渲染在看不见的 tab 里，按钮看着是死的。
 *    现在只校验并提交当前 tab 的字段，服务端负责深合并。
 * 3. **Select 受控**：旧版用 `defaultValue`（Radix 非受控），`form.reset()` 到货后
 *    下拉框仍显示初始值，管理员看到的是「设置没生效」的假象。现在改用 `value`。
 */

const ASSET_RE = /^(https?:\/\/\S+|\/\S*)$/i

/** 空串在 UI 里合法（表示「清空，用默认」），落库时折叠成 null */
const assetInput = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || ASSET_RE.test(v), { message: "必须是 http(s) 地址或站内相对路径" })

const uiSchema = z.object({
  basic: z.object({
    title: z.string().trim().min(2, "标题至少需要 2 个字符").max(120, "标题最长 120 字符"),
    description: z.string().trim().min(10, "描述至少需要 10 个字符").max(500, "描述最长 500 字符"),
    keywords: z.string().trim().max(300, "关键词最长 300 字符"),
    ogImage: assetInput,
    tagline: z.string().trim().max(120, "标语最长 120 字符"),
  }),
  announcement: z.object({
    enabled: z.boolean(),
    text: z.string().trim().max(200, "公告文案最长 200 字符"),
    linkUrl: assetInput,
    linkLabel: z.string().trim().max(30, "链接文字最长 30 字符"),
    // datetime-local 的字符串形态；落库时换算 epoch ms，空串 = 不限时
    startAt: z.string().trim().max(30),
    endAt: z.string().trim().max(30),
  }),
  features: z.object({
    aiFinder: z.boolean(),
    dramaCinema: z.boolean(),
    onboarding: z.boolean(),
    heroDeck: z.boolean(),
    xiaomaomao: z.boolean(),
  }),
  home: z.object({
    order: z.array(z.enum(["aiFinder", "dramaCinema", "onboarding"])).length(3),
  }),
  appearance: z.object({
    logo: assetInput,
    favicon: assetInput,
    appleTouchIcon: assetInput,
    pwaIcon192: pwaAssetField("pwaIcon192"),
    pwaIcon512: pwaAssetField("pwaIcon512"),
    pwaMaskable512: pwaAssetField("pwaMaskable512"),
    theme: z.enum(["light", "dark", "system"]),
    themeColor: z
      .string()
      .trim()
      .refine((v) => v === "" || /^#[0-9a-fA-F]{6}$/.test(v), { message: "必须是 #RRGGBB 形式的十六进制色值" }),
  }),
  navigation: z.object({
    linkTarget: z.enum(["_blank", "_self"]),
    externalLinkRel: z.enum(["nofollow", "dofollow"]),
  }),
  footer: z.object({
    text: z.string().trim().max(200, "页脚文案最长 200 字符"),
    icp: z
      .string()
      .trim()
      .max(60, "备案号最长 60 字符")
      .refine((v) => v === "" || /^[\d\u4e00-\u9fa5a-zA-Z\-/（）() ]+$/.test(v), {
        message: "备案号只允许汉字、数字、字母与 -/() 分隔符",
      }),
  }),
})

type UiValues = z.infer<typeof uiSchema>

const EMPTY: UiValues = {
  basic: { title: "", description: "", keywords: "", ogImage: "", tagline: "" },
  appearance: { logo: "", favicon: "", appleTouchIcon: "", pwaIcon192: "", pwaIcon512: "", pwaMaskable512: "", theme: "system", themeColor: "" },
  navigation: { linkTarget: "_blank", externalLinkRel: "nofollow" },
  footer: { text: "", icp: "" },
  announcement: { enabled: false, text: "", linkUrl: "", linkLabel: "", startAt: "", endAt: "" },
  features: { aiFinder: true, dramaCinema: true, onboarding: true, heroDeck: true, xiaomaomao: true },
  home: { order: [...HOME_SECTION_KEYS] },
}

/** 功能开关与首页板块的展示名（顺序与 FEATURE_KEYS / HOME_SECTION_KEYS 对齐维护） */
const FEATURE_LABELS: Record<FeatureKey, string> = {
  aiFinder: "AI 智能找站（首页）",
  dramaCinema: "短剧沉浸影院（首页）",
  onboarding: "首访引导卡（首页）",
  heroDeck: "极速启动展板（混合视图首页）",
  xiaomaomao: "小猫猫挂件（全站）",
}
const HOME_SECTION_LABELS: Record<HomeSectionKey, string> = {
  aiFinder: "AI 智能找站",
  dramaCinema: "短剧沉浸影院",
  onboarding: "首访引导卡",
}

/** epoch ms → datetime-local 输入值（本地时区）；无效/缺省回空串 */
function epochToLocalInput(epoch?: number): string {
  if (!epoch || !Number.isFinite(epoch)) return ""
  const d = new Date(epoch)
  // 数字补零到两位，用于拼本地时间字符串
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** datetime-local 输入值 → epoch ms；空串/非法回 null（= 清除该窗口边界） */
function localInputToEpoch(value: string): number | null {
  const v = value.trim()
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isFinite(t) ? t : null
}

/** 每个 tab 的字段路径，用于「只校验本 tab」与「只提交本 tab」 */
const TAB_FIELDS: Record<string, Array<keyof UiValues>> = {
  basic: ["basic"],
  appearance: ["appearance"],
  share: ["basic"],
  navigation: ["navigation"],
  footer: ["footer"],
  control: ["announcement", "features", "home"],
}

/** tab → 该 tab 实际要提交的字段（share 只提交 ogImage，不碰同段的 title/description） */
const TAB_PATCH_FIELDS: Record<string, Record<string, string[]>> = {
  basic: { basic: ["title", "description", "keywords", "tagline"] },
  appearance: { appearance: ["logo", "favicon", "appleTouchIcon", "pwaIcon192", "pwaIcon512", "pwaMaskable512", "theme", "themeColor"] },
  share: { basic: ["ogImage"] },
  navigation: { navigation: ["linkTarget", "externalLinkRel"] },
  footer: { footer: ["text", "icp"] },
}

// 把服务端站点设置转成表单值（空值补空串，时间戳转本地输入格式）
function toFormValues(s: SiteSettings): UiValues {
  return {
    basic: {
      title: s.basic.title ?? "",
      description: s.basic.description ?? "",
      keywords: s.basic.keywords ?? "",
      ogImage: (s.basic as { ogImage?: string }).ogImage ?? "",
      tagline: s.basic.tagline ?? "",
    },
    announcement: {
      enabled: s.announcement.enabled,
      text: s.announcement.text ?? "",
      linkUrl: s.announcement.linkUrl ?? "",
      linkLabel: s.announcement.linkLabel ?? "",
      startAt: epochToLocalInput(s.announcement.startAt),
      endAt: epochToLocalInput(s.announcement.endAt),
    },
    features: { ...s.features },
    home: { order: [...s.home.order] },
    appearance: {
      logo: s.appearance.logo ?? "",
      favicon: s.appearance.favicon ?? "",
      appleTouchIcon: s.appearance.appleTouchIcon ?? "",
      pwaIcon192: s.appearance.pwaIcon192 ?? "",
      pwaIcon512: s.appearance.pwaIcon512 ?? "",
      pwaMaskable512: s.appearance.pwaMaskable512 ?? "",
      theme: s.appearance.theme,
      themeColor: s.appearance.themeColor ?? "",
    },
    navigation: { linkTarget: s.navigation.linkTarget, externalLinkRel: s.navigation.externalLinkRel ?? "nofollow" },
    footer: { text: s.footer?.text ?? "", icp: s.footer?.icp ?? "" },
  }
}

/**
 * 站点设置页：基础信息、公告、功能、首页、外观与页脚。
 * 配置来自 loadSiteSettings。
 */
export default function SiteSettings() {
  const { toast } = useToast()
  const [loaded, setLoaded] = useState(false)
  const [degraded, setDegraded] = useState(false)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState("basic")
  const [saving, setSaving] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [uploading, setUploading] = useState<string | null>(null)
  const [assets, setAssets] = useState<SiteAsset[]>([])
  const [assetsLoading, setAssetsLoading] = useState(false)
  const [assetsError, setAssetsError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [deletingAsset, setDeletingAsset] = useState<string | null>(null)
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({})

  const form = useForm<UiValues>({
    resolver: zodResolver(uiSchema),
    defaultValues: EMPTY,
  })

  const load = useCallback(
    async () => {
      setLoadError(null)
      try {
        const { settings, degraded: dg, missing: ms } = await loadSiteSettings()
        form.reset(toFormValues(settings))
        setDegraded(dg)
        setMissing(ms)
        setLoaded(true)
      } catch (err: unknown) {
        setLoadError(err instanceof Error ? err.message : "加载站点配置出错")
        setLoaded(false)
      }
    },
    [form],
  )

  const loadAssets = useCallback(async () => {
    setAssetsLoading(true)
    setAssetsError(null)
    try {
      setAssets(await listSiteAssets())
    } catch (err) {
      setAssetsError(err instanceof Error ? err.message : "读取资产清单失败")
    } finally {
      setAssetsLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    void loadAssets()
  }, [load, loadAssets])

  const buildPatch = (name: string): SiteSettingsPatch => {
    const values = form.getValues()
    const spec = (Object.hasOwn(TAB_PATCH_FIELDS, name) ? TAB_PATCH_FIELDS[name] : undefined) ?? {}
    const patch: SiteSettingsPatch = {}
    for (const [section, keys] of Object.entries(spec)) {
      const src = (values as Record<string, Record<string, unknown>>)[section] ?? {}
      const out: Record<string, string | null> = {}
      for (const key of keys) {
        const raw = src[key]
        const value = typeof raw === "string" ? raw.trim() : raw
        // 空值 = 显式清空（服务端 merge 会把它删掉，让消费方回退到内置默认）
        out[key] = value === "" || value === null ? null : String(value)
      }
      ;(patch as Record<string, unknown>)[section] = out
    }
    return patch
  }

  /**
   * 「公告与功能」tab 的补丁构建：这三段含布尔/数值/数组，通用 buildPatch 的
   * 字符串化会把它们写坏（"false" 字符串、数组 toString），必须单独成形。
   * 空串字段照旧折叠 null（显式清空）；起止时间换算 epoch，非法输入按清除处理。
   */
  const buildControlPatch = (): SiteSettingsPatch => {
    const values = form.getValues()
    const a = values.announcement
    return {
      announcement: {
        enabled: a.enabled,
        text: a.text.trim() || null,
        linkUrl: a.linkUrl.trim() || null,
        linkLabel: a.linkLabel.trim() || null,
        startAt: localInputToEpoch(a.startAt),
        endAt: localInputToEpoch(a.endAt),
      },
      features: { ...values.features },
      home: { order: [...values.home.order] as HomeSectionKey[] },
    }
  }

  // 校验并保存当前分组的设置，失败时在分组顶部提示、字段下标红
  const submitTab = async (name: string) => {
    setBanner(null)
    const fields = (Object.hasOwn(TAB_FIELDS, name) ? TAB_FIELDS[name] : undefined) ?? []
    const ok = await form.trigger(fields as never, { shouldFocus: false })
    if (!ok) {
      const count = fields.reduce(
        (n, section) => n + Object.keys(form.formState.errors?.[section] ?? {}).length,
        0,
      )
      setBanner(`这个分组里有 ${count} 项没通过校验，红字标注在对应输入框下方；本次未提交任何修改。`)
      return
    }
    setSaving(true)
    try {
      const { settings } = await saveSiteSettings(name === "control" ? buildControlPatch() : buildPatch(name))
      form.reset(toFormValues(settings))
      setDegraded(false)
      setMissing(false)
      await loadAssets()
      toast({ title: "已保存", description: "站点设置已写入中枢" })
    } catch (err: unknown) {
      if (err instanceof SiteSettingsError && err.issues.length) {
        for (const issue of err.issues) {
          const [section, key] = issue.path.split(".")
          form.setError(`${section}.${key}` as never, { message: issue.message })
        }
        setBanner("服务端拒绝了这些字段：" + err.issues.map((i) => i.message).join("；"))
      } else {
        setBanner(err instanceof Error ? err.message : "保存失败")
      }
    } finally {
      setSaving(false)
    }
  }

  // 选文件后上传站点资产（Logo/图标等），成功后写回字段
  const onPickFile = async (kind: AssetKind, field: { value: string; onChange: (v: string) => void }) => {
    const input = fileRefs.current[kind]
    const file = input?.files?.[0]
    if (!file) return
    const fieldPath = kind === "ogImage" ? "basic.ogImage" : `appearance.${kind}` as const
    form.clearErrors(fieldPath)
    setUploading(kind)
    setBanner(null)
    try {
      const { url } = await uploadSiteAsset(kind, file)
      field.onChange(url)
      await loadAssets()
      toast({ title: "已上传", description: `${file.name} → ${url}` })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "上传失败"
      form.setError(fieldPath, { type: "upload", message })
      setBanner(message)
    } finally {
      setUploading(null)
      if (input) input.value = ""
    }
  }

  // 删除指定站点资产，服务端核验无引用后才删
  const removeAsset = async (path: string) => {
    setDeletingAsset(path)
    setAssetsError(null)
    try {
      await deleteSiteAsset(path)
      setAssets((current) => current.filter((asset) => asset.path !== path))
      setPendingDelete(null)
      toast({ title: "资产已删除", description: "服务端已核验无已保存引用；浏览器已有的图片缓存可能仍保留" })
    } catch (err) {
      setAssetsError(err instanceof Error ? err.message : "删除资产失败")
    } finally {
      setDeletingAsset(null)
    }
  }

  const saveDisabled = !loaded || degraded || saving
  const watchedValues = useWatch({ control: form.control, defaultValue: EMPTY })
  const assetReferences: Array<[string, string]> = [
    ["Logo", watchedValues.appearance?.logo ?? ""],
    ["Favicon", watchedValues.appearance?.favicon ?? ""],
    ["Apple Touch Icon", watchedValues.appearance?.appleTouchIcon ?? ""],
    ["PWA 192", watchedValues.appearance?.pwaIcon192 ?? ""],
    ["PWA 512", watchedValues.appearance?.pwaIcon512 ?? ""],
    ["PWA Maskable", watchedValues.appearance?.pwaMaskable512 ?? ""],
    ["默认分享大图", watchedValues.basic?.ogImage ?? ""],
  ]

  /**
   * 刻意写成普通函数而不是组件：组件定义在渲染函数内部，每次重渲染都是新的
   * 组件类型，React 会整棵子树卸载重挂 —— 输入框刚敲一个字符就丢焦点。
   */
  const saveButton = (name: string) => (
    <div className="flex items-center gap-3">
      <Button type="button" className="w-[120px]" disabled={saveDisabled} onClick={() => void submitTab(name)}>
        {saving ? (
          <>
            <Icons.spinner className="mr-2 h-4 w-4 animate-spin" />
            保存中
          </>
        ) : (
          <>
            <Icons.save className="mr-2 h-4 w-4" />
            保存更改
          </>
        )}
      </Button>
      {degraded && (
        <span className="text-xs text-amber-500">中枢不可达（当前是构建期基线），已禁止保存</span>
      )}
    </div>
  )

  /** 品牌图字段同构：URL 输入 + 位图上传 + 预览。同 saveButton，不能用组件形式。 */
  const assetField = ({
    section,
    field,
    kind,
    label,
    hint,
  }: {
    section: "basic" | "appearance"
    field: string
    kind: AssetKind
    label: string
    hint: string
  }) => (
    <FormField
      control={form.control}
      name={`${section}.${field}` as never}
      render={({ field: f }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <div className="flex flex-wrap items-center gap-2">
            <FormControl>
              <Input placeholder={kind.startsWith("pwa") ? "上传本字段 PNG，或留空使用默认图标" : "输入图片 URL 或点右侧上传"} className="min-w-[240px] flex-1" {...f} />
            </FormControl>
            <input
              ref={(el) => {
                fileRefs.current[kind] = el
              }}
              type="file"
              accept={kind.startsWith("pwa") || kind === "appleTouchIcon" ? "image/png" : "image/png,image/jpeg,image/webp,image/x-icon,image/vnd.microsoft.icon"}
              aria-label={`上传 ${label}`}
              className="hidden"
              onChange={() => void onPickFile(kind, f)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading !== null || saveDisabled}
              onClick={() => fileRefs.current[kind]?.click()}
            >
              {uploading === kind ? <Icons.spinner className="mr-2 h-4 w-4 animate-spin" /> : null}
              上传
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`清空 ${label}`}
              disabled={!f.value || uploading !== null || saveDisabled}
              onClick={() => { f.onChange(""); form.clearErrors(`${section}.${field}` as never) }}
            >
              清空
            </Button>
          </div>
          {f.value && (
            <div className="mt-2 flex items-center gap-3 rounded-lg border border-border/60 bg-muted/30 p-2">
              {/* 预览失败（URL 写错、图被删）不该把表单卡住，所以只是 img，不做 onError 校验 */}
              <img src={f.value} alt="" className="h-10 w-10 rounded bg-background object-contain" />
              <span className="break-all text-xs text-muted-foreground">{f.value}</span>
            </div>
          )}
          <FormDescription>{hint}</FormDescription>
          <FormMessage />
        </FormItem>
      )}
    />
  )

  if (!loaded) {
    return (
      <div className="space-y-6">
        <h1 className="sr-only">站点设置中心</h1>
        <Card>
          <CardHeader>
            <CardTitle>站点设置中心</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {loadError ? "读取站点配置失败：" + loadError : "正在读取站点配置…"}
            </p>
            {/* 没读到配置就绝不渲染表单：渲染出来的空值与「站点真的没配」无法区分，
                管理员保存后就是拿空值覆盖真实配置。 */}
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              {loadError ? "重试" : "继续等待 / 重试"}
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <>
      <div className="space-y-6">
        {degraded && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
            中枢当前不可达，下方显示的是**构建期基线值**。为避免覆盖真实配置，保存已禁用——
            恢复中枢后点右上角「重新读取」。
          </div>
        )}
        {!degraded && missing && (
          <div className="rounded-xl border border-border/60 bg-muted/30 p-3 text-sm text-muted-foreground">
            中枢可达，但还没有站点配置记录：下方是空表单，<strong>保存即创建</strong>。
            没填写的字段继续使用内置默认值（品牌名「58q8」、图标 /icons/icon-192.png）。
          </div>
        )}
        {banner && (
          <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/15 p-3 text-sm text-destructive-text">
            {banner}
          </div>
        )}

        <div className="space-y-1.5">
          {/* CardTitle 渲染的是 <div>，本页此前整页没有 h1（后台审计 P2-2） */}
          <h1 className="text-xl font-bold">站点设置中心</h1>
          <p className="text-sm text-muted-foreground">
            全站品牌、外观、分享卡与页脚备案的唯一来源。每个分组独立校验、独立保存，互不影响。
          </p>
        </div>

        <Tabs value={tab} onValueChange={(v) => { setTab(v); setBanner(null) }} className="space-y-4">
          <TabsList className="flex-wrap">
            <TabsTrigger value="basic">基本信息</TabsTrigger>
            <TabsTrigger value="appearance">外观设置</TabsTrigger>
            <TabsTrigger value="share">分享图</TabsTrigger>
            <TabsTrigger value="navigation">导航设置</TabsTrigger>
            <TabsTrigger value="footer">页脚与备案</TabsTrigger>
            <TabsTrigger value="control">公告与功能</TabsTrigger>
            <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => void load()}>
              重新读取
            </Button>
          </TabsList>

          <TabsContent value="basic">
            <Card>
              <CardHeader><CardTitle>基本信息</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    <FormField
                      control={form.control}
                      name="basic.title"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>网站标题</FormLabel>
                          <FormControl><Input placeholder="输入网站标题" {...field} /></FormControl>
                          <FormDescription>浏览器标签页、搜索结果与全站 &lt;title&gt; 后缀的唯一品牌名来源</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="basic.description"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>网站描述</FormLabel>
                          <FormControl><Textarea placeholder="输入网站描述" className="resize-none" {...field} /></FormControl>
                          <FormDescription>用于搜索结果摘要、RSS 订阅源与分享卡默认文案</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="basic.keywords"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>关键词</FormLabel>
                          <FormControl><Input placeholder="输入关键词，用英文逗号分隔" {...field} /></FormControl>
                          <FormDescription>多个关键词请用英文逗号分隔</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="basic.tagline"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>标语（副标题）</FormLabel>
                          <FormControl><Input placeholder="首页主标题下的一句话，如：好站都在这儿" {...field} /></FormControl>
                          <FormDescription>只管首页展示，与上面的「网站描述」（搜索摘要）分开；留空则首页继续用描述兼任</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {saveButton("basic")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="appearance">
            <Card>
              <CardHeader><CardTitle>外观设置</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    {assetField({
                      section: "appearance",
                      field: "logo",
                      kind: "logo",
                      label: "Logo",
                      hint: "前台侧边栏使用；建议 160×64。留空则回退内置图标",
                    })}
                    {assetField({
                      section: "appearance",
                      field: "favicon",
                      kind: "favicon",
                      label: "Favicon",
                      hint: "浏览器标签页与站点图标；建议 32×32。留空回退 /icons/icon-192.png",
                    })}
                    {assetField({
                      section: "appearance",
                      field: "appleTouchIcon",
                      kind: "appleTouchIcon",
                      label: "Apple Touch Icon",
                      hint: "iOS「添加到主屏幕」图标；上传必须是 180×180 PNG。留空回退内置图标",
                    })}
                    {assetField({
                      section: "appearance",
                      field: "pwaIcon192",
                      kind: "pwaIcon192",
                      label: "PWA 图标（192×192）",
                      hint: "必须上传 192×192 PNG；仅接受本字段上传生成的站内 URL，不接受外链。清空并保存后使用默认图标。",
                    })}
                    {assetField({
                      section: "appearance",
                      field: "pwaIcon512",
                      kind: "pwaIcon512",
                      label: "PWA 图标（512×512）",
                      hint: "必须上传 512×512 PNG；仅接受本字段上传生成的站内 URL，不接受外链。清空并保存后使用默认图标。",
                    })}
                    {assetField({
                      section: "appearance",
                      field: "pwaMaskable512",
                      kind: "pwaMaskable512",
                      label: "PWA 自适应图标（Maskable）",
                      hint: "上传 512×512 PNG（可透明）。系统自动将整图等比缩入中心 288×288 区域，在 512×512 白色背景上留边，使角点也位于半径 204.8 的安全圆内；不会检测图案的语义安全区。仅接受本字段上传生成的 URL，清空并保存后使用默认图标。",
                    })}
                    <FormField
                      control={form.control}
                      name="appearance.theme"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>默认主题</FormLabel>
                          <Select value={field.value} onValueChange={field.onChange}>
                            <FormControl>
                              <SelectTrigger><SelectValue placeholder="选择默认主题" /></SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="system">跟随系统</SelectItem>
                              <SelectItem value="light">始终浅色</SelectItem>
                              <SelectItem value="dark">始终深色</SelectItem>
                            </SelectContent>
                          </Select>
                          {/* 以前这个字段能存但没人读，改这里要说清楚生效范围 */}
                          <FormDescription>
                            访客首次访问（或本机没存过主题偏好）时的默认外观；访客手动切换后以其个人偏好为准。
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="appearance.themeColor"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>品牌色</FormLabel>
                          <div className="flex items-center gap-2">
                            <FormControl>
                              <Input type="color" className="h-10 w-14 p-1" value={field.value || "#378add"} onChange={(e) => field.onChange(e.target.value)} />
                            </FormControl>
                            <Input placeholder="#ffffff" className="w-32" {...field} />
                          </div>
                          <FormDescription>写入 PWA 安装清单的 theme_color（手机/桌面「添加到主屏幕」的状态栏色）</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {saveButton("appearance")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="share">
            <Card>
              <CardHeader><CardTitle>分享图（OG / Twitter 卡片）</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    {assetField({
                      section: "basic",
                      field: "ogImage",
                      kind: "ogImage",
                      label: "默认分享大图",
                      hint: "建议 1200×630。社交平台 / 群聊未命中动态分享图时用它；留空回退 /og-default.png",
                    })}
                    <p className="rounded-lg border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
                      分享卡的 <code>og:url</code> 与 canonical 不在这里改：它由环境变量{" "}
                      <code>NAVHUB_SITE_URL</code> 决定（见 lib/seo/origin.ts）。原因是构建期必须拿到确定的域名，
                      而请求头可被伪造、数据库读取在构建期不可靠——把域名做成后台字段会让整站 canonical
                      随一次取数抖动漂移。留空时分享卡不带图，这是刻意取舍。
                    </p>
                    {saveButton("share")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="navigation">
            <Card>
              <CardHeader><CardTitle>导航设置</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    <FormField
                      control={form.control}
                      name="navigation.linkTarget"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>链接打开方式</FormLabel>
                          <Select value={field.value} onValueChange={field.onChange}>
                            <FormControl>
                              <SelectTrigger><SelectValue placeholder="选择链接打开方式" /></SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="_blank">新窗口打开 (_blank)</SelectItem>
                              <SelectItem value="_self">当前窗口打开 (_self)</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormDescription>
                            站点默认值：卡片、搜索、搜索面板与 spotlight 都跟随它。访客在偏好里手动设过则以个人偏好为准。
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="navigation.externalLinkRel"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>外链权重传递（SEO）</FormLabel>
                          <Select value={field.value} onValueChange={field.onChange}>
                            <FormControl>
                              <SelectTrigger><SelectValue placeholder="选择外链权重策略" /></SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="nofollow">不传递权重 (nofollow，推荐)</SelectItem>
                              <SelectItem value="dofollow">传递权重 (dofollow)</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormDescription>
                            控制收录站点外链是否向对方传递 SEO 权重，作用于首页卡片、分类页、站点详情、热门、合集与搜索结果。
                            默认 nofollow：上千条外链不再持续稀释本站权重；确认要导流/合作时再切 dofollow。
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {saveButton("navigation")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="footer">
            <Card>
              <CardHeader><CardTitle>页脚与备案</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    <FormField
                      control={form.control}
                      name="footer.text"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>页脚文案</FormLabel>
                          <FormControl><Textarea placeholder="例如：数据来源与版权声明、联系邮箱" className="resize-none" {...field} /></FormControl>
                          <FormDescription>纯文本渲染（不解析 HTML），出现在页脚版权行下方</FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="footer.icp"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>备案号</FormLabel>
                          <FormControl><Input placeholder="例如：京ICP备 2026000000号-1" {...field} /></FormControl>
                          <FormDescription>
                            渲染时自动链接到工信部备案查询页；只允许汉字/数字/字母与 -/() 分隔符，防止把这里变成外链注入点
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    {saveButton("footer")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="control">
            <Card>
              <CardHeader><CardTitle>公告与功能</CardTitle></CardHeader>
              <CardContent>
                <Form {...form}>
                  <div className="space-y-8">
                    <div className="space-y-4">
                      <p className="text-sm font-medium">全站公告</p>
                      <FormField
                        control={form.control}
                        name="announcement.enabled"
                        render={({ field }) => (
                          <FormItem className="flex items-center gap-2 space-y-0">
                            <FormControl>
                              <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                            </FormControl>
                            <FormLabel className="!mt-0">显示公告条</FormLabel>
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="announcement.text"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>公告文案</FormLabel>
                            <FormControl><Input placeholder="例如：本周新增短剧专区，去看看 →" {...field} /></FormControl>
                            <FormDescription>纯文本展示在全站顶部；开关打开但文案为空时前台不显示</FormDescription>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <div className="grid gap-4 sm:grid-cols-2">
                        <FormField
                          control={form.control}
                          name="announcement.linkUrl"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>公告链接（可选）</FormLabel>
                              <FormControl><Input placeholder="/videos 或 https://…" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="announcement.linkLabel"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>链接文字（可选）</FormLabel>
                              <FormControl><Input placeholder="查看详情" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="announcement.startAt"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>开始展示（可选，定时上线）</FormLabel>
                              <FormControl><Input type="datetime-local" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                        <FormField
                          control={form.control}
                          name="announcement.endAt"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel>结束展示（可选，定时下线）</FormLabel>
                              <FormControl><Input type="datetime-local" {...field} /></FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
                      </div>
                    </div>

                    <div className="space-y-3">
                      <p className="text-sm font-medium">功能开关</p>
                      <p className="text-xs text-muted-foreground">关掉的模块前台直接不渲染。用户个人的隐藏偏好在此之上叠加，不影响这里的全站设置。</p>
                      {FEATURE_KEYS.map((key) => (
                        <FormField
                          key={key}
                          control={form.control}
                          name={`features.${key}` as never}
                          render={({ field }) => (
                            <FormItem className="flex items-center gap-2 space-y-0">
                              <FormControl>
                                <Checkbox
                                  checked={field.value as boolean}
                                  onCheckedChange={(v) => field.onChange(v === true)}
                                />
                              </FormControl>
                              <FormLabel className="!mt-0">{FEATURE_LABELS[key]}</FormLabel>
                            </FormItem>
                          )}
                        />
                      ))}
                    </div>

                    <div className="space-y-3">
                      <p className="text-sm font-medium">首页板块顺序</p>
                      <p className="text-xs text-muted-foreground">用 ↑ ↓ 调整三块内容在首页的先后顺序（关掉的板块自动跳过）。</p>
                      <div className="space-y-2">
                        {(watchedValues.home?.order ?? [...HOME_SECTION_KEYS]).map((key, idx, arr) => (
                          <div key={key} className="flex items-center gap-2">
                            <span className="text-sm">{idx + 1}. {(Object.hasOwn(HOME_SECTION_LABELS, key) ? HOME_SECTION_LABELS[key as HomeSectionKey] : undefined) ?? key}</span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={idx === 0}
                              onClick={() => {
                                const next = [...arr]
                                ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                                form.setValue("home.order", next as HomeSectionKey[], { shouldDirty: true })
                              }}
                            >
                              上移
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={idx === arr.length - 1}
                              onClick={() => {
                                const next = [...arr]
                                ;[next[idx], next[idx + 1]] = [next[idx + 1], next[idx]]
                                form.setValue("home.order", next as HomeSectionKey[], { shouldDirty: true })
                              }}
                            >
                              下移
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>

                    {saveButton("control")}
                  </div>
                </Form>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
            <div>
              <CardTitle>已上传资源</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                清单直接来自中枢 KV 文档（最多显示 500 项）。已保存配置或当前表单引用的资源不可删除；先替换并保存，再清理旧图。
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" disabled={assetsLoading} onClick={() => void loadAssets()}>
              {assetsLoading ? "读取中…" : "刷新清单"}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {assetsError && <div role="alert" className="rounded-md border border-destructive/40 p-3 text-xs text-destructive-text">{assetsError}</div>}
            {!assetsLoading && !assetsError && assets.length === 0 && (
              <p className="text-sm text-muted-foreground">还没有上传过品牌图片。</p>
            )}
            {assets.map((asset) => {
              const url = `/api/site/asset/${asset.name}`
              const references = assetReferences.filter(([, value]) => {
                try { return decodeURIComponent(new URL(value, "http://navhub.invalid").pathname) === url } catch { return false }
              }).map(([label]) => label)
              const persisted = asset.references
              const canDelete = loaded && !degraded && !assetsError && !assetsLoading && !saving && persisted.length === 0 && references.length === 0
              const confirming = pendingDelete === asset.path
              return (
                <div key={asset.path} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center">
                  <img src={url} alt="" className="h-12 w-12 shrink-0 rounded bg-muted object-contain" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="break-all text-sm font-medium">{asset.name}</div>
                    <div className="text-xs text-muted-foreground">
                      存储文档 {Math.max(1, Math.round(asset.bytes / 1024))} KB · {asset.mime || "历史资源"}
                      {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ""}
                      {` · 更新于 ${formatZhDate(asset.updatedAt)}`}
                    </div>
                    <div className={persisted.length || references.length ? "text-xs text-emerald-700 dark:text-emerald-400" : "text-xs text-amber-700 dark:text-amber-400"}>
                      {persisted.length > 0 && <div>已保存配置引用：{persisted.join("、")}</div>}
                      {references.length > 0 && <div>当前表单引用：{references.join("、")}</div>}
                      {persisted.length === 0 && references.length === 0 && "未发现品牌设置引用；删除时服务端会再次核验"}
                    </div>
                  </div>
                  {canDelete && (
                    confirming ? (
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={deletingAsset !== null}
                          onClick={() => void removeAsset(asset.path)}
                        >
                          {deletingAsset === asset.path ? "删除中…" : "确认永久删除"}
                        </Button>
                        <Button type="button" variant="ghost" size="sm" disabled={deletingAsset !== null} onClick={() => setPendingDelete(null)}>
                          取消
                        </Button>
                      </div>
                    ) : (
                      <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setPendingDelete(asset.path)}>
                        清理孤儿
                      </Button>
                    )
                  )}
                </div>
              )
            })}
          </CardContent>
        </Card>
      </div>
    </>
  )
}
