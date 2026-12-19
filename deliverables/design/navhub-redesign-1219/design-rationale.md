# 山羊胡网 NavHub · 三页视觉重设计 — 设计说明

- 工单：W620（派单：山羊胡网总管）
- 站点：www.58q8.com（NavHub 导航栏）
- 范围：首页 / 分类页 / 详情页，共 **2 套方案 × 3 页 = 6 张 HTML**
- 目录：`deliverables/design/navhub-redesign-1219/`
- 约束：只写本交付目录，不碰源码与部署；HTML 为独立静态文件，浏览器直接打开即可对比。

---

## 一、现状（证据）

实读仓库源码确认：

- 页面结构：`apps/web-overlay/src/app/page.tsx`（首页）、`category/[slug]/page.tsx`（分类页）、`site/[id]/page.tsx`（详情页）。
- 样式：`apps/web-overlay/src/styles/globals.css`，基于 Tailwind v4，容器查询驱动。
- 品牌：站点名 **NavSphere / NavHub**，主色为靛蓝→紫渐变（`#5b5bd6 → #8b5cf6` 一族），中性色 slate。
- 已知债：首页 4.46MB HTML / 15,696 DOM / 37,913px 高度（首页过重），本方案不直接解决，但两套都做了首屏精简演示。

---

## 二、两套方案定位

| 维度 | 方案 A · 现代简约 | 方案 B · 信息密集 |
|---|---|---|
| 气质 | 克制、留白、大卡片、品牌渐变 | 紧凑、高密度、表格化、工具感 |
| 布局 | 左侧固定导航 + 毛玻璃顶栏 | 顶栏 + 左筛选栏 + 宽网格 |
| 卡片密度 | 首页 4 列大卡 / 分类 4 列中卡 | 分类 6 列小卡 / 详情表格 + 侧栏 |
| 主色 | 靛紫渐变（延续现有品牌） | 纯蓝 `#1f5eff`（工具感、克制渐变） |
| 圆角/阴影 | 大圆角 16px + 软阴影 | 小圆角 8-10px + 细边框、少阴影 |
| 信息展示 | 图标 + 名称 + 一句描述 | 图标 + 名称 + 描述 + 域名 + 热度 + 免费角标 |
| 适合 | 品牌升级、对外展示、移动端友好 | 重度用户、快速查找、桌面端效率 |

两方案都遵守：
- 真实 favicon 优先，无则 lucide 图标，**不用字母/首字母色块兜底**（HTML 演示中因无网，favicon 位用色块+字符占位，落地时替换为真实 favicon/lucide）。
- 对比度达到 WCAG AA（正文 #0f172a/#111318 对白底 ≥ 12:1，次要文字 #64748b/#6b7280 对白底 ≥ 4.6:1）。
- 触控热区 ≥ 44px 的主按钮与卡片；键盘可达（链接均为 `<a>`，focus-visible 默认）。
- 响应式：桌面为主，窄屏（375px）网格降为 2-3 列，侧栏折叠。

---

## 三、设计 Tokens（两方案共用骨架，色板分叉）

### 字体
- 字体族：`"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",-apple-system,"Segoe UI",Roboto,sans-serif`
- 字阶：标题 25/21/19px 800；正文 14-15px；次要 12-13px；数字 `font-variant-numeric:tabular-nums`。

### 方案 A Tokens
```
--bg:#f7f8fb; --surface:#fff; --ink:#0f172a; --ink-2:#334155; --muted:#64748b;
--line:#e6e9f0; --brand:#5b5bd6; --brand-2:#8b5cf6; --brand-soft:#eeeefc;
--ok:#10b981; --warn:#f59e0b; --radius:16px; --radius-sm:10px;
--shadow:0 1px 2px rgba(15,23,42,.04),0 8px 24px rgba(15,23,42,.05);
```
- 主色渐变：`linear-gradient(135deg,#5b5bd6,#8b5cf6)`
- 卡片 hover：`border-color:#c9c9f0; box-shadow:var(--shadow); transform:translateY(-1px)`

