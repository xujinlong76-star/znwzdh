# 场景包链路加固与 BUG 修复（2026-12-04）

## 结论

本轮修掉 10 个真实问题，场景相关 77 条测试、5 包 typecheck、web tsc/eslint 全绿；提交 `97c81e615`、`ebff00a62`、`42efbeecd`、`54243afd4` 已推送 `github/main` 与 `origin/main`。

## 修复项

### 1. `/api/scenes` 冷启动超时（用户可见「暂时加载不出来」）

根因有两层：

- 24 个场景 × 每步 1–2 个检索词，首次展开实测 9–12s；web 页面取数默认超时 10s，正好卡在门槛上。
- 场景摘要虽有 30s TTL 缓存，但没有 in-flight 去重：冷启动并发进来的多个请求各展开一遍；过期后又同步重建，整页 SSR 跟着等。

修复：

- `apps/api/src/scene-resolve.ts`
  - 并发冷启动共用同一个 Promise，只展开一次；
  - TTL 过期先返回旧快照、后台刷新（stale-while-revalidate），失败保留旧结果；
  - 场景展开并发 4 → 8。
- `apps/api/src/main.ts`
  - `listen` 后异步预热场景摘要，首个请求与预热共用同一 in-flight Promise；
  - 日志输出预热耗时，`NAVHUB_SCENES_WARM_ON_BOOT=0` 可关闭。
- `apps/web-overlay/src/lib/server/scenes.ts`
  - 列表取数超时 10s → 20s；详情探针从「不设超时」改为 15s，避免中枢半开连接把 SSR 挂死。

实测（本机 SQLite 真库）：

- 改造前冷启动：11.6s（历史另见 22s）
- 改造后、关闭预热冷启动：9.3s
- 开启预热：预热 8.1–8.7s；健康检查通过后的首次 `/api/scenes` 562ms
- TTL 过期后 8 个并发请求：先拿到旧快照（6.7s 为并发进程启动+后台刷新窗口），刷新完成后下一次 4ms

### 2. 收藏「最近顺序」在同一毫秒内乱序

`scene_favorites.created_at` 用 `Date.now()`，连续两次收藏落在同一毫秒时，`ORDER BY created_at DESC` 退化成 `scene_id` 字母序，「刚收藏的排最前」失效。测试 `scene-store.test.ts` 已能稳定复现。

修复 `apps/api/src/scene-favorites.ts`：单条 SQL 内取该身份当前最大 `created_at` 并 +1，再与当前时间取大值，SQLite/PG 双方言都保证新行严格大于旧行。

### 3. 生成面板「生成」按钮被输入框挤成两行

`w-full` 输入框在 flex 行内不给按钮留空间，1440 下「生成」折成「生/成」。已在前一提交 `234fcdf62` 修复：输入框 `min-w-0 flex-1`，按钮 `shrink-0 whitespace-nowrap`。

### 4. 两处路由注册缩进错误

`apps/api/src/server.ts` 中 `meSceneRoutes`、`sceneReviewRoutes` 两行未缩进，纯格式修正，无行为变化。

### 5. 冷启动仍要等 9s：加 DB 快照，首屏降到 185ms

内存缓存只活一个进程，重启后第一条请求仍要重新展开。新增 `system_states: scenes.summaries.v1` 快照：

- 每次完整召回后落盘（`retrievalFailed` 的半份结果不落盘，避免重启后把缺站点的清单当正常数据）；
- 冷启动先读快照、毫秒级返回，同时后台强制重建；快照校验 `version / 场景数 / 关键字段`，`SCENE_PACKS` 改过或数据损坏直接忽略；
- 启动预热改为 `forceRefresh`，不再被快照短路，日志仍能测到真实重建耗时。

实测重启后：健康检查通过即请求 `/api/scenes` **185ms**；后台预热 7.9s，完成后写回新快照。

### 6. 收藏跨标签页同步实际失效

