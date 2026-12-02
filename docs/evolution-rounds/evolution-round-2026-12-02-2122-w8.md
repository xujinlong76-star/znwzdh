# W8 独立复审笔记 — 2026-12-02 21:22 自主进化轮：W1 通义千问 href 修复

- 复审对象：W1 分支 `fix/qianwen-href-2026-12-02`，worktree `~/workspace/znwzdh-evolve-1202-2122-round`，基线 origin/main `ca028e8e8`（`test(api): make-drama 场景 dump flake 确定化 + CI 分诊归档`）。
- 复审人：W8（独立于 W1，只读复核 + 跑测试，未改 W1 任何文件；未碰 `znwzdh-evolve` / `znwzdh-deploy` / `:3000` / `:8787`；未合 main、未开 PR）。
- 复审时间线（UTC）：13:28 首次检查时 worktree 已建、分支正确，但 HEAD 仍为基线、无提交、远端分支不存在；13:33 复查仍无提交；13:38 复查见 3 个未提交修改；随后 W1 提交并推送；13:41–13:42 对已提交已推送状态完成全部复核。

## 复核结论：通过

## 1. diff 逐字复核（基线 `ca028e8e8` → HEAD，共 3 提交，8 行新增、3 行删除）

### 提交 1 — `d5f83f68a` fix(nav): 通义千问 href 由 qianwen.aliyun.com 迁至 www.qianwen.com
- 仅改 `apps/web-overlay/src/navsphere/content/navigation.json` 1 个文件，2 行：
  - `nav-3a7b360cd001` 的 `href`: `https://qianwen.aliyun.com` → `https://www.qianwen.com`
  - 同条目 `icon`: `https://qianwen.aliyun.com/favicon.ico` → `https://www.qianwen.com/favicon.ico`
- title（通义千问）、description（阿里旗下大模型，办公与代码辅助功能丰富。）、tags（免费额度/阿里/办公）、enabled、hubId 均未动。✓

### 提交 2 — `fc72c4daa` fix(pricing): 通义千问定价覆盖键跟随新 href（新增 qianwen.com）
- 仅改 `packages/core/src/pricing-overrides.json`，新增 5 行：新增键 `"qianwen.com"`（pricing `freemium`、title 通义千问、evidence 注明迁移原因与兼容说明）；旧键 `"qianwen.aliyun.com"` 原样保留。
- 必要性已独立核实：`packages/core/src/pricing.ts` 的 `pricingOverrideKey()` 会把 host 小写并去掉 `www.` 前缀，新 href `https://www.qianwen.com` 归一化后键正是 `qianwen.com`；若不新增该键，href 迁移后 freemium 覆盖将查不到（`lookupPricingOverride` 返回 null），此改动是修复的必要组成部分，不是范围外改动。
- 键顺序：该文件基线即非全序排列，新增键插在旧键之后不违反任何既有顺序规则。✓

### 提交 3 — `2df8f6541` test(overlay): 2a 图标表通义千问 URL 跟随新 href
- 仅改 `apps/web-overlay/test/site-favicon-iconbatch2a.test.ts` 1 行：CASES 中通义千问条目 url 由 `https://qianwen.aliyun.com` 改为 `https://www.qianwen.com`，expected 仍为 `/brand-icons/qwen.svg`。✓

### 作用域核查
- 3 个文件之外无任何改动：无 seed-data.json 变动（基线中 seed-data.json 本就不含该条目），无 title/description/tags/分类变动，无其它条目变动。
- “两个 navigation.json”：基线仅有 1 个被 git 跟踪的 navigation.json（`apps/web-overlay/src/navsphere/content/navigation.json`）；第 2 个是 gitignored 的生成镜像 `apps/web/src/navsphere/content/navigation.json`（`.gitignore:45` 的 `apps/web/src/*`），已与 overlay 版逐字节一致、新 href 已同步。✓
- `LOCAL_LOGO_MAP`（`site-favicon.tsx:151-153`）三键 `qianwen.aliyun.com` / `qianwen.com` / `www.qianwen.com` → `qwens` 全部保留，未被误删。✓

## 2. 远端 hash 对账：一致

- 本地 HEAD：`2df8f65410cf058bf23d8d166097942c352c31ed`
- 远端 `origin/fix/qianwen-href-2026-12-02`（`git ls-remote`，复核结束前两次核对结果相同）：`2df8f65410cf058bf23d8d166097942c352c31ed`
- 工作树干净（复核前后 `git status` 均 clean，测试运行未改动工作树）。✓

