# DIY Bento 工作台 · 三项整改复核（44px / 高对比 / 单 tab stop）

> 复核人：设计师（体验设计）｜日期：2026-11-27 23:0x
> 被测实例：`http://localhost:3000/`（dev，HTTP 200，`/api/health` 200）
> 复核方式：**真实浏览器实测**（ego-browser + CDP device metrics）+ 源码比对。
> 上一轮结论见 `deliverables/navhub-upgrade-2026-11-01/diy-bento-a11y-review-2026-11-27.md`（B1/B2/B3）。

## 0. 总判定

| 项 | 前端是否已做 | 实测结论 | 判定 |
|---|---|---|---|
| **高对比模式** | 是（`globals.css:572-574`） | bento 的 `bg-card/85`、`bg-card/80` 在 `[data-high-contrast="on"]` 下**实测被归一为不透明白** | ✅ **通过** |
| **单 tab stop（站点卡）** | 是 | 70 张卡片**每张恰好 1 个 tabbable**（1.00/卡）；`→` 键进入操作区实测成功 | ✅ **通过** |
| **44px 触控目标** | **否** | 移动宽度下画布内 **55 个按钮有 37 个 < 44px**（最小 20×20） | ❌ **未通过** |

**总判定：3 项中 2 项通过，1 项（44px）未做。** B1（卡片 alpha）与 B2（文件夹 hover-only）不在本次三项范围内，且本轮实测补充了 B1 的关键修正，见 §4。

---

## 1. ✅ 高对比模式：通过（有实测证据）

**实测脚本**（同一次页面会话内，临时挂载探针 div 再读 computed style）：

```
normal : bg-card/85 → oklab(… / 0.85)      bg-card/80 → oklab(… / 0.80)
hc=on  : bg-card/85 → rgb(255, 255, 255)   bg-card/80 → rgb(255, 255, 255)
```

**机制证据**：`apps/web-overlay/src/styles/globals.css:572-574`

```css
[data-high-contrast="on"] [class*="bg-card/"] {
  background-color: hsl(var(--card));
}
```

子串选择器 `[class*="bg-card/"]` 命中了 bento 所有半透明卡面，这是它能覆盖 bento 的原因。
同时 `:584-587` 的 `[class*="backdrop-blur"]` 把毛玻璃也一并关掉，卡片内文字回到 token 标称值。

**结论**：高对比模式对 bento **真实生效**，不是只覆盖 `.nav-card-deferred`。
上一轮 B1 里「alpha 破 0.88」的问题在**高对比开关打开时不存在**——它只在普通模式下存在（见 §4）。

---

## 2. ✅ 单 tab stop（站点卡）：通过（有实测证据）

编辑态（`data-diy-editing="true"`、`data-bento-canvas="rgl"`）实测：

| 指标 | 实测值 |
|---|---|
| 画布内站点卡数量 | 70 |
| 每卡 tabbable 数 | **1.00**（全部 70 张均为 1） |
| 卡片内 `[data-card-action]` 元素 | 2 个，**均 `tabIndex={-1}`** |
| 卡片容器 `tabIndex` | `-1` |
| 画布内 tab stop 总数 | 125 |

**键盘漫游实测**（真实派发 `ArrowRight`）：

```
焦点起点：A（访问 Google Gemini），inCard = true
派发 ArrowRight 后：activeElement = A.inline-flex.text-[10px]…（标签链接），tabIndex = -1，stillInCard = true
```

即：**Tab 停在卡片上 → `→` 进入卡内操作区 → 卡内所有控件逐级 `tabIndex=-1` 不占 Tab 序列**。
这是正确的 WAI-ARIA 复合控件模型，不是「靠 CSS 藏起来的假单点」。

**源码证据**：`navigation-card.tsx:395`（拖拽手柄 `tabIndex={-1}`）、`:1165`/`:1177` 等卡内动作同款；
`navigation-content.tsx:1758-1761` 提供 `aria-describedby` 的键盘模型说明。

**唯一保留意见**：编辑态下**区块级**控件未收敛——`reg-ai-tools` 单区块 43 个 tab stop，
其中区块壳 8 个（收起/排序/复制/筛选/检查器/隐藏/生态/查看）+ 每分组 7 个（拖动/置顶/上移/下移/隐藏/调尺寸/加站点）。
18 个分类 × 7 ≈ 126 个分组级 tab stop。这属于「编辑态高频操作」的合理曝光，但**建议**：
进入编辑态后把分组级操作收进「更多」菜单，或按分组做 roving。**非阻断**，记为改进项。

---

## 3. ❌ 44px 触控目标：未做（实测未通过）

### 3.1 实测数据（移动宽度，编辑态）

```
视口 innerWidth = 500px（CDP 覆盖到 375/360 被浏览器下限钳制，无法压更低——见 §5 局限）
data-bento-bp = sm，data-bento-cols = 4，canvas 宽 466px
画布内 button：55 个，其中 37 个（67%）最小边 < 44px
```

