# loader 裁剪契约 + W252 四条禁用守卫处置 · 双签评审（W253）

> 只读评审。未改源码/测试/契约正文/门禁阈值，未 commit/push。
> **取证时点**：2026-12-01 14:59–15:20（Asia/Shanghai）
> **基准**：裁剪提交 `64e682eb`；守卫现场以当前工作树为准
> **评审人**：架构师（第一签）；待总管第二签

## 0. 总判定

| # | 项 | 判定 | 一句话理由 |
|---|---|---|---|
| 1 | hubId 条件透传 | **有条件同意** | 方向对，但类型注释仍写「原样透传」与实现矛盾，且 `hubId ?? id` 约定**无任何执行点**（`.hubId` 读取 0 处），必须先钉进类型再改测试 |
| 2 | health 语义化 | **同意** | `site-health.ts:106` 的 `!health \|\| !health.lastCheckedAt → null` 是硬保证，语义断言不弱于字面量锁；但要**保留一条** source 级断言防「顺手删字段」 |
| 3 | 流程条款 | **同意**，落点见 §3 | 放 `AGENTS.md` + `docs/specs/` 契约条款，不放群记忆 |
| 4 | header-layout 两档 | **有条件同意** | 断言必须**保留「不顶出/可换行」语义**，只更新档位值；不得退化成纯字面量 |
| 5 | video probe URL | **同意**，且**发现比提案更多的一处脆弱**：`:265` 还锁 `return res.ok`，与实现 `body?.admin === true` 不符 |
| 6 | search-correction 墙钟 | **协商后修正：不必换判据** | 该测试**已有**确定性主判据 `stats.dpCalls <= 3000`（`:221`），墙钟按注释定位就是辅助；方案应是**删墙钟保留 dpCalls**，而不是另造新判据 |
| 7 | a11y 扫描 timeout | **同意「定点 timeout 预算」** | 缩面等于漏检；该测试 `:291-298` 是 `coldViolations` 全量扫描，正是价值所在 |

已修的 3 条（aria-label×2 + safeWindowOpen）不涉契约，本次不评。
## 1. hubId 条件透传 —— 有条件同意

**裁剪事实**（`git show 64e682eb -- apps/web-overlay/src/lib/data-loader.ts`，34+/24−）：
```ts
// 原实现（- 侧）
hubId: item.hubId,
// 新实现（+ 侧）
if (item.hubId && item.hubId !== item.id) processed.hubId = item.hubId
```

省 183KB 的动机成立（注释写明 hubId===id 的两份 36 位 UUID）。但**三处必须补齐**，否则这个契约是「文档说有、代码没钉」：

### 条件 1-1：类型注释与实现矛盾，必须先改

`apps/web-overlay/src/types/navigation.ts:234-238` 现在写的是：
```ts
/**
 * 中枢站点 id（03 §2.3 步骤 2）：情况一 hubId = id（W1 实测）。
 * processNavigationSubItem 原样透传；卡片健康徽标的映射键。
 */
hubId?: string
```
「**原样透传**」四个字与新实现直接冲突。这是本次评审最该拦的一条——同一份代码库里，注释说 A、代码做 B，下一个人只会照着注释以为 `out.hubId` 一定有值。

**要求**：改成与 `enabled`（同文件 `:227-232`）同款写法，并在注释里写死消费纪律：
```ts
/**
 * 中枢站点 id。**缺省即等于 `id`**（2026-12-01 首屏瘦身：hubId===id 时不再
 * 重复写一份 36 位 UUID，省 183KB）。所有消费方必须按 `item.hubId ?? item.id` 取，
 * 不得直接 `item.hubId` 用——它在最常见的情况下是 undefined。
 */
hubId?: string
```
这正是 `enabled` 已有的做法（`:230`「所有消费方都必须按 `!== false` 判定，不得写成 `if (item.enabled)`」）。同一个文件里已有正确范式，hubId 却漏了。

### 条件 1-2：`hubId ?? id` 目前**没有任何执行点**（这是边界问题的实质）

