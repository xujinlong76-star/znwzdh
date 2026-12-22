# 战略轮次63：对新 main 解锁 P0 SEO dirty 六单（2026-12-18 23:28 CST）

## 实测状态（23:28–23:35 CST）
- main 已由 `e99045dcb63f8a2aa6be0af4bac8f40a790278c0` 前进到 `2c8cfaf554f8d148afd470bea2f01bd8e6e1d42e`（#839 合入，改生成物三件套 + e2e/diy-phase1-upgrade.spec.ts）；open PR 172（draft 11）；#844 open（266 评论）；runner 4/4 online；dependabot 0、CodeQL 9；main CI queued。
- SEO 非 draft 89 单：dirty 72 / blocked 14 / clean 3。main 前进改动三件套，把 22:28–23:17 三批刚解锁单重新打脏——解锁是随 main 前进滚动的验收准备，不是终态。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200，health ok，hub 200。流量无数据源，标无，不编造。

## 同行深研（2026-12-18 23:3x CST 采集）
- 搜选 sxuan.com：免费清单 129 款中 46 款国内直连单列第一梯队、国内可用性单独评分排序（https://www.sxuan.com/92836.html）；国内可直连清单 253 款月更（https://www.sxuan.com/90379.html）。同行以量+评分取胜；我方 #854/#864 差异化维持少量已核验 direct + 证据范围 + 过期降级，不拼数量、不编造评分。
- 收录通道对照（https://www.waimaostar.com/operations-tips/so-suo-yin-qing-shou-lu）：百度普通收录 API 与 IndexNow 可自动提交、Google 普通页无 Indexing API 只能 sitemap/GSC 手动；提交只解决发现、不保证收录排名。我方 #894（百度推送）+#907（IndexNow keyLocation）+#900（部署后验收）正补这条回路，部署与填密钥仍为用户项。
- 价值门：过。本轮不新叠功能，先把已建成的 P0 承接/回路单解锁到可验收状态，符合 SEO 第一优先与用户逐单验收口径。

## 落地切片（认领 #844 评论 7845053701）
本地真合并 main `2c8cfaf5`→各原分支，冲突仅生成物三件套，真实生成器重生成三 --check 全 exit 0，Git Data API 推回原分支（force=false），远端 tree 与本地合并 tree 一致。全部 mergeable=True/blocked，CI 初查 queued（不算通过），未合并等用户逐单验收。

| PR | 内容 | 新 head | 文件(vs main) |
|---|---|---|---|
| #854 | 国内直连承接页 /cn-direct | `42f41407f89d43dfb519628b9aaffc5d071c1cdd` | 13 |
| #864 | tool-facts 30条 direct 7→10 | `92fc7d4f8670ceeb55b5505baf54bd3e5ee8156d` | 8 |
| #830 | 生产 origin 守卫 | `0276ed03ed1a0547d998ae328e9065f395c341fd` | 5 |
| #894 | 百度普通收录主动推送 | `8d943eb3be95f39ac089078dd45a5bb2b32818e7` | 7 |
| #900 | 部署后收录验收脚本 | `c1cf14a2c66480704b1983061731e8da1daa5b79` | 7 |
| #907 | IndexNow keyLocation 统一 | `c7688c32998962970bdb5b3f7ddba09605cbef69` | 4 |

## 八态与阻塞
研究/方案/开发/测试（本地 gen --check）/PR 已创建；独立复核、用户验收、部署、收录读数待解锁。用户项不变：逐单验收、生产基线裁决后重部署、env/站长/IndexNow/GA 填值、密钥对齐。SEO dirty 余约 66 单（本批前 72），后续轮次按 P0 顺序滚动解锁；main 每前进一次三件套冲突面重置，验收合并越快滚动成本越低。
下一轮第一动作：查本批 6 单 CI 定型独有红，再扫 dirty 认领下一批。