`scenes-explorer.tsx` 的 storage 监听写成 `if (e.key) return`：任何正常写入都被挡掉，只有 `localStorage.clear()`（`key === null`）会触发重读。已改为只认 `navhub.scene-favorites.v1` 与 clear，并抽成纯函数 `isSceneFavoritesStorageEventKey` 加单测。

浏览器实测（两个标签页）：B 页初始无收藏 Tab → A 页收藏「做 PPT」→ B 页自动出现「我的收藏 1」，页面异常 0。截图 `11-favorites-cross-tab.png`。

### 7. 「我的收藏」取消最后一条后留下无选中项的孤儿空态

收藏 Tab 只在 `favoritedCount > 0` 时渲染。用户停在收藏 Tab 里取消最后一条后，Tab 消失、`group` 仍是 `fav`，页面只剩「还没有收藏」空态且没有任何 Tab 选中。已在 `group === 'fav' && favoritedCount === 0` 时收回 `all`。

浏览器实测：收藏 1 条 → 进收藏 Tab（1 张卡）→ 取消收藏 → 收藏 Tab消失、`全部` `aria-pressed=true`、24 张卡恢复。截图 `12-favorites-reset.png`。

### 8. 索引页收藏只写本机，登录用户换设备就丢

索引页 24 张卡的收藏按钮此前只写 `localStorage`，从不调 `/api/me/scene-favorites`；也只有详情页会合并账号收藏。结果是在索引页收藏后换台设备打开索引，收藏是空的。现在索引页进入时合并一次账号收藏（匿名 401 退回本机模式），每次切换也排队写账号。

### 9. 连点收藏，旧响应会把新状态覆盖回去

详情页原先每次点击都拿服务端返回的整份列表回写本地。连点两次（收藏→取消）时两个请求并发，先发的「收藏」响应可能后到，把刚取消的状态又写回本机。现在账号写请求串行排队，本地状态只以用户最后一次点击为准，不再用返回列表覆盖；新增并发守卫测试（最大同时在途请求数 = 1，先 POST 后 DELETE）。

### 10. 改了生成输入再点「保存并分享」，分享页和屏幕上的方案不一致

保存接口只收 `query` 会重新生成，但页面仍展示旧结果，于是「屏幕上的方案」和「分享页里的方案」可能完全不同。现在记录结果对应的输入：输入改动后保存按钮禁用并提示「先点生成再保存」；保存成功后也用服务端返回的那份结果刷新展示，保证屏幕与分享页一致。

## 验证

- `node node_modules/vitest/vitest.mjs run`（10 个场景测试文件）：**77 passed**
- `node scripts/typecheck.mjs`：5 包通过
- `apps/web` `tsc --noEmit`：通过；改动文件 eslint 0 error
- 新增 `apps/api/test/scene-summary-cache.test.ts`：锁「并发冷启动只展开一次 + 缓存命中不再检索 + 不同 ctx 不串缓存」

## 复现

```powershell
# 中枢（默认开启预热）
cd apps/api
node src/main.ts

# 测试
node node_modules/vitest/vitest.mjs run apps/api/test/scene-store.test.ts apps/api/test/scene-summary-cache.test.ts
```

## 仍未闭环（事实）

- 场景摘要首次展开仍需 ~8s（SQLite 冷缓存），现在只发生在后台预热/刷新，不再阻塞首访；要压到 1s 级需要改检索层缓存，当前每次仍按实时召回算。
- 收藏表历史行的 `created_at` 若已撞在同一毫秒，旧数据顺序仍按 `scene_id` 兜底；新写入已被修复，未做破坏性回填。

## 浏览器取证

- `deliverables/scenes-ui-2026-12-04/11-favorites-cross-tab.png`：A 标签收藏后，B 标签自动出现「我的收藏 1」
- `deliverables/scenes-ui-2026-12-04/12-favorites-reset.png`：取消最后一条收藏后回到「全部 24」，无孤儿空态
- `deliverables/scenes-ui-2026-12-04/report-favorites.json`：两项检查的自动断言结果