全仓核查（`grep '\.hubId' apps/web-overlay/src`，排除类型声明的 5 处命中）：
```
types/navigation.ts:182  hubId?: string          ← 类型
types/navigation.ts:238  hubId?: string          ← 类型
lib/data-loader.ts:67    ...`hubId ?? id`...     ← 注释
lib/data-loader.ts:91    ...`hubId ?? id` 取...  ← 注释
lib/data-loader.ts:92    if (item.hubId && ...)  ← 唯一的读入（生产者自己）
```
**`.hubId` 的消费读取是 0 处**。总管给的事实「无任何消费者」复核成立。

这带来一个必须说清的判断：**新契约目前是「零消费方的契约」**。好处是改动无风险；坏处是 `hubId ?? id` 这条约定没有任何代码在执行它——注释里写了，但编译器不管、测试也不管。

**要求**：本次改测试时**顺手加一条类型层或 helper 层的执行点**，最低成本是导出一个 `resolveHubId(item: NavigationSubItem): string { return item.hubId ?? item.id }`，并在注释里指定「需要 hubId 的地方一律用它」。**不强制本次就接消费方**（现在没有消费方，硬造一个就是过度设计），但要让约定有名字、有唯一入口。若总管认为现在加 helper 仍属过早，则退一步：**在类型注释里写明「本约定当前无消费方，首个消费方必须用 `?? id`」**，把这个事实显式记录，避免未来的人以为 hubId 一直有值。

### 条件 1-3：提案对现状测试的描述有误，改动比提案写的更多

提案说「两条期望从『原样透传』改为『相同时省略、不同时透传』」。实际读 `apps/web-overlay/test/data-loader-hub-id.test.ts`：
```ts
:16  it("hubId 原样透传（12 位与 16 位 id 同款）", () => {
:18    id:    "nav-da02af4f6414",
:22    hubId: "nav-da02af4f6414",   // ← 与 id 完全相同
:24    expect(out12.hubId).toBe("nav-da02af4f6414");  // ← 新契约下应为 undefined
```
所谓「12 位与 16 位」是 **id 的两种长度**，不是「id 与 hubId 不同」。两条用例都是 `id === hubId`，按新契约**必定变红**（`toBe(undefined)`）。

同一文件里还有 **`:59`** 一处，提案完全没提：
```ts
:53    hubId: "nav-bbbbbbbbbbbb",   // 与 :49 的 id 相同
:59    expect(out.hubId).toBe("nav-bbbbbbbbbbbb");   // ← 也会红
```
**所以是 3 处期望要改，不是 2 处。** 漏了 `:59` 会导致改完仍红，然后有人会去「修」实现而不是修断言。

### ③ hubId!==id 正例的断言设计（答复评审要求）

提案说「现分支零覆盖」——复核成立，`:92` 的 `!==` 分支确实没有任何用例走到。补测断言建议：
```ts
it("hubId 与 id 不同时透传（分片场景，当前真实数据不出现）", () => {
  const out = processNavigationSubItem({
    id: "nav-111111111111",
    hubId: "nav-222222222222",   // 刻意不同
    title: "分片站", href: "https://example.com/", enabled: true,
  });
  expect(out.hubId).toBe("nav-222222222222");
  // 同时钉住「缺省时按 ?? id 取」的语义，防止未来消费方写错
  expect(out.hubId ?? out.id).toBe("nav-222222222222");
});
```
**断言设计要点三条**（回答「怎么设计」）：
1. **必须双向钉**：既断言「相同时省略」（`toBeUndefined`），又断言「不同时透传」（`toBe(hubId)`）。只测省略会让 `hubId` 整段被删也绿。
2. **补一条 `?? id` 回退断言**：`expect(out.hubId ?? out.id).toBe(out.id)`（相同场景）——这条才是限约的**语义**断言，前两条只是实现细节。
3. **不锁具体字段名**：不要写 `expect('hubId' in out).toBe(false)`，`in` 对 `undefined` 值和不存在键分不清；用 `toBeUndefined()`。

