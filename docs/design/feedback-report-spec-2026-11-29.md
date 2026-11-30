# 「反馈失效」真上报 · 交互规范（W120）

> 设计师交付 · 2026-11-29 · 只读审查，未改任何业务文件
> 落点：`site-peek-dialog.tsx`（首页/导航卡片速览弹窗）「反馈失效」从静默本机标记改为真上报
> 契约事实源：`apps/web-overlay/src/lib/site-report.ts`、`site-detail-view.tsx:613-633`（详情页同款表单，可复用模式）

## 0. 一句话结论

推荐**方案①（点击原地展开内联轻量表单）**。detail 5 字硬下限在物理上否决方案②「一键即提交」：
点击瞬间用户尚未输入任何文字，方案②要么非法提交、要么用预填假详情凑字数——后者必然产生模板垃圾，
且违背现状注释已确立的诚实口径（site-peek-dialog.tsx:263-265）。

## 1. 方案对比

| | ① 点击原地展开内联表单（推荐） | ② 点击即提交 + 二次确认补详情 |
|---|---|---|
| 操作步数 | 点按钮(1)→选类型(1，预选可跳过)→填 detail(1)→提交(1) = 2–4 步 | 3 步，首次点击「提交」时 detail 为空 |
| detail 来源 | 用户自填；placeholder 给示例**不写入 value**，初始 `''` | 只能预填 value（如「用户反馈该站点失效」9 字）凑下限 |
| 模板垃圾 | 无——示例不进 value，不填满 5 字提交按钮 disabled | 必然产生——预填值被原样提交，后台收到大量同文假详情 |
| 失败回退 | 表单不关、输入全留、原地报错（复用 site-detail-view.tsx:612-633 已验证模式） | 已提交不可撤回；确认面板关掉需重走 |
| 心智贴合 | 渐进披露：默认只看到按钮，点开才见表单，不打断「快速看一眼」 | 首次点击承诺「提交」却弹面板，二次违背预期 |

**裁决依据（硬约束）**：`validateSiteReportInput` 强制 `detail.trim()` 长度 5–2000（site-report.ts:44-45, 51-54）。
保留「一键」心理成本的方式：点击一次即进入反馈、类型预选 `dead-link`、焦点直接落 textarea——
不是「一键提交」。

落地位置：`site-peek-dialog.tsx:260-273`（handleReportBroken 改为展开动作）、`:946-965`（按钮与内联表单切换）、`:101-105`（hasReportedBroken 持久化改为存服务端返回的 `id`）。

## 2. 状态机（8 态）

| 态 | 触发 | UI 表现 | 出口 |
|---|---|---|---|
| disabled | 无 `item.id`，或已报过 | 按钮 `disabled` + 旁挂可见解释（DESIGN-SYSTEM.md §2「disabled 须给解释」，禁只灰化） | 无 siteId 无出口；已报过→只读态 |
| collapsed | 默认 | 按钮 `反馈失效`，`min-h-11`（:959 现状保留 44px） | Enter/Space/点击 → expanded |
| expanded（填写中） | 点按钮 | 内联表单在按钮原位展开（**不新开 Dialog**）；kind 默认勾 `dead-link`；焦点移 textarea；提交按钮在 `detail.trim().length < 5` 时 disabled + 实时「还差 N 字」 | Esc/取消 → collapsed；≥5 字 → 可提交 |
| submitting | 点提交 | 按钮文字 `提交中…`，`disabled` + `aria-busy="true"` + spinner；其余字段禁改但**不清空** | 服务端返回 → success/error/rate-limited |
| success | `reportSiteIssue` resolve | 表单收起，按钮换只读徽章；toast `已提交，谢谢` | 落本机持久态 → reported |
| error（通用失败） | `!res.ok` 或 helper 抛错（site-report.ts:85-87） | `role="alert"` 原地红字；**表单不关、输入全留** | 点提交重试 |
| rate-limited（429） | `res.status===429`（site-report.ts:82-84） | 独立文案 `提交太频繁，请稍后再试`；表单与输入保留 + `稍后重试` 链接按钮 | 手动重试；倒计时需改 helper 读 Retry-After（现未读） |
| reported（已报过） | 本机存有上报 `id`，或刷新读回 | 按钮位显示 `已反馈过此问题`，非按钮，title 说明平台复核中 | 无（防重复上报） |

### 成功态持久判据：本机 vs 服务端（代价说清）

- `SiteReportResult` 仅 `{ok, id?}`（site-report.ts:39-42），服务端**不返回**「已报过」状态、无幂等键。
- 短期（零契约改动）：沿用本机 key `navhub:reported-broken:{id}`（:103），改存 `{id, at}`——`id` 来自服务端真实响应，只有真成功才写；刷新读回进 reported。代价：换设备/清缓存会重报，靠后台按 site+内容聚合去重。
- 长期（需架构师/后端裁决，本轮只读不动）：后台加 `GET /api/sites/:id/reports/mine` 或 create 响应加 `alreadyReported`；代价是扩公共契约 + 前端 async 初始化（首屏多一跳）。**不得用本机判据冒充服务端判重**——这正是现状 `已收到失效反馈` 被禁的原因。
- 待裁决契约项：`SiteReportSource` 只有 `'site-detail' | 'search'`（site-report.ts:29），无 peek 档。短期复用 `'site-detail'`（零改动）；后台要区分来源需加 `'site-peek'`，属契约变更，须架构师确认。

