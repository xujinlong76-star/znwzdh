# fixall 2026-12-22 11:17 周期：/similar/[domain] canonical 归一化

认领：Issue #844 评论 7935539014。基线 main `a231a70d58e02e335696d20b3c29a6f503d257f8`。
实测：open PR 324、issue 4、CodeQL 11、dependabot 0、runner 4/4 online；
线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`、apex 301→www、www/health 200。
流量/收录无数据源，标无。

## 漏洞

承上轮候选核查：#863（category/vm+测试）、#1225（测试基线）均未覆盖
/similar/[domain] canonical。查询层 `normalizeTargetPathKey` 已小写、去 www、
去协议匹配，但 page.tsx 的 canonical/og:url/JSON-LD/面包屑用原始 decoded 参数：
`/similar/ChatGPT.com`、`/similar/www.chatgpt.com`、
`/similar/https%3A%2F%2Fchatgpt.com%2F` 同内容各自自指 canonical，
重复页稀释 P0 平替长尾词权重。

## 修复

- `apps/web-overlay/src/lib/similar-helpers.ts` 新增
  `canonicalSimilarDomainParam`：域名型参数（带协议、www. 前缀或含点）
  归一化为去 www 小写主机+路径键（去尾斜杠/文件后缀/通用语言根路径，
  与查询层同口径）；名称型查询（如站名）保持原样，不强行域名化。
- `apps/web-overlay/src/app/similar/[domain]/page.tsx` 三处统一走归一化键。
- 新增 `apps/web-overlay/test/similar-canonical-param.test.ts`（4 条）。

## 验证

- 本地镜像到 apps/web 后定向 vitest：4 passed（exit 0）。
- indexation-policy 镜像本地缺 video-count 模块无法收集，属本地镜像不全，
  非本改动引入；CI vendor 后全量运行为准，CI 未终局不算通过。
- 生成物三件套已重生成并核一致性。

## 状态

未合并等用户逐单验收。下周期候选：其余裸 JSON.parse 全仓扫描
（ask-retrieval/backup/crdt 等存量行降级，先核在途覆盖）。