## 2. health 语义化 —— 同意（附一条保留要求）

### 硬保证复核成立

`apps/web-overlay/src/lib/site-health.ts:105-106`：
```ts
export function siteHealthState(health: SiteHealthInput | null | undefined): SiteHealthState | null {
  if (!health || !health.lastCheckedAt) return null
```
这是函数的**第一行**、无条件返回 `null`。所以 `lastCheckedAt` 为空（含 `undefined` / `null` / `0`）时，消费方拿到的状态与「health 不存在」完全一致。新实现 `if (item.health?.lastCheckedAt) processed.health = item.health` 与旧实现 `health: item.health?.lastCheckedAt ? item.health : undefined` **判定条件逐字相同**，只是「不写 undefined 键」vs「写 undefined 键」。

**结论：这是纯粹的序列化优化，不是语义变更。** 提案定性正确。

### 但现行守卫比提案说的更脆，需要区别对待两行

`apps/web-overlay/test/dead-link.test.ts:187-192`：
```ts
:189    expect(loader).toContain("health: item.health");        // ← 字面量锁，必红
:191    expect(types).toContain("health?: NavigationSubItem['health']");  // ← 这个仍成立
```
`:189` 确实过脆（它锁的是旧写法的字面量）。但 `:191` **不受影响**，提案没区分这两行，实施时别把 `:191` 一起删了。

### 「语义断言是否不弱于字面量锁」——我的答复：**不弱，但要补一条**

提案建议改成「`processed.health` 仅在 `lastCheckedAt` 存在时出现」。这个断言**比字面量锁强**，理由：字面量锁只能证明「写了这行代码」，语义断言能证明「行为正确」。举例——如果有人把实现改成 `if (item.health) processed.health = item.health`（去掉 lastCheckedAt 判定），字面量锁 `toContain("health: item.health")` **不会红**（子串仍匹配 `processed.health = item.health` 的一部分？实际不匹配，但改成 `processed.health = item.health` 后 `toContain("health: item.health")` 会失配而红——巧合地红）；而真正的语义断言会明确红。

**保留要求**：语义断言之外，**额外保留一条 source 级断言防「整段删掉」**。因为语义断言只测行为，如果有人把 health 透传整段删除，而测试数据恰好都没带 health，可能假绿。建议保留一条：
```ts
// 防止有人把 health 透传整段删掉：保留字段名出现，但不锁具体写法
expect(loader).toMatch(/health/);
```
这条弱于原字面量锁，但配合语义断言形成「行为 + 存在」双保险，且不会因为写法从三元改 if 而误杀。

### 提案措辞的一个小修正

提案说「dead-link.test.ts:189 锁字面量 `health: item.health` 过脆」。准确说：它锁的是 **`toContain` 子串**，不是 AST 级字面量。这类断言的失效模式是「**写法一变就红、行为坏了不一定红**」——正是本仓已确立的「伪守卫」判据之一。共识成立。

## 3. 流程条款放哪 —— 放 `AGENTS.md` + `docs/specs/`，不放群记忆

### 我的裁定

| 候选落点 | 裁定 | 理由 |
|---|---|---|
| 团队记忆（`bot_remember`） | **否决** | 记忆按 Bot 分片、会随会话轮换漂移，且新人 Bot 不读。这类**约束型规则**必须落在仓库里才有强制力 |
| `docs/specs/` 契约正文 | **采用（主）** | 这是「公共 loader 的字段集契约」，属契约文档天然领地；本仓已有 `docs/specs/SPEC-API契约冻结-*.md` 先例 |
| `AGENTS.md` | **采用（辅）** | 所有 Bot 每次会话都读，是唯一能覆盖「动手前」的落点 |
| 单独 ADR | **不单独立** | 它不是一个有取舍的架构决策，是纪律条款；立 ADR 会让编号通胀，且 ADR 是「决策记录」不是「检查清单」 |

### 建议条款文本（供总管抄）

