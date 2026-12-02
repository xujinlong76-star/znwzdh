# 进化轮 2026-12-02 21:22 — W1：通义千问 href 漂移修复（实现）

> 只做本路任务。工作目录 `~/workspace/znwzdh-evolve-1202-2122-round`，分支 `fix/qianwen-href-2026-12-02`，
> 基线 origin/main `ca028e8e8`（2026-12-02 21:22 核实仍是 main 尖端）。已推远端，**未合 main、未开 PR**。
> 实施时间 2026-12-02 21:25–21:45 CST。核实依据：W4 笔记
> `~/workspace/goals/efficiency-goal-2/hidden_files/evolution-round-2026-12-02-2022-w4.md`。

## 一、结论先行

- 修复完成：通义千问（`nav-3a7b360cd001`）href 与 icon 已迁至 `https://www.qianwen.com`（及同域 favicon）。
- 3 个提交，3 个文件，+8/−3 行。定向测试 131/131 全绿，navsphere 与 core typecheck 均为 0 错。
- curl 复核：新 href 200、0 跳转、48,318 B、标题「千问-阿里 AI 助手」；旧 href 仍 301 到 `www.aliyun.com/benefit`。
- 图标：单元级已证实新 href+icon 解析到本地 `/brand-icons/qwen.svg`（见 §四）；未做真机/浏览器渲染复核（见 §六局限）。

## 二、重要前提修正（W4 笔记有一处与 main 尖端不符）

W4 称两份 `navigation.json`（web 与 web-overlay）“内容完全一致，改时须两处同改”。
**在 main 尖端 `ca028e8e8` 上不成立**，实测：

- `apps/web/src/navsphere/content/navigation.json` **不在 git 里**：根 `.gitignore` 有
  `apps/web/*`（仅白名单 next.config.js、package.json、UPSTREAM.md 与 5 个 NavHub 自研文件），
  `git ls-files apps/web/src/navsphere` 为空；`apps/web` 是 `node scripts/vendor-web.mjs`
  拉取的上游 NavSphere 底座生成物。W4 读到的 web 侧文件是 1922 轮克隆盘上的生成物
  （该克隆里 `git ls-files` 同为空、属被忽略文件），不是可提交内容。
- 本轮可提交的改动只有 **1 个**导航文件：`apps/web-overlay/src/navsphere/content/navigation.json`
  （它是全部脚本的事实源：`scripts/check-sparsity.mjs`、`check-tag-data.mjs`、`backfill-hub-id.mjs` 等
  均只读 overlay 这一份；`apps/web` 的测试与代码由 `pnpm mirror:web` 从 overlay 生成镜像）。
- 因此本轮 diff 只有 overlay 的 navigation.json；**没有第二份可提交的 web 文件**，
  不存在“漏改 web 侧”的问题。线上 :3000 的数据走中枢（:8787）快照，与本文件同源，
  待合入 main 后由既有同步链路带过去（本轮不碰 :3000/:8787、不碰部署克隆）。

## 三、改了什么（3 提交，+8/−3）

| 提交 | 文件 | 改动 |
|---|---|---|
| `d5f83f68abc549535c5bc3b51ba87fc71b3f5094` | `apps/web-overlay/src/navsphere/content/navigation.json:75,77` | href `https://qianwen.aliyun.com` → `https://www.qianwen.com`；icon `https://qianwen.aliyun.com/favicon.ico` → `https://www.qianwen.com/favicon.ico`。title/description/tags/enabled/分类位置均未动 |
| `fc72c4daa4a0c6595025efe51046b5dd2d571cf8` | `packages/core/src/pricing-overrides.json`（+5 行） | 新增 `"qianwen.com"` 键（freemium，证据与旧键相同）；旧键 `qianwen.aliyun.com` 保留做兼容。理由见 §五 |
| `2df8f65410cf058bf23d8d166097942c352c31ed` | `apps/web-overlay/test/site-favicon-iconbatch2a.test.ts:33` | 2a 图标表通义千问行 URL 改为 `https://www.qianwen.com`，期望 `/brand-icons/qwen.svg` 不变。该表表头已言明“18 站 href 按 navigation.json 逐个核对” |

提交纪律：每步单独提交，均用 `NAVHUB_SKIP_PRECOMMIT=1`，原因（定向测试与 typecheck 已在提交前跑过、全绿）
已写进各提交信息；只 `git add` 上述 3 个文件，未用 `git add -A`（仓库 AGENTS.md 要求）。
推送：`git -c http.version=TLSv1.2 push -u origin fix/qianwen-href-2026-12-02`，exit 0，
远端分支已建（3 提交与本地一致）。

## 四、测试与验证（数字均来自本次实跑）

### curl（Chrome UA，2026-12-02 21:2x）

| 地址 | 结果 |
|---|---|
| `https://www.qianwen.com` | **200、0 跳转、48,318 B**，`<title>千问-阿里 AI 助手</title>` |
| `https://qianwen.aliyun.com`（旧址对照） | **301**，`Location: https://www.aliyun.com/benefit`（漂移仍在，与 W4 一致） |

### 定向测试（vitest，`pnpm install --prefer-offline --ignore-scripts` 后跑，exit 0）

