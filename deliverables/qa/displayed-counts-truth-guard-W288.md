# W288 · 展示数字「==实算」守卫

> 新增 `apps/web-overlay/test/displayed-counts-truth.test.ts`（镜像到 `apps/web/test/`），未改被守卫页面、未 commit/push。
> 背景：12-02 三口径打架（HEAD 393 / 工作树 1635 在途 / sites 表 6312）证明展示数字会漂移。按总管裁定双口径显式化：**精选数=导航可达计数、收录数=sites 表计数**。

## 1. 实测口径（命令 + 数字）
```
node w288-facts.cjs（只读统计）
NAV_HEAD sites=393 cats=14          ← git show HEAD:navigation.json
NAV_WORKTREE sites=1635 cats=18     ← 工作树 navigation.json（在途 +1242）
SITES_ACTIVE=6040 SITES_ALL=6312    ← data/navhub.db 只读 node:sqlite
VIDEOS_JSON count=2265 cats=12      ← videos.json 实算
README:9/:11「325 个站点、245 个分类行、6,007 条视频」← 11-12 旧快照，已漂移
```
首页 `page.tsx:269-275` 的「收录 N 个精选网站」由 `descendantSiteCounts` **运行时实算**；similar-hub `:292` 的「覆盖全库 N 个」由 API `totalActiveSites` 驱动（取不到才回落 `4,800+` 占位）。二者展示天然==实算，守卫锁「读取机制」而非静态常量。

## 2. 守卫设计（非伪守卫，照 seo-index-loop「从源码解析、不复制常量」）
- **硬断言 1**：首页 description 必须走 `descendantSiteCounts(categories, rawCounts)` 且文案用 `收录 ${totalSites} 个精选网站`；similar-hub 必须 `totalActiveSites.toLocaleString('zh-CN')`；并反向断言 `not.toMatch(/收录 \d{3,} 个精选网站/)`（禁止硬编码数字进文案）。改坏读取机制必红。
- **硬断言 2**：两个事实源都能实算 >0（导航递归计数、sites 表只读计数）；**不要求两口径相等**——「可实算」才是不变量，「相等」不是。
- **it.todo ×2（待 W286 对齐，标注时点 HEAD=95009e42）**：README 站点数 == 导航可达计数、README 视频数 == videos.json 实算。README 当前 325/6007 与实算不一致，按任务「守卫与 W286 不齐用待办断言标注时点、不硬绿」处理，未改 README、未伪造一致。

## 3. 验收证据
```
node scripts/generate-web-mirror.mjs -> MIRROR_EXIT=0（写入 3 文件）
npx vitest run apps/web/test/displayed-counts-truth.test.ts --reporter=verbose --no-color
Test Files  1 passed (1)
Tests  2 passed | 2 todo (4)      EXIT=0
```
**变异自检**（把 `收录 ${totalSites} 个精选网站` 正则加 `MUTATED` 后缀，overlay+mirror 两侧同时改）：
```
Test Files  1 failed (1) / Tests 1 failed | 1 passed | 2 todo (4)
FAIL > 精选数：two runtime 展示都从实算读取，不硬编码静态数字
两侧 SHA f9339ae5a… → f9339ae5a…  BYTE_IDENTICAL=true  RED_EXIT=1
```
```
node scripts/check-pseudo-guards.mjs
[pseudo-guard] 扫描 513 个文件：C1 候选 34（高危 18 / DOM顺序 10 / 待判 6），C2 0，C3 0
[pseudo-guard] OK 伪守卫棘轮未恶化   EXIT=0
node scripts/check-web-overlay.mjs
[check] OK：3456 个覆盖层文件与 apps/web 一致   EXIT=0
```
新守卫未产生 C1/C2/C3 命中（513 文件因本测试加入收集面）。

## 4. 与 W286 合跑状态
W286（内容侧改 README/元信息）**尚未落地**（`deliverables/` 下无 W286 产物、README mtime 仍 11-29），本轮按任务允许「标注待合跑」：两条 it.todo 即为 W286 落地后的对齐点。W286 合入后应把 README 数字改成实算并激活这两条断言，复跑贴统计行。

边界：只新增测试文件+镜像，未改页面源码、未放宽断言、未 commit/push；临时脚本已清。