**`AGENTS.md` 一句**（放在「工作方式」段）：
> 改公共 loader（`apps/web-overlay/src/lib/data-loader.ts`）的字段集时，**必须同批更新对应守卫测试**；裁剪字段还须在 `types/navigation.ts` 的字段注释里写明消费纪律（缺省语义 + 消费方必须怎么写）。守卫未更新视为未交付。

**`docs/specs/`** 建议新增或并入现有契约文件一节，写清三件事：
1. **字段集是契约**：`NavigationSubItem` 的每个可选字段都有缺省语义，不能只看类型是否 optional；
2. **缺省语义表**：`enabled` 缺省=`true`（消费写 `!== false`）、`hubId` 缺省=`id`（消费写 `?? id`）、`health` 缺省=无巡检（消费走 `siteHealthState` 统一判 null）；
3. **守卫义务**：任何裁剪必须附「相同时省略 + 不同时透传」双向断言，单侧断言视为未覆盖。

### 为什么这次的根因值得单独立条款

三条红的真因不是「裁剪做错了」——裁剪本身是对的、还省了 35% payload。真因是**裁剪改了契约却没有配套守卫**，即「实现变了，契约文档和守卫都没动」。这正好是我在 ADR-0008 立过的元规则（裁决变更先改源头再回写下游）的**代码侧镜像**：条款应该共用同一条精神，落点分开（ADR 管裁决，AGENTS 管动作）。

## 4. header-layout 两档 —— 有条件同意

### 现场（header-layout）

实现（`components/navigation-toolbar.tsx:311-312`）：
```
:311  ... gap-x-3 gap-y-0.5 py-0.5 sm:gap-y-1 sm:py-1 lg:h-14 ...
:312  flex flex-1 min-w-[200px] sm:min-w-[260px] max-w-[880px] items-center gap-1.5 ...
```
守卫（`test/header-layout-guard.test.ts`）：
```
:38   expect(src).toContain('flex flex-1 min-w-[260px] max-w-[880px] items-center gap-1.5')   ← 无 sm: 前缀，必红
:46   expect(src).toContain('gap-x-3 gap-y-1')                                                  ← 改 gap-y-0.5，必红
```

改动性质：**响应式断点细化**（窄屏 200px 起步、sm 起 260px；gap-y 同理），属有意的布局语义变更。

### 条件 4-1：只更新档位值，**必须保留语义断言**

现守卫的名字是「搜索容器 flex-1 min-w-[260px] max-w-[880px]（**可缩、不顶出**）」，`:42` 那条叫「顶栏行允许在 <1024 **换行**」。这两条名字里带着真正的验收意图：**可缩、不顶出、可换行**。

若只把 `:38` 改成 `expect(src).toContain('flex flex-1 min-w-[200px] sm:min-w-[260px] max-w-[880px] ...')`，就退化成「锁当前写法的字面量」——正是我们在 §2 刚判定为伪守卫的那类。

**要求**：每条断言旁边必须留一条**语义断言**，建议形态：
```ts
// 档位值（会随设计调整，允许改）
expect(src).toMatch(/min-w-\[200px\]\s+sm:min-w-\[260px\]/);
// 语义（不得删：可缩 + 有上限）
expect(src).toContain('flex-1');
expect(src).toContain('max-w-[880px]');
```
关键判断：**`max-w-[880px]` 与 `flex-1` 是可缩语义的载体，`min-w-[?px]` 是当前档位值。** 前者不得删，后者允许改。

### 条件 4-2：`gap-y` 那条同理，注意它测的是「换行后不挤」

`:42-46` 的注释写得很清楚：「`md:flex-nowrap` 会把『搜索 260px + 按钮簇 388px』硬塞进 768-48px，整行顶出文档（实测 scrollWidth 940 > 768）」。`gap-y` 是**换行后行间距**，是「换行方案能用」的一部分。

改成 `gap-y-0.5 sm:gap-y-1` 后，窄屏行间距变小。这本身不影响「能换行」，但**断言必须继续证明「能换行」这件事**——即保留对「无 `md:flex-nowrap`」的否定断言（如果现在有的话）、或补一条。

