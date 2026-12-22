# fixall 2026-12-21 21:17 周期：验收队首与近单终局复测 + 线上 SEO 基础面复核

> SEO/流量第一优先（Issue #844）。本周期不新开代码切片：main 冻结、验收队列为瓶颈，新切片边际收益接近零；只做实测复核并留痕。流量无数据源，标无。

## 实测状态（2026-12-21 21:17–21:25 CST）

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 256、open issue 4；dependabot open 0、CodeQL open 11。
- runner 4/4 online 空闲；queued runs 0。
- 线上旧部署未变：www 首页 200（约 556KB HTML）、apex 301→www、/api/health 200、/api/hub/sites 200。
- main 定时红簇与前几周期归因一致，无新簇：响应式夜间全量验收 failure（19:44 CST，#1152 已覆盖）、health-probe failure（15:48，alert issue 步骤）、video-harvest failure（13:41，Trigger harvest，CRON_SECRET 待用户对齐）、links-weekly failure（lychee 安装步骤）。

## 验收队首与近单 CI 终局（实测 check-runs）

| PR | mergeable_state | checks | 结论 |
|---|---|---|---|
| #1019 feat(ci) PR 阶段禁带文档生成物门禁 | clean | 24 success + 1 skipped | 仍为唯一 clean 全绿单，居验收队首，未合入 |
| #1097 ratchet 继承债清零 | blocked | 21 success / 9 failure / 1 skipped | 红为 E2E 分片、覆盖率、SQLite 测试、前端门禁 |
| #831 CodeQL 主机锚定 | blocked | 20 / 10 / 1 | 同上 + 门禁接线 |
| #1092 CodeQL 域名正则锚定 | blocked | 18 / 12 / 1 | 同上 |
| #1179 docs 维护报告（带三件套） | blocked | 16 / 12 / 1 | .json 触发全量 CI，红为继承面 |
| #1180 docs 战略轮次131（带三件套） | blocked | 19 / 9 / 1 | 同上 |
| #1181 docs fixall 20:47（纯 md） | blocked | 6 success / 2 failure / 12 skipped | 仅门禁接线 + CI 整体红，与 20:47 机制结论一致 |

全部 auto_merge 关闭，未自动合并，等用户逐单验收。#1019 合入后须给分支保护的 github-actions 开 bypass，否则 regen job 回推 main 会红（红是信号，不掩盖）。

## 线上 SEO 基础面（只读实测）

- robots.txt 200：Allow /，Disallow /admin、/api/、/s/、/search、/videos?*；声明 sitemap.xml 与 videos/sitemap.xml 两个 sitemap，均为 www 口径。
- sitemap.xml 200 application/xml，loc 为 https://www.58q8.com/ 口径。
- 首页 canonical `https://www.58q8.com`（无尾斜杠，与 sitemap 首页 loc 带尾斜杠写法不一致，属旧部署口径，待重部署后统一，不在本周期改线上）；无 meta robots（默认可索引）；title/description 齐全，description 含收录数口径。
- llms.txt 线上 200 仍在（保留/下线待用户一句话裁决，#860 防 404 保留版等验收）。

## 用户项（不变）

P0-CD-0 生产只读取证回传、生产台账 CSV、部署三门解锁、CRON_SECRET 对齐、AUTH_SECRET 轮换、站长平台验证与 sitemap 提交、IndexNow secret、#1019 逐单验收（队首）、llms.txt 裁决、#854/#871 A/B 去留。

## 下周期

继续盯 #1019 是否合入（合入即盯 regen job）；无新红簇时不新开切片，只做终局复测与解锁。
