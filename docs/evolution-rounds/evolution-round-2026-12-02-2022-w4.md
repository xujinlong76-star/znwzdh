# 进化轮 2026-12-02 20:22 — W4：通义千问链接目标漂移核实

> 只核实、不动手改代码、不提交、不推送。核实时间 2026-12-02 20:26–20:35 CST。
> 核实基线：只读克隆 `~/workspace/znwzdh-evolve-1202-1922-round`，HEAD `760c60a13`
> （docs(evolution): 2026-12-02 19:22 轮次笔记）。核实后 `git status` 干净，未改该目录任何文件。
> 上游发现：19:22 轮 W5（`docs/evolution-rounds/evolution-round-2026-12-02-1922-w5.md` §一 #11）。

## 结论先行

- **漂移属实，且比 W5 描述更精确**：站内通义千问 href 仍是 `https://qianwen.aliyun.com`，
  实测 GET **301、空体**，`Location: https://www.aliyun.com/benefit`，跟随落到阿里云营销页
  （标题 `智享 AI · 特惠活动`）。用户点卡片进的是优惠活动页，找不到对话入口。
- **正确目标是 `https://www.qianwen.com`（带 www、https）**：实测 200、48,296 B，
  标题 `千问-阿里 AI 助手`，正文含 `千问` 11 处、`qianwen` 标识，是当前官方入口。
- **不要用裸域 `https://qianwen.com`**：它 301 到 `http://www.qianwen.com/`（降级为 http），
  而该 http 端口两次实测均空响应（curl 52），链路不可靠。必须直接写 `https://www.qianwen.com`。
- **修复范围极小**：只改导航卡片的 `href`（+ 顺手改 `icon`），分类/描述/标签都不用动；
  搜索包早已迁到新址，图标本地映射也已覆盖新域名，无需额外配套改动。

## 一、条目现状（仓库里到底是什么）

站内通义千问条目 id `nav-3a7b360cd001`，分类 **AI 工具 / 对话助手**
（`navigationItems[0]` → `subCategories[0]` → `items[4]`），现状如下：

```json
{
  "id": "nav-3a7b360cd001",
  "hubId": "nav-3a7b360cd001",
  "title": "通义千问",
  "href": "https://qianwen.aliyun.com",
  "description": "阿里旗下大模型，办公与代码辅助功能丰富。",
  "icon": "https://qianwen.aliyun.com/favicon.ico",
  "enabled": true,
  "tags": ["免费额度", "阿里", "办公"]
}
```

所在文件（两份互为镜像，内容完全一致，改时须两处同改）：

- `apps/web/src/navsphere/content/navigation.json:74-85`
- `apps/web-overlay/src/navsphere/content/navigation.json:74-85`

**注意：`apps/api/src/seed-data.json` 里没有通义千问条目**——该文件里与 qianwen 相关的只有
`Qwen 3`（`https://github.com/QwenLM/Qwen3`，分类 `models-and-datasets`），不受本次漂移影响。
所以修复只动上面两个 `navigation.json`，不动 `seed-data.json`。

分类判定：W5 已确认「对话助手」分类本身没错，本轮复核同意——错的是目标 URL，不是分类。
描述「阿里旗下大模型，办公与代码辅助功能丰富」仍准确，不用改（产品现品牌名为「千问」，
但站内标题「通义千问」仍是用户熟知的叫法，改名不在本次修复范围）。

## 二、两地址实测结果（curl，Chrome UA，2026-12-02 20:26 CST）

| 地址 | 不跟随 | 跟随（-L）终点 | 终点标题 / 体量 | 判定 |
|---|---|---|---|---|
| `https://qianwen.aliyun.com` | **301**，`Location: https://www.aliyun.com/benefit`，0 B 空体 | `https://www.aliyun.com/benefit`，200 | `智享 AI · 特惠活动`，120,696 B | **目标漂移** |
| `https://qianwen.com`（裸域） | **301**，`Location: http://www.qianwen.com/` | `http://www.qianwen.com/` 空响应，curl 52，两次重试均失败 | — | **不可用做 href**（301 到 http，且 http 端口空响应） |
| `https://www.qianwen.com` | **200** | 同址，200，0 跳转 | `千问-阿里 AI 助手`，48,296 B；正文 `千问` 出现 11 次 | **正确官方入口** |
| `https://www.qianwen.com/qianwen/` | 200（`text/plain`） | 同址 | — | 搜索包所用路径的父路径，正常 |

佐证：搜索包早已完成同一迁移——`apps/api/src/seed-data/search-packs/ai-deep-search-pack.ts:106`
的通义千问引擎已用 `https://www.qianwen.com/qianwen/?q={q}`；`apps/api/test/seed-plugins.test.ts:532-535`
记录旧 `https://tongyi.aliyun.com/qianwen/?q={q}` 已进 RETIRED 清单，新址 curl 200（39KB，
标题「千问-阿里 AI 助手」），2026-11-17 真机验证已证实生效。本次导航卡片修复与该已落地迁移一致。