**已复核，换行语义已有断言**：`:47` `expect(src).toContain('lg:flex-nowrap')` —— 即「只有 ≥1024 才 nowrap，以下允许换行」。这条**必须原样保留**，它才是「能换行」的真正载体（`gap-y` 只是换行后的间距）。

所以本次改动实际只需动 `:38`（档位值）与 `:46`（gap-y 值），`:47` 与 `:88-91`（根节点 `min-w-0`、不得 `sm:min-w-[380px]`/`lg:min-w-[420px]`）**一行都不能碰**。这三条是「不顶出」的承重断言。

## 5. video probe URL —— 同意，且发现提案漏掉的一处更脆断言

### 现场复核

实现在 `apps/web-overlay/src/lib/client-auto-auth.ts:47`：
```ts
const res = await fetch('/api/videos/harvest?probe=1', { cache: 'no-store' })
if (!res.ok) return false
const body = (await res.json()) as { admin?: boolean } | null
return body?.admin === true
```

改动的理由成立：`/videos` 是 ISR 页，每个访客打开都会在 DevTools 留一条红色 401，看起来像坏接口。改为 probe 后仍走同一个 `verifyAdminSession`，只是把「不是管理员」表达成 200 的布尔值。

### 服务端 fail-closed 复核（提案要求的行为断言，我先核了实现）

`apps/web-overlay/src/app/api/videos/harvest/route.ts:28-36`：
```ts
const probe = new URL(request.url).searchParams.get('probe') === '1'
const authCheck = await verifyAdminSession()
if (probe) {
  return NextResponse.json({ admin: authCheck.ok === true }, { status: 200, ... })
}
if (!authCheck.ok) { /* 原 401/403 分支 */ }
```
**关键点：probe 分支在 `authCheck` 之后、在 401 分支之前返回，且 body 只有 `{ admin: boolean }`。** 「不返回运营数据」成立——`overview` 的读取（`:43` 起）在 probe 分支之后，走不到。

### 提案漏掉的：`:265` 也过脆，且改后语义已变

`apps/web-overlay/test/video-player-url-params.test.ts:261-266`：
```ts
:264    expect(src).toContain("fetch('/api/videos/harvest'");   ← 旧 URL，必红（提案已提）
:265    expect(src).toContain("return res.ok");                  ← 提案未提，但也会红！
```
新实现是 `return body?.admin === true`，**`return res.ok` 这行已经不存在**。所以这条不只是「URL 变了」，而是**判据语义变了**：旧实现「HTTP 200 即管理员」，新实现「body.admin === true 才是」。后者更强。

**要求**：`:265` 改为断言新语义，且这是**加强**而非放宽：
```ts
expect(src).toContain("body?.admin === true");
expect(src).not.toContain("return res.ok");   // 防回退成「200 即管理员」
```

### 补一条行为断言（提案要求，我认可必须补）

提案说「补『probe 不返回运营数据 / fail-closed』行为断言」。具体建议：对 `route.ts` 做源码级断言，把上面复核的两点钉死：
```ts
// 1) probe 分支必须在 overview 读取之前 return（不泄运营数据）
const probeIdx = src.indexOf('if (probe)');
const overviewIdx = src.indexOf('getFileContentWithStatus');
expect(probeIdx).toBeGreaterThan(-1);
expect(probeIdx).toBeLessThan(overviewIdx);   // probe 早返回
// 2) probe 的 body 只有 admin 布尔，不得带其他键
expect(src).toMatch(/admin: authCheck\.ok === true/);
```
> **提醒（伪守卫判据）**：`probeIdx < overviewIdx` 这类 `indexOf` 先后断言，只有在本仓已确立的「源码顺序 = 执行顺序」前提下成立。此处成立（同一个函数体内顺序执行、中间无 early return 绕过）。但它**不能**证明运行时真的不返回数据——所以这条是**辅助**，主证明应交给 e2e 或 handler 级单测。建议在注释里写明这是辅助断言。

### 判定