### 方案 B Tokens
```
--bg:#eef0f5; --surface:#fff; --ink:#111318; --ink-2:#3a4150; --muted:#6b7280;
--line:#dfe2ea; --brand:#1f5eff; --brand-soft:#e8f0ff;
--ok:#0fa968; --ok-soft:#e6f7ef; --warn:#d97706; --radius:10px;
```
- 主色：纯蓝 `#1f5eff`，渐变仅用于 favicon/小标识 `linear-gradient(135deg,#1f5eff,#00b4d8)`
- 卡片 hover：`border-color:#b9c6e8`，无位移，强调边框

### 间距
- 布局外边距 24-32px；卡片内边距 12-28px；网格 gap 8-14px（B 更密，A 更松）。

### 状态七态（落地实现时补齐）
- Default / Hover（如上）/ Active（主按钮 `filter:brightness(.95)`）/ Focus（`outline:2px solid var(--brand);outline-offset:2px`）/ Loading（按钮内 spinner，卡片骨架屏）/ Disabled（`opacity:.5;cursor:not-allowed`）/ Empty（插图 + 文案 + 主操作按钮）。

---

## 四、逐页说明

### 首页
- **方案 A**：左侧固定导航（logo + 8 个一级分类 + 侧脚统计）、毛玻璃顶栏（搜索 + Ctrl K）、核心统计条（收录数 / 分类数 / 日更）、目录带（横向滚动分类入口）、四列网格卡片（真实 favicon 位 + 名称 + 描述 + 域名标签）、影院专区横滑。首屏只放统计 + 前 12 卡，降低首屏 DOM。
- **方案 B**：顶栏（logo + 搜索 + 顶部导航：首页/分类/影院/收藏/投稿）、左筛选栏（一级分类带色块 + 计数、筛选开关：只看免费/国内直连/需注册/仅海外）、主区宽 6 列网格小卡（favicon 位 + 名称 + 描述 + 域名 + 热度数 + 免费角标）、底部分页。信息密度显著高于 A。

### 分类页
- **方案 A**：面包屑、分类头卡（大图标 + 标题 + 描述 + 右侧计数：收录/子分类/页数）、排序/筛选 pill 工具条、子分类标签带、四列中卡（favicon 位 + 名称 + 描述 + 域名标签）、底部分页点。
- **方案 B**：顶栏 + 左筛选栏（同首页筛选，sticky）、分类头条（标题 + 计数 + 排序 tab：全部/精选/最新/热度/A-Z）、子分类标签带、6 列小卡（带免费角标、热度数）、数字分页条（‹ 1 2 3 … 128 ›）。

### 详情页
- **方案 A**：面包屑、hero 卡（左：大 favicon 位 + 标题 + 在线健康徽章 + URL + 复制 + 描述 + 信息 chips + 主 CTA「访问原站」+ 次 CTA「查看平替方案」；右：浏览器框站点预览截图位）、关键信息 6 宫格（最近巡检/连续在线/收录于/用户收藏/语言/同类平替）、同类平替推荐 3 列卡。大留白、卡片式。
- **方案 B**：顶栏 + 面包屑、主区双栏（主列 + 300px 侧栏 sticky）。主列：hero 卡（大 favicon 位 + 标题 + 健康徽章 + URL + 复制/分享 + 描述 + 6 格 KV + CTA + 右侧浏览器框预览）、状态与巡检表（表格：最近巡检/连续在线/7 日可用率进度条/收录排名/同类平替/语言）、同类平替 2 列卡、使用备注编号列表。侧栏：快捷操作（访问/收藏/反馈）、所属分类表、相关标签。表格化 + 侧栏，信息密度最高。

---

## 五、证据与可核验

- 6 个 HTML 文件均落盘于本目录，可用浏览器直接打开逐页对比。
- 对比度、触控尺寸、键盘可达按上文 Tokens 量化给出，落地时由前端按 tokens 实现。
- 本说明不修改任何源码/部署；favicon 占位为演示用，落地必须替换为真实 favicon 或 lucide 图标（William 红线）。

## 六、交付清单

| 文件 | 页面 |
|---|---|
| plan-a/index.html | 方案 A · 首页 |
| plan-a/category.html | 方案 A · 分类页 |
| plan-a/detail.html | 方案 A · 详情页 |
| plan-b/index.html | 方案 B · 首页 |
| plan-b/category.html | 方案 B · 分类页 |
| plan-b/detail.html | 方案 B · 详情页 |
| design-rationale.md | 本说明 |