按控件类型去重后的实测尺寸：

| 控件 | 实测 w×h | 位置证据 |
|---|---|---|
| 收起分类 | **28×28** | `aria-label="收起「AI 工具」"` |
| 复制分类直达链接 | **28×28** | `aria-label="复制「AI 工具」分类的直达链接"` |
| 分类内快速筛选 | **26×28** | `aria-label="在「AI 工具」内快速筛选"` |
| 分类内排序方式 | 101×**23** | `aria-label="分类内排序方式：自适应热度…"` |
| 区块检查器 | 52×**28** | `data-testid="bento-inspect-reg-ai-tools"` |
| 隐藏分类 | **28×28** | `data-testid="bento-hide-reg-ai-tools"` |
| 分类拖拽手柄 | **32×32** | `aria-label="拖动排序分类：对话助手…"` |
| 分组拖拽/置顶/上移/下移/隐藏/调尺寸/加站点 | 约 **28×28** | 分组工具条，7 个/组 |
| 选中站点 | **20×20** | `aria-label="选中站点：Google Gemini"` |
| 卡片布局徽章 1×1 / 2×1 / 2×2 | 29×**20** | `aria-label="1×1"` 等 |
| 更多操作 | **24×24** | `aria-label="更多操作：Google Gemini"` |
| 区块 resize-se | **24×24** | `data-testid="block-resize-se"`（桌面实测） |

### 3.2 为什么全局 44px 规则没兜住

`globals.css:1017-1038` 确实有一条移动端 44px 兜底：

```css
@media (max-width: 639px), (pointer: coarse), (any-pointer: coarse) {
  .market-touch button, … , [role='dialog'] button, … { min-height: 2.75rem; min-width: 2.75rem; }
}
```

**它的作用域只有两类**：`.market-touch`（市场/后台/mobile-nav）与 `[role='dialog']`（Radix 弹窗内）。
**bento 画布不在任何一类里**——实测确认：

```
bento 首个 button.closest('.market-touch') === null
页面上 .market-touch 元素只有 1 个：mobile-nav 底部导航条
```

所以 bento 的全部编辑控件走的是自己的 `h-6/h-7/w-6/w-7`，**完全绕过兜底**。

> 反证：`bento-folder-card` 的展开浮层带 `role="dialog"`（:188），**它内部的按钮会拿到 44px**。
> 这说明兜底规则本身是有效的——缺的是把画布类控件也纳进作用域。

### 3.3 修复建议（前端落地，设计师不出手改业务组件）

两条路线，推荐 A：

**A. 最小侵入：给编辑态画布注册一个作用域类**
在 `bento-workspace-canvas.tsx:386-404` 的容器上加 `data-diy-touch-scope="true"`，
并扩展 `globals.css:1017` 的媒体查询选择器名单：

```css
@media (max-width: 639px), (pointer: coarse), (any-pointer: coarse) {
  /* … 现有 .market-touch / [role=dialog] … */
  [data-diy-touch-scope="true"] button,
  [data-diy-touch-scope="true"] [role='button'],
  [data-diy-touch-scope="true"] a[href] {
    min-height: 2.75rem;
    min-width: 2.75rem;
  }
}
```

注意：`min-*` 不改 width/height，桌面鼠标视觉不变（与现有 K8 口径一致）。
风险：`h-6 w-6` 的圆角胶囊会被撑成 44px，需同步把 `rounded-full` 容器间隙从 `gap-0.5` 调到 `gap-1`，
并确认分组工具条 7 个按钮 ×44px ≈ 308px + 间距，在 466px 画布内**放得下**（实测余量够）。

**B. 局部扩展热区（不改视觉）**
保持 `h-6 w-6` 外观，用 `::after` 负 inset 扩到 44×44：

```tsx
// bento-folder-card.tsx:119 / :129 等
className="… after:absolute after:-inset-[10px] after:content-['']"
```

优点：视觉零变化；缺点：**相邻按钮热区会重叠**（分组工具条按钮间距仅 2–4px），
在 `pointer: coarse` 下会误触。**因此工具条不建议用 B，卡片角落的单按钮可用 B。**

**分档建议**：卡片角落单按钮（文件夹胶囊、更多操作）用 B；分组工具条用 A。

### 3.4 验收方法

```js
// 在移动视口 + pointer:coarse 下执行
const c = document.querySelector('[data-bento-canvas]');
const bad = [...c.querySelectorAll('button,a[href],[role=button]')]
  .filter(b => b.getBoundingClientRect().width > 0)
  .filter(b => { const r = b.getBoundingClientRect(); return r.width < 44 || r.height < 44; });
console.log(bad.length, bad.slice(0,5).map(b => b.getAttribute('aria-label')));
// 期望 bad.length === 0（或仅剩有白名单理由的项）
```

---

## 4. 上一轮 B1 的关键修正（重要，请前端注意）