- `packages/core/test/pricing.test.ts`：**15/15**（含“导航 393 站全量推导：确定值 393、未标注 0”）。
- overlay 测试经 `pnpm mirror:web` 生成 `apps/web/test/**` 镜像后跑（根 vitest 不收录
  `apps/web-overlay/test/**`，执行面就是该镜像；镜像属 gitignore 生成物，不入提交）：
  `site-favicon-iconbatch2a` 21、`navigation-card-thumbnail` 26、`console-hygiene-guard` 7、
  `site-favicon-iconbatch-b2a` 19、`site-favicon-iconbatch-c12` 26、`docs-truth` 17，
  **合计 116/116**。总计 **131/131 全绿**。
- `pnpm check:overlay`：exit 0（2315 个覆盖层文件与 apps/web 一致）。

### typecheck

- `pnpm --filter navsphere exec tsc --noEmit`：exit 0，0 错（约 119s）。
- `pnpm --filter @navhub/core exec tsc --noEmit`：exit 0，0 错。

### 图标实际渲染（单元级，非真机）

- `site-favicon.tsx:151-153` 的 `LOCAL_LOGO_MAP` 早已有三键齐全：
  `qianwen.aliyun.com=qwens`、`qianwen.com=qwens`、`www.qianwen.com=qwens`，无需改动。
- `apps/web-overlay/public/brand-icons/qwen.svg` 落盘存在。
- 已通过的测试即为渲染路径证据：`navigation-card-thumbnail` 的 `qwenNew` 用例
  （新 href + 新 icon → `{ src: '/brand-icons/qwen.svg', kind: 'favicon' }`）、
  2a 表新 URL 行、`console-hygiene-guard` 新旧域名双断言均绿。
  结论：修复后卡片图标走本地 qwen.svg，不依赖远端 favicon（远端新 favicon 实测仍 404，W4 已记）。

## 五、逐项区分：更新了什么、刻意保留了什么

| 位置 | 处理 | 理由 |
|---|---|---|
| `site-favicon.tsx:151` `qianwen.aliyun.com=qwens` | **保留** | 旧域兼容映射；旧链接/书签仍能解析到本地标 |
| `site-favicon-iconbatch-b2a.test.ts:102` | **保留** | 直接断言上述兼容 map 键 |
| `console-hygiene-guard.test.ts:49-52` | **保留** | 用例名即“通义千问新旧域名……”；新旧双断言早已存在，均绿 |
| `navigation-card-thumbnail.test.ts:114-123` | **保留** | 测的是解析器行为（远端裸 favicon 不透传），旧域行是兼容回归守卫；`qwenNew` 行（121-127）早已覆盖新域。若把旧行也改成新域，会丢兼容覆盖并造出重复用例 |
| `site-favicon-iconbatch-c12.test.ts:232` 及注释 `:69` | **保留** | 测的是 `aliyun.com` 后缀键不串站（3 子域各有精确键）；改成新域会丢掉该精确键优先级的覆盖 |
| `site-favicon-iconbatch2a.test.ts:33` | **更新为新 URL** | 该表按 navigation.json 核对，代表线上条目；旧域兼容已由上三行另行守卫 |
| `packages/core/src/pricing-overrides.json:27` 旧键 | **保留**；新增 `qianwen.com` 键 | `pricingOverrideKey` 去 www. 前缀后新 href 的键是 `qianwen.com`。如实说明：**不加新键也不会让 pricing 测试变红**——已用 `/tmp/qwen-pricing-check.mts` 实测，无新键时该站仍经强信号规则判 freemium（`免费额度` 标签命中“免费+付费并存”）。加键的意义是保住“人工核实覆盖表（source=override，带证据）”的来源等级，不让已核实值退回标签推断；同时与 `pricing.test.ts:85` “覆盖表键与条目 href 一致”（Pixlr 先例）的口径对齐 |
| `scripts/poc-measure/fixtures/mru-20-records.json`、`adaptive-ranking-coldstart.test.ts` | **不动** | 只引用站 id `nav-3a7b360cd001` 与标题，无 href |
| `apps/api/test/seed-plugins.test.ts:532-570` | **不动** | 搜索包早已迁移（RETIRED 旧址 + 新址），与本次无关 |
| `apps/api/src/seed-data.json` | **不动** | 无通义千问条目（只有 Qwen 3 模型页），W4 已核实 |

## 六、局限（未达成的、如实登记）

1. **未做真机/浏览器渲染复核**：本子代理无浏览器操作能力；图标结论是单元级
   （`resolveSiteIcon`/`resolveSiteThumbnail` 对新 href+icon 的解析断言全绿）+ 本地 SVG 落盘存在。
   未跑 E2E（`scripts/e2e-local.mjs` :3200 端口对）——两行数据改动且图标路径已有定向测试覆盖，
   未启动 web/api 开发服务器；合入前如需端到端点卡片验证，需另起一轮跑 E2E。
2. **未跑全仓 tsc**：只跑了 `navsphere`（overlay）与 `@navhub/core` 两个包的 `tsc --noEmit`（均 0 错）；
   全仓 tsc 未跑。本轮只改 JSON 与一行测试 URL，无 TS 源码改动，影响面已由上述两项覆盖。
3. **apps/web 侧的导航文件无法随分支提交**（见 §二）：合入 main 后，线上 :3000 的实际生效
   依赖既有“main → :3000”同步与中枢快照链路，本轮未验证该链路（不碰守护服务）。
4. **阿里云 `www.aliyun.com → www.alibabacloud.com` 疑似漂移未动**：W4 列为候选、需另起一轮确认，
   不与本次混在一起。