**同意**。改动对访客体验是净改善（消除红色 401），鉴权口径未放宽，且 `body?.admin === true` 比原 `res.ok` 更严。要求：`:264` 跟 URL、`:265` 跟语义并加否定断言、补 probe 早返回与最小 body 两条源码断言。

## 6. search-correction 墙钟 <10ms —— **协商后修正：不需要换判据，需要删辅助判据**

### 这是本次评审最需要纠正的一条

提案说「换确定性判据（O(n) 单趟 / 结构计数）」。但现场是：**确定性判据早就有了，墙钟本来就是辅助。**

`packages/store/test/search-correction.test.ts:208-221`：
```ts
const stats: CorrectionStats = { dpCalls: 0 };
resolveQueryCorrection("zhihhu", keys, { stats });
...
:218  expect(took).toBeLessThan(10);                          // ← 墙钟（辅助）
:221  expect(stats.dpCalls).toBeLessThanOrEqual(3000);        // ← 确定性预算（主防线）
```

测试自己的注释（`:206-207`）写得很清楚：
> 真实回归下 15 个样本的最小值仍在 24ms 量级，墙钟照样抓到；但最小值只能滤噪声、不能补灵敏度：只删剪枝时最小值不升反降，所以墙钟之外另有确定性预算（`stats.dpCalls`）守剪枝，**dpCalls 仍是主防线，墙钟只是辅助**。

### 我的裁定：删墙钟，保留 dpCalls，不要新造判据

| 方案 | 裁定 | 理由 |
|---|---|---|
| 按提案另造 O(n)/结构计数新判据 | **否决** | `stats.dpCalls` 已经是结构计数，再叠一套是重复建设；新判据还得重新校准阈值，引入新的漂移面 |
| 调高 timeout 或放大阈值到 20ms | **否决** | 注释已实测「放宽到 15ms 仍会抖，25ms 则失去灵敏度（去剪枝实测 24–25ms/样本，会漏过回归）」——这条路已被作者验证过是死路 |
| **删 `:218`，保留 `:221`** | **采用** | 墙钟已被作者本人定性为辅助、且不可靠；dpCalls 是结构性的、跨机器稳定。「删掉一条会抖的辅助判据」**不是放宽**，因为主防线没动 |

**判定：同意「换判据」的方向，但换法是「移除辅助墙钟」，不是「新增判据」。** 这是有区别的——新增判据要重新证明灵敏度，移除辅助判据只需证明主判据仍在。

### 前提：必须先验证 dpCalls 真的能抓回归（否则就是放宽）

这是我对本条设的**唯一硬条件**。删墙钟前必须实测：
1. **变异自检**：临时删掉长度分桶剪枝 → `stats.dpCalls` 应从 ~1551 飙到 ~24994，`:221` 必须红；
2. **还原验证**：恢复剪枝 → `dpCalls` 回落、测试绿；
3. **跨机器稳定性**：dpCalls 与机器性能无关（纯计数），这点理论上成立，可由第 1 步附带证明。

只有这三步跑完贴出数字，才允许删 `:218`。若变异时 `dpCalls` 不动，说明它测的不是剪枝，那本条应改判**否决**，回头重设计。

### 附带结论：这属于「伪守卫」清理，不属于「放宽」

按本仓已确立的伪守卫判据——「改坏它必须红、还原必须绿、正确但等价的写法不许被误杀」——墙钟 `<10ms` 在并行跑全量套件时会**误杀正确实现**（注释实测本地重放最小值 15.39ms）。它符合「误杀」失败模式，属伪守卫。清理伪守卫不需要走放宽审批，但**需要证明真守卫仍在**（即上面三步）。

## 7. a11y-token-contrast:291 flake —— 同意「定点 timeout 预算」，否决「缩小扫描面」

### 现场（a11y 扫描）