上一轮我说 `bg-card/85` 破了 0.88 下限。本轮实测**修正为更精确的结论**：

```
nav-card-deferred + bg-card/85  →  rgba(255, 255, 255, 0.88)   ← 被兜底，达标
bg-card/85（无 nav-card-deferred） →  oklab(… / 0.85)            ← 未兜底，破线
bg-card/80（无 nav-card-deferred） →  oklab(… / 0.80)            ← 未兜底，更差
```

**`globals.css:972-974` 的兜底靠 `.nav-card-deferred` 这个类名挂载**：

```css
.nav-card-deferred { background-color: hsl(var(--card) / var(--card-alpha, 0.88)); }
```

而 **bento 的两个组件没有这个类**：

| 文件:行 | 类名 | 是否带 `nav-card-deferred` | 实测 alpha |
|---|---|---|---|
| `bento-block-widgets.tsx:76` | `bg-card/85` | ❌ 否 | **0.85** |
| `bento-folder-card.tsx:84` | `bg-card/85` | ❌ 否 | **0.85** |
| `bento-folder-card.tsx:263` | `bg-card/80` | ❌ 否 | **0.80** |

**这意味着 B1 依然成立，且覆盖面比上一轮说的更明确**：不是「写了 /85 就破线」，
而是「**没挂 `.nav-card-deferred` 的半透明卡面才破线**」。

**本轮无法给出 B1 的现场截图**：当前默认布局 13 个区块**全部是 `type=category`**，
`folderCards = 0`、widget 壳（search/dock/hotlist）未渲染。B1 是**代码级确认 + 类名级实测**，
不是页面级截图证据。要出实拍需先往布局里加一个文件夹卡或 widget 区块。

**修复建议**（二选一，推荐前者）：
1. 给 `UnifiedWidgetChrome` 的 `<section>` 与 `BentoFolderCard` 的 `<article>` **补 `nav-card-deferred` 类**
   → 自动继承 `--card-alpha` 与高对比兜底，一处改动两个模式同时受益；
2. 或把 `bg-card/85` → `bg-card`（无 alpha）、`bg-card/80` → `bg-card`。

---

## 5. 本轮实测的局限（必须如实说明）

1. **窄屏未真正压到 <360px**：`Emulation.setDeviceMetricsOverride` 设 375 / 360 后，
   `innerWidth` 始终读作 **500**，`documentElement.clientWidth = 490`。
   说明浏览器窗口有最小宽度下限，CDP 覆盖被钳制。因此本节所有「移动」数据
   **实际是 500px CSS 像素下的测量**，`data-bento-bp=sm`、`4 列`、`canvas 466px` 成立，
   但 **<360px 档没有实测**——iOS/Android 真机需补测。
2. **`pointer: coarse` 未真实触发**：实测 `matchMedia('(pointer: coarse)')` 与
   `(any-pointer: coarse)` 均为 **false**（CDP 的 touch emulation 不改 pointer 媒体特性）。
   所以「44px 兜底未命中」的结论来自**源码作用域分析 + `closest('.market-touch')===null`**，
   不是 coarse 媒体查询下的实测渲染。这一点请前端用真机或 DevTools 设备模式复核。
3. **横向溢出为 0**：500px 下 `scrollWidth 490 = clientWidth 490`，无横向滚动。
4. **对比度实测**：卡片标题 `rgb(9,9,11)` 对 `rgba(255,255,255,0.9)` = **19.9:1**；
   描述 `rgb(98,98,106)`（= `--muted-foreground` #62626A）对同底 ≈ **6.05:1**，均达 AA。
5. 截图证据：
   - `deliverables/evidence/bento-mobile-375-2026-11-27.png`（500px 视口，编辑态首屏）
   - `deliverables/evidence/bento-edit-desktop-2026-11-27.png`

---

## 6. 给前端的落地清单（按优先级）

- [ ] **P0** 44px：扩展 `globals.css:1017` 作用域覆盖画布（推荐路线 A），或对卡片角落单按钮用 `::after` 扩热区（路线 B）
- [ ] **P0** B1：给 `UnifiedWidgetChrome` / `BentoFolderCard` 补 `nav-card-deferred`，或去 alpha
- [ ] **P1** B2：`bento-folder-card.tsx:108` 胶囊在 `@media (hover:none)` 下强制可见
- [ ] **P2** 编辑态分组工具条 7 键收进「更多」，降低 tab 负担
- [ ] **P2** 可见文案 11px → 12px（`bento-folder-card.tsx:178`、`bento-block-widgets.tsx:287`）

> 我只改 `apps/web-overlay/src/styles/**` 与 `docs/design/**`；
> 上面全部是**改法 spec**，业务组件由前端落地。若需要我把 44px 那条规则直接写进 `globals.css`，
> 告诉我一声——那在我的写权限内，但会动公共 token 作用域，按铁律需先与架构师/总管对齐。