Favicon 附带实测（决定 `icon` 字段改法）：

- 旧 `https://qianwen.aliyun.com/favicon.ico` → **404，0 B**（图标也已死）。
- 新 `https://www.qianwen.com/favicon.ico` → **404，但有 2,370 B 体**（状态仍是 404，疑似自定义 404 页；
  不能当作可用图标源）。
- 但本地映射已兜底：`apps/web/src/components/site-favicon.tsx:151-153` 的映射表已有
  `qianwen.com` / `www.qianwen.com` → 本地品牌图标（`qwens`，即 `/brand-icons/qwen.svg`），
  现有测试亦期望该映射。所以 `icon` 字段改成新域后，卡片图标应走本地 SVG，不依赖远端 favicon；
  修复后须复核一次卡片图标实际渲染。

## 三、修复方案（给下一轮动手者，现成决策依据）

只改 2 个文件（web 与 web-overlay 的 `navigation.json`，同一条目 `nav-3a7b360cd001`）：

```diff
-  "href": "https://qianwen.aliyun.com",
+  "href": "https://www.qianwen.com",
-  "icon": "https://qianwen.aliyun.com/favicon.ico",
+  "icon": "https://www.qianwen.com/favicon.ico",
```

- 不改：`title`、`description`、`tags`、`enabled`、分类位置、`seed-data.json`。
- 验收：改后 curl 新 href 应 200 且 0 跳转、标题 `千问-阿里 AI 助手`；站内点卡片应直达千问首页
  （不再经过 aliyun.com/benefit）；卡片图标应显示本地 qwen.svg；跑受影响的定向测试与 typecheck。
- 提醒：仓库里有测试用例把旧 href 当 fixture/断言（如
  `apps/web/test/navigation-card-thumbnail.test.ts:114-123`、
  `apps/web/test/console-hygiene-guard.test.ts:49-52`、
  `apps/web/test/site-favicon-iconbatch-*.test.ts` 中 `qianwen.aliyun.com` 的映射断言，
  web-overlay 下同名文件亦然）。动手轮须先区分“断言旧 href 的测试要随之更新”与
  “LOCAL_LOGO_MAP 对旧域的映射可保留做兼容”，不要只改数据不改测试、也不要误删仍有用的兼容映射。
- 本轮未改代码，上述测试现状未动。

## 四、同类“阿里云系子域”条目排查（顺手清单）

在 `seed-data.json` 与 `navigation.json`（web）中搜 `aliyun.com`，逐条 curl 实测：

| 条目 | 站内 URL | 实测 | 判定 |
|---|---|---|---|
| 通义灵码（seed-data.json，`ai-coding-assistant`） | `https://tongyi.aliyun.com/lingma`（icon 同域 favicon） | 2 跳 → `https://lingma.aliyun.com/lingma`，200，39,808 B，正常落地灵码页 | **未漂移**，可正常用；可选优化：href 直接写 `https://lingma.aliyun.com/lingma` 省 2 跳，非必需 |
| 通义灵码（navigation.json） | `https://lingma.aliyun.com` | 200，0 跳，39,802 B | 正常，无需动 |
| Codeup（navigation.json） | `https://codeup.aliyun.com` | 3 跳 → 阿里云账号登录页 `account.aliyun.com/login/...`，200 | **非漂移**：Codeup 是需登录的 DevOps 控制台，落登录页符合产品性质；仅记录，不建议改 |
| 阿里云（navigation.json） | `https://www.aliyun.com/` | 1 跳 → `https://www.alibabacloud.com/`，200，158,823 B，标题 `Alibaba Cloud: Reliable Secure Cloud Solutions to Empower Your Global Business` | **疑似漂移（候选，非本轮）**：中文用户会被带到英文国际站，体验降级；须另起一轮确认是全量跳转还是按地域/UA 分流，再定是否改 href 或改文案提示 |
| AI provider 预设（`apps/web/src/components/ai/provider-presets.ts:47`） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 后端 API 基址，非用户点击链接 | 无需动 |

结论：除通义千问外，**无第二处已确认的同类漂移**。阿里云 `www.aliyun.com → www.alibabacloud.com`
是唯一候选，留待后续轮次单独核实（不要与本次小修复混在一起）。

## 五、巡检建议（W5 建议的复核）

- W5 建议“巡检对 301 落地页域名与站内域名做一致性比对”——本轮证实该建议有效：
  本案 301 本身返回 200 终点（只看状态码会漏网），只有比对落地域名才能发现漂移。
- 补充一点：裸域与 www 域行为可能完全不同（本案裸域 301 到不可靠的 http 端口），
  核实新址时必须测最终写入 href 的那一个精确 URL，不能只测裸域了事。