`apps/web-overlay/test/a11y-token-contrast.test.ts:291-298`：
```ts
:291  it("冷区源码不再用 border-input（含内联控件）", () => {
:292    const bad = coldViolations((src) => countMatches(src, /\bborder-input\b/g));
:293    expect(bad, `以下冷区文件仍用 border-input（控件边界对白仅 ~1.2:1）：\n` + ...).toEqual([]);
```
`coldViolations` 是**全树扫描**（扫所有「冷区」文件找 `border-input` 残留）。这正是它的价值：新增任何文件用了 `border-input` 都会被拦。

### 两条候选的对比裁定

| 方案 | 裁定 | 理由 |
|---|---|---|
| **缩小扫描面**（只扫白名单文件） | **否决** | 直接后果：新增文件用 `border-input` **不再被拦**。这是把守卫的覆盖面砍掉一块，属实质放宽。且「冷区」本身是个随时间变化的集合，靠维护名单必然漂移 |
| **定点调高 per-test timeout**（判据不动） | **采用** | 判据仍是 `toEqual([])`（全量扫描、零容忍），只给这台机器上的扫描成本一个预算。收窄的是**时间**，不是**范围** |
| 建 `@quarantine` 台账 | **备选，不作首选** | 隔离会让这条测试在一段时间内**完全不跑**，比调 timeout 更接近「放弃」。仅在 timeout 调高后仍不稳定时启用 |

**判定：同意总管倾向——定点 timeout，不缩面。** 理由可归结成一句：**timeout 只影响「要等多久」，扫描面决定「能发现什么」。** 前者可调，后者不可让。

### 实施约束三条

1. **只对这一个 `it()` 调高**，不改 vitest 全局 `testTimeout`（全局调高会让所有慢测试都失去时间约束，是隐性放宽）；
   ```ts
   it("冷区源码不再用 border-input（含内联控件）", () => { ... }, 30_000);
   ```
2. **必须在注释里写清为什么**：扫描面是 O(全树)，成本随文件数增长；这不是性能问题，是「守卫覆盖面 vs 墙钟」的取舍。写进注释，下一个人才不会以为可以删掉这个 it；
3. **不设「扫 N 个文件就跳过」的短路**：任何基于文件数的提前返回都会让覆盖面临时缩水，属伪守卫。

### 一个必须说清的事实

提案说「隔离 89 passed 8.57s」——这是**隔离跑**的数字。flake 发生在**全量并行**时（多 worker 抢 CPU）。所以调高 timeout 的预算是按全量并行最坏情况给，不是按隔离 8.57s 给。建议直接给到 30s，留足余量——反正**正常情况下跑 8.57s 就结束，timeout 不消耗实际时间**。这是 timeout 相较「缩小扫描面」的另一个好处：**它对正常路径零成本**。

## 8. 实施顺序建议（含前置阻断项）

按「先钉契约、后改测试、最后动门禁判据」排序，风险从小到大：

| 序 | 项 | 前置 | 风险 |
|---|---|---|---|
| 1 | ② video probe（`:264/:265` + 两条源码断言） | 无 | 低，纯断言跟随 |
| 2 | ④ header-layout（`:38/:46`，保留 `:47`/`:88-91`） | 无 | 低，档位值 |
| 3 | ② health 语义断言（+ 保留一条存在性） | 无 | 低 |
| 4 | ① hubId 类型注释（**先改注释，再改测试**） | **条件 1-1** | 中：注释不改就改测试 = 契约与文档背离 |
| 5 | ① hubId 测试三处（`:24/:34/:59`）+ 正例 | 第 4 步 | 中：漏 `:59` 会改完仍红 |
| 6 | ③ 删墙钟 `:218` | **三步变异证明 dpCalls 有效** | 高：证明不了就是放宽 |
| 7 | ⑦ a11y 定点 timeout | 无 | 低，但需注释说明 |
| 8 | ③ 流程条款（AGENTS + docs/specs） | 总管定稿 | 低，纯文档 |

**两个阻断项**（不满足不得动第 4 步与第 6 步）：
- **第 4 步前**：`types/navigation.ts:234-238` 的「原样透传」注释必须已改。这是本次评审发现的**契约与实现矛盾**，比三条红测试更严重——红测试会逼人修，错误注释会误导人写错。
- **第 6 步前**：删长度分桶剪枝 → `dpCalls` 必须从 ~1551 飙到 ~24994 且 `:221` 变红；还原必须回绿。**贴出两个数字**。