## 3. 文案规范（中文原文）

**按钮 collapsed**
- 文字：`反馈失效`
- title：`向平台提交这条站点的失效反馈（需简单说明，约 10 秒）`
- aria-label：`反馈失效，打开上报表单`

**内联表单**
- 标题：`反馈这条站点有问题`
- 说明：`告诉我们具体哪里不对，人工复核后修正。上报只进复核队列，不会立刻改数据。`（复用 site-detail-view.tsx:887）
- 类型 legend：`问题类型（可多选）`；标签严格复用 `SITE_REPORT_KIND_LABELS`（site-report.ts:21-27）；默认勾 `dead-link`
- detail label：`具体情况`；placeholder：`请具体说明哪里不对（至少 5 字），比如：点开是 404 / 描述里的功能已下线…`
- 计数：`{n}/2000 字`；n<5 追加 `（还差 {5−n} 字）`，`aria-live="polite"`
- 提交：`提交反馈` / disabled `还差 {5−n} 字` / submitting `提交中…`；取消：`取消`

**toast / 错误（复用 helper 原文，不自造）**
- 成功 toast：`已提交，谢谢` ／ `我们已收到反馈，人工复核后会修正这条站点的数据。`
- 空 kinds：`请至少选择一种问题类型`（site-report.ts:50）
- detail 不足：`请填写 5–2000 字的具体情况`（:52-54）
- 429：`提交太频繁，请稍后再试`（:83）
- 通用失败：`提交失败，请稍后再试`（:86）

**禁用文案（明令禁止，替换现状命中）**：`已在本机标记该站点异常`（:270）、`已收到失效反馈`（:952）、`已记录`、`系统已记录，正在调取备用镜像`——均未真实上报。

## 4. 触屏验收判据（可判定）

1. **最小点击区**：collapsed 按钮保持 `min-h-11`（44px，:959）。内联表单 5 个类型 label、取消、提交各自 ≥44px——注意 `size="sm"` = h-8/32px（button.tsx:26）**不够**，需 `min-h-11` 类覆盖或 `::after -inset` 扩区；相邻 checkbox 间距 ≥8px 防重叠误触。
2. **无 hover 依赖**：表单由 click/Enter 展开，不靠 hover 发现；判据 `getComputedStyle(btn).opacity === '1'` 在未派发任何 pointer 事件时成立。
3. **focus-visible**：全局焦点环（DESIGN-SYSTEM.md:71），禁 `outline-none` 裸奔；展开后焦点落 textarea，Esc 收起并归还按钮。
4. **键盘路径**：Tab→按钮→Enter 展开→焦点 textarea→Tab：类型复选→联系方式（若保留）→取消→提交→Esc 回 collapsed。
5. **取证**：
   ```bash
   pnpm mirror:web && node scripts/check-web-overlay.mjs   # overlay 测试是事实源，先镜像
   node node_modules/vitest/vitest.mjs run apps/web/test/peek-action-parity.test.ts
   ```
   按 peek-action-parity.test.ts:18-23 的 `overlaySource()` 口径新增断言：`dialog` 源码含 `reportSiteIssue`、`source: 'site-detail'`、`min-h-11`、`role="alert"`、写本机标记前校验 `data.ok`，且**不含**禁用文案串。
   DOM 实测（≥640px + hasTouch + `hover:none` 设备模式，**不用 375 手机档**——按钮在弹窗内任何宽度都在）：
   ```js
   const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('反馈失效'));
   const r = btn.getBoundingClientRect();
   ({ w: r.width, h: r.height, opacity: getComputedStyle(btn).opacity });
   // 判据：w>=44 && h>=44 && opacity==='1'
   ```
   两态截图存 `.workbuddy/ui-review/`：`collapsed 未 hover` 与 `expanded 表单全控件可见`，禁只交文字结论。

## 5. 证据清单（本轮只读取证）

- site-report.ts:29（source 枚举无 peek）、:39-42（返回体仅 ok/id）、:44-45（5–2000 下限）、:48-57（validate 原文）、:59-88（reportSiteIssue，429 抛固定文案未读 Retry-After）
- site-peek-dialog.tsx:101-105（本机标记初始化）、:260-273（静默标记现状+诚实注释）、:946-965（按钮与「已收到失效反馈」态、title 承诺）、:959（min-h-11 现状）
- site-detail-view.tsx:613-633（submitReport：失败不关表单、成功才 toast+关）、:882-962（同款表单结构：fieldset/legend/textarea/role=alert/DialogFooter）
- button.tsx:25-28（size sm=h-8，44px 需覆盖）
- peek-action-parity.test.ts:18-23（overlaySource 口径）、:29-54（既有断言范围）
- DESIGN-SYSTEM.md:61-71（§2 状态矩阵：disabled 须解释、focus-visible 全局环）

**未实测声明**：本轮为只读源码+契约审查，未起浏览器、未跑测试；§4 判据是给前端/QA 的执行口径，非已验收结论。
