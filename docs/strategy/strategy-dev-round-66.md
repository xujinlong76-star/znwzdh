# 战略轮次66：SEO 重复单仲裁证据（2026-12-19 02:28 CST）

认领：Issue #844 评论 7849778601。本轮不新叠功能 PR，只给重复单仲裁证据与保留建议；
不自动关单、不合并，等用户逐单验收拍板。

## 实测状态（2026-12-19 02:28–02:40 CST）

- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 191（SEO 相关约 110）、
  open issue 4（#844/#752/#720/#202）。
- runner 仅 Windows online、3 台 Linux offline；CI queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 首页
  200/813,913B/TTFB 1.09s、`/api/health` ok、`/api/hub/sites` 200。
- 流量无数据源，标无；不编造。

## 去重核查（本轮原拟切片均已被覆盖，不重复开单）

- `/weather`、`/submit` 收录口径：#866/#951/#906/#892 已覆盖。
- 索引页 ItemList：#931（category）/#934（tags）/#935（collections）/#938（hot）/
  #948（videos）/#1004（drama）已覆盖。
- `/brief`：#887/#888/#994 在途（见下仲裁）。

## 同行与 SEO 深研（采集 2026-12-19，只学方法不抄内容）

- Toolify：细分类长尾 + Free 标签页 + 排行枢纽，「一意图一索引页+多维排行内链」；
  免费页常见坑是把「有免费层」写成完全免费（水印/额度/导出限制），本站免费额度页
  必须写清限制与核验日期。流量约 140 万/月为第三方估算（C 级、统计期未标），
  另一第三方称其宣称 510 万+/月，两数冲突、非官方，不宣称超越。
  来源：techraisal.com、upstart.quest、saascity.io（第三方转述）。
- Futurepedia：少而精分类 + 编辑导语 + 角色工作流（Workflows/playbook），场景词做
  「角色→任务→工具组合」而非工具堆叠；赞助与编辑排序并存须标注，付费不卖排名
  （本站已判不做）。流量约 200 万/月仅第三方转述（C 级），官方缺失。
  来源：fruitpunch.ai、saascity.io。
- 国内站（AI55/AI工具台）：场景分类 + 可用性标记（免费/需登录/需国际网络），但无
  核验日期的标记不可信；本站差异化只能靠中文核验事实（直连/免费额度/商用/更新时间）。
  官方流量缺失。来源：github.com/xx025/carrot、juejin.cn（带推广性质，C 级）。
- Google 官方口径：ItemList 轮转富结果只支持 Course/Movie/Recipe/Restaurant 等
  组合，AI 工具列表加 ItemList/CollectionPage 不获轮转富结果，价值仅语义理解与
  内链一致性，不得宣传为富结果收益；canonical 信号强度为重定向 > rel=canonical >
  sitemap 收录（弱信号），各方法不得互相矛盾，不用 noindex 选 canonical；
  sitemap lastmod 仅在持续可验证准确时被使用，priority/changefreq 被忽略；
  hreflang 仅多语言/地区独立 URL 时需要，本站中文单版不加。
  来源：developers.google.com/search/docs（carousel、consolidate-duplicate-urls、
  build-sitemap、managing-multi-regional-sites）。

价值门结论：P0 词簇排序维持——国内直连（#854/#864/#871 在途）> 免费额度/商用 >
平替（#884/#903/#870/#937 在途）> 场景工作流 > 对比。承接链代码侧已基本齐备，
当前瓶颈是 191 单验收队列与 CI/runner，不是缺新切片；本轮仲裁降验收成本，过门。

## 重复单仲裁（三组，证据采集 2026-12-19 02:36–02:45 CST）

### 组一：#907 vs #912（IndexNow keyLocation）——互补，非重复，两单都保留

| PR | head | base | mergeable | checks | 代码文件 |
|---|---|---|---|---|---|
| #907 | `c7688c329989` | `2c8cfaf554f8` | true/blocked | 5 success | `scripts/indexnow.mjs` + 新测试 |
| #912 | `7c2cdf83700e` | `df7c95e463b2`（当前 main） | true/blocked | 7 success | `apps/web-overlay/src/lib/video-seo.ts` + 测试 |

- 代码零重叠：#907 改提交脚本侧，#912 改运行时默认 keyLocation；仅生成物三件套
  同改，先合一单后另一单需重生成生成物（常规解锁动作）。