## 9. 与既有决策的一致性

| 既有决策 | 本次一致性 |
|---|---|
| ADR-0008 元规则「裁决变更先改 ADR 再回写下游」 | 本条对应代码侧镜像：**改 loader 字段集先改类型注释（源头），再改守卫**。第 4 步的强制顺序就是它的执行 |
| 伪守卫判据「改坏必红、还原必绿、等价不误杀」 | §2（health）、§6（墙钟）都用这条判据定性；墙钟属「等价被误杀」，health 字面量属「不保证改坏必红」 |
| ADR-0004「门禁不放宽」精神 | §7 拒绝缩面、§6 拒绝放大阈值，都是这条的落实 |

## 10. 签署

**第一签（架构师）**：同意按 §8 顺序实施，两项阻断条件必须先满足。

对七条的最终立场：
- **有条件同意**：① hubId、④ header-layout
- **同意**：② health、② video probe、③ 流程条款、⑦ a11y timeout
- **修正后同意**：⑥ search-correction —— 不新增判据，改为「删辅助墙钟 + 保留 dpCalls」，且须先变异证明
- **否决**：⑦ 的「缩小扫描面」方案、⑥ 的「另造新判据」方案、「放大阈值到 20/25ms」方案

**待第二签**：山羊胡网总管

---

## 附：复核清单（本次实读，非引用）

| 文件 | 行号 | 读了什么 |
|---|---|---|
| `lib/data-loader.ts` | 56-100 | 裁剪实现全文（`processed` 对象 + 5 个条件赋值） |
| `types/navigation.ts` | 220-260 | `NavigationSubItem` 全字段 + `enabled` 的正确注释范式 |
| `test/data-loader-hub-id.test.ts` | 1-62 | 全文，确认 3 处期望（`:24/:34/:59`）均需改 |
| `lib/site-health.ts` | 95-114 | `siteHealthState` 首行 `!health \|\| !lastCheckedAt → null` |
| `test/dead-link.test.ts` | 180-197 | `:189` 字面量锁 / `:191` 仍成立 |
| `test/header-layout-guard.test.ts` | 35-112 | `:38`/`:46` 必红，`:47`/`:88-91` 是承重断言 |
| `components/navigation-toolbar.tsx` | 311-312 | 新档位值实测 |
| `lib/client-auto-auth.ts` | 38-54 | probe 实现 + 注释 |
| `app/api/videos/harvest/route.ts` | 20-47 | probe 早返回在 overview 之前 |
| `test/video-player-url-params.test.ts` | 255-275 | `:264` 与 **`:265`** 两条必红 |
| `store/test/search-correction.test.ts` | 200-222 | 墙钟 `:218` + dpCalls `:221` + 作者注释 |
| `test/a11y-token-contrast.test.ts` | 283-298 | `coldViolations` 全树扫描 |
| `git show 64e682eb -- numstat` | — | 34+/24− 裁剪面 |

---

**总管第二签：同意实施 · 总管 · 2026-12-01（七条全部接受，双签成立）**

复核记录：①hubId 条件透传（393/393 全等与零消费者已独立复验）；②health 语义等价（site-health.ts:106）；④header-layout 两档断言按实测（:47 lg:flex-nowrap 已有）；⑤:265 漏项采纳并加防回退断言；⑥采纳第一签的反转——删 :218 辅助墙钟、保 dpCalls 主判据，「删长度分桶剪枝→dpCalls ~1551→~24994 且 :221 红」的变异证明为硬前置，证明不成立则⑥整体否决；⑦定点 timeout 30s、否决缩面（timeout 管等多久、扫描面管发现什么）。两条阻断项（先改类型注释、先贴 dpCalls 前后数字）绑定为实施前置。实施按 §8：测试侧 W254、流程条款 W255。