## 3. 独立测试结果：177/177 通过

在 W1 的 worktree 内只读跑 `vitest run`（根配置的 include 不含 `apps/web-overlay/test/**`，按仓库既定做法跑其 `apps/web/test/` 镜像；8 个镜像文件已逐个 diff 确认与 overlay 版一致，镜像内 2a 用例已含新 URL）。

| 文件 | 结果 |
|---|---|
| apps/web/test/site-favicon-iconbatch2a.test.ts | 21 通过 |
| apps/web/test/console-hygiene-guard.test.ts | 7 通过 |
| apps/web/test/navigation-card-thumbnail.test.ts | 26 通过 |
| apps/web/test/site-favicon-iconbatch-b2a.test.ts | 19 通过 |
| apps/web/test/site-favicon-iconbatch-c12.test.ts | 26 通过 |
| apps/web/test/adaptive-ranking-coldstart.test.ts | 10 通过 |
| apps/web/test/navigation-catalog-read.test.ts | 15 通过 |
| apps/web/test/data-management.test.ts | 21 通过 |
| packages/core/test/pricing.test.ts | 15 通过 |
| apps/web/test/docs-truth.test.ts（pricing-overrides 引用方） | 17 通过 |
| **合计** | **177 通过、0 失败** |

- 另跑 `node scripts/check-web-overlay.mjs`（纯校验）：OK，2315 个覆盖层文件与 apps/web 一致；“基线里有 6 条已不存在”是既有基线提示，与本次改动无关。
- 两个 JSON 文件均可正常解析（navigation.json、pricing-overrides.json）。

## 4. curl 复核（独立重跑）

- 新 href `https://www.qianwen.com`（不跟随跳转）：**200、0 跳转**、耗时 1.42s、48,322 字节，`<title>千问-阿里 AI 助手</title>`。✓
- 旧 href `https://qianwen.aliyun.com`：301（未确认最终落点，不影响结论）。

## 5. 测试 fixture 同步核查

- 断言旧 href 的测试均已甄别完毕，无遗漏：
  - 已更新：`site-favicon-iconbatch2a.test.ts:33`（唯一断言 navigation 新 href 的用例）。
  - 合理保留（均为以旧 URL 为输入的解析器/兼容用例，不代表 navigation.json 内容，MAP 旧键保留故仍成立，实测全绿）：
    - `console-hygiene-guard.test.ts:49`、`site-favicon-iconbatch-c12.test.ts:232`：`resolveSiteIcon('https://qianwen.aliyun.com', …)` → `/brand-icons/qwen.svg`；
    - `navigation-card-thumbnail.test.ts:114-116`：旧 href/旧 icon 构造的卡片用例，与 121-123 行新 href 用例成对存在；
    - `site-favicon-iconbatch-b2a.test.ts:102`：`LOCAL_LOGO_MAP['qianwen.aliyun.com']` 兼容断言，必须保留；
    - `site-favicon-iconbatch-c12.test.ts:69`：注释。
  - `adaptive-ranking-coldstart.test.ts:40` 与 `scripts/poc-measure/fixtures/mru-20-records.json` 仅引用 id/title，无 href 断言，无需改动。
- 全仓剩余 `qianwen.aliyun.com` 出现处（HEAD，`git grep`，不含 .md）：上述测试用例 + `site-favicon.tsx:151` MAP 键 + pricing 旧键及新键 evidence 中的迁移说明，全部为有意保留的兼容项。

## 6. 发现的问题清单

**未发现问题。**

### 非阻塞观察（不需返工，供 coordinator 知悉）
- 新 icon URL `https://www.qianwen.com/favicon.ico` 实测 **404**。但旧 icon URL `https://qianwen.aliyun.com/favicon.ico` 实测同样 404（0 字节、无跳转），即 W1 未引入回归——全站 icon 字段惯例就是 `{origin}/favicon.ico`；且运行时 `resolveSiteIcon` 对新旧域名均解析到本地 `/brand-icons/qwen.svg`（LOCAL_LOGO_MAP 三键齐全，相关测试全绿），站方真实图标在首页 `<link rel="shortcut icon">` 里指向 alicdn 域名。若要根治属于全站图标策略议题，超出本次 href 修复范围。