- 建议：两单都保留、依次验收；顺序不限。

### 组二：#866 vs #965 vs #968（静态页 canonical）——#866 覆盖，#968 独有 HSTS

| PR | head | base | mergeable | checks | 范围 |
|---|---|---|---|---|---|
| #866 | `80608c1fd639` | `2c8cfaf554f8` | true/blocked | 7 success | about/privacy/terms/drama/weather 五页 canonical+og:url |
| #965 | `e7fa8593d8e7` | `e99045dcb63f` | false/dirty | 26 success/1 skipped | about/privacy/terms 三页 canonical+og:url |
| #968 | `529cf7a59b49` | `6937dc3c50a3` | false/dirty | 23 success/3 failure/1 skipped | HSTS（next.config×2+compose，high）+ privacy/terms canonical |

- #965 与 #968 的 privacy/terms 补丁语义等同（同为 generateMetadata + 自指
  canonical + pageShareMetadata，逐行核对一致）；#866 以更小补丁覆盖同五页且已
  解锁 mergeable。
- 建议（待用户拍板，不自动关）：保留 #866 为 canonical 唯一候选；#965 建议关闭
  （被 #866 覆盖、dirty）；#968 的 canonical 部分被 #866 覆盖，独有价值是 HSTS，
  建议解锁时剔除 privacy/terms 两文件只留 HSTS（docker/next.config 为 high 路径，
  只开 PR 等验收），或关闭后另开 HSTS 单。#968 现有 3 红需在解锁后复核归因。

### 组三：#887 vs #888（/brief 收录口径）——同文件、语义有别，需用户拍板口径

| PR | head | base | mergeable | checks | 语义 |
|---|---|---|---|---|---|
| #887 | `8cbda6c3159a` | `9a295695d7c3` | false/dirty | 12 success/14 failure/1 skipped | 三态：新鲜简报或热榜有条目可索引，只剩过期存档/降级壳 noindex |
| #888 | `fa1018b4c1e7` | `9a295695d7c3` | false/dirty | 13 success/13 failure/1 skipped | 简报过期/双空/取不到即 noindex（不看热榜） |

- 两单同改 `apps/web-overlay/src/app/brief/page.tsx` generateMetadata，不可双合；
  同为旧 base、dirty、红多（红单含旧 base 时期 CI 失败，解锁后需复核真红）。
  #994（全空态枢纽出口，改 brief-empty-state.tsx，mergeable）与两单互补。
- 语义差别是产品口径：#887 在「无新鲜简报但热榜有内容」时仍可索引（/brief 在
  sitemap STATIC_PATHS 内，信号一致）；#888 更保守，简报不新鲜即 noindex。
- 建议（待用户拍板）：保留 #887 为唯一候选（口径完整、带战略报告），解锁后复核
  14 红真伪；#888 建议关闭。若用户偏好保守口径，则反选 #888 并关闭 #887。

## 任务八态

- 研究：完成（同行/Google 深研 + 三组逐单文件/checks/diff 核对）。
- 方案：完成（本报告仲裁建议）。
- 独立复核：未做（待用户逐单验收时复核；checks 以 GitHub 实测为准）。
- 批准实施：不适用（不自动关单/合并，待用户拍板）。
- 开发：无代码改动（仅本报告）。
- 测试：无代码改动，未运行测试（如实标注）；生成物三件套重生成后 --check 核对。
- 已创建 PR：本报告 PR（编号见 Issue #844 回链）。
- 用户验收：待用户。

## 阻塞与用户项

- 部署/收录回路：生产基线裁决、P0-CD-0 只读证据、迁移台账 CSV、服务器重部署、
  CRON_SECRET/AUTH_SECRET、NAVHUB_SITE_URL 仓库变量、站长验证与 sitemap 提交——
  均为只能用户执行项，本轮无变化。
- 3 台 Linux runner offline，CI 队列积压；queued 不算通过。
- 本轮新增用户拍板项：组二 #965 关闭与 #968 HSTS 去留、组三 #887/#888 口径二选一。

## 下一轮计划

先查 runner 恢复与 P0 承接链 checks 定型；未恢复则继续重复单仲裁/本地可验红单，
避开储备解锁序与并发线认领。下一组候选：#830 vs #872（origin 守卫，#872 标题已
声明 supersede #830，待核文件重叠后给关闭建议）。
