# 参与贡献（CONTRIBUTING）

山羊胡网（NavHub）是 AI 原生开发者网址导航与知识工作台，生产站
<https://www.58q8.com>，源码在本仓库。欢迎外部贡献：报 bug、提功能建议、
修文档、交代码都可以。本文只写仓库里真实存在的流程；更细的审查标准见
[`docs/CODE-REVIEW.md`](docs/CODE-REVIEW.md)，仓库内协作约定见
[`AGENTS.md`](AGENTS.md)。

## 先分流：你的问题该走哪条路

| 情况 | 入口 |
|---|---|
| 安全漏洞 | **不要开公开 Issue**，走 [SECURITY.md](SECURITY.md) 的 Private Vulnerability Reporting 私有通道 |
| 功能 bug / 行为与文档不符 | Issue 模板「Bug 报告」 |
| 新功能 / 改进建议 | Issue 模板「功能建议」 |
| 行为准则相关举报 | 见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 的举报渠道（私有通道） |
| 文档错别字、过期数字、死链 | 直接开 PR 即可，不必先开 Issue |

## 环境要求

- Node.js ≥ 24（仓库根有 `.nvmrc`，`nvm use` 即可；`package.json` 的
  `engines` 为 `node>=24.0.0`）
- pnpm ≥ 11.7（`packageManager: pnpm@11.7.0`，建议用 corepack 启用）
- 在仓库根目录操作，不要在子包目录里跑根脚本

## 本地启动

```bash
git clone https://github.com/xujinlong76-star/znwzdh.git
cd znwzdh

# apps/web 本地不完整：统一入口拉上游底座、应用 overlay 并生成镜像
pnpm vendor:web
pnpm install
cp .env.example .env

# 播种初始化数据（必须在仓库根目录执行，库路径是 cwd 相对的）
pnpm seed

# 前后端同启：API http://localhost:8787，Web http://localhost:3000
pnpm dev:all
```

启动后核查：`http://localhost:8787/api/health`、`/api/ready` 应返回 200，
Web 首页应返回 200，搜 `github` 应有命中。两种运行模式（lite /
standard）与 Docker 部署见 [README](README.md) 对应章节。

## 改代码前必须知道的仓库结构

- `apps/web-overlay/` 是前端**唯一事实源**；`apps/web/` 是由它生成的
  运行镜像，**不要手改 `apps/web/` 里的生成文件**，改 overlay 后跑
  `pnpm mirror:web` 同步（通常 `pnpm vendor:web` 已包含这一步）。
- 源码与测试存在双份镜像（`apps/web-overlay/` 与 `apps/web/`），
  改动要两边同批同步、逐字节一致，只改一边会假绿。
- HTML 净化只有一个入口 `apps/web-overlay/src/lib/sanitize.ts`，
  不许各自写正则清洗、不许直接 `innerHTML` 渲染不可信 HTML。
- 生成物不要手改：`docs/CODEBASE_FILE_INDEX.md`、`docs/metrics.json`
  等由 `scripts/gen-*.mjs` 生成，改动涉及文件增删时跑对应生成器并
  同批提交。
- 规模数字（路由数、表数、测试数等）以 `docs/metrics.json` 为单一
  事实源，文档里不要手写新数字。

## 测试与验证

```bash
node scripts/verify.mjs --changed  # 日常快路径：按改动文件挑门禁
pnpm verify                        # 类型检查、覆盖层、契约、边界等聚合验证（全量）
pnpm test                          # Vitest 单元测试
pnpm test:e2e                      # Playwright 端到端（需先停掉 pnpm dev:all）
pnpm build                         # 后端包 + 前端完整构建
```

提 PR 前至少跑与改动域相关的验证，并在 PR 的「测试证据」一节贴命令
与结果；没跑的写明原因，不要留空。新增或修改守卫类测试时，请做反向
验证（故意改坏源码，确认测试变红）。

## PR 规范

- **小 PR**：单 PR 改动 ≤400 行 diff（不含 lock 文件与生成物），
  超过则拆分或在 PR 里说明理由；不要跨域大 PR。
- **GLOBAL_FILES 单独 PR**：`package.json`、`pnpm-lock.yaml`、
  `pnpm-workspace.yaml`、`vitest.config.ts`、`tsconfig.base.json`、
  `types/` 的改动单独成 PR，并附全量测试证据。
- **commit 格式**：Conventional Commits，
  `<type>(<scope>): <subject>`，type 用
  `feat / fix / refactor / perf / test / docs / build / ci / chore`。
- PR 标题同 commit 格式；正文按仓库 PR 模板填写（变更摘要、影响域、
  测试证据），没有适用内容写「不适用」，不要留空。
- 只提交自己验证过的文件，不要 `git add -A` 把无关改动带进来。
- 跳过 pre-commit 钩子（`--no-verify` /
  `NAVHUB_SKIP_PRECOMMIT=1`）必须在 commit message 里写明原因、
  红灯归属文件与自测内容（见 `docs/CODE-REVIEW.md` §4.2），
  否则会被直接拒绝。

## 风险分流（哪些改动审查更严）

以下区域属于高风险，PR 审查会更严、合入更慢，改动前建议先开 Issue
讨论方案：

- 鉴权与会话（`apps/api/src/auth*`、HMAC 身份签名、token 生命周期）
- 加密金库（`packages/core` E2EE）与密钥处理
- SSRF 防护与一切出站请求网关（`packages/ai`）
- 数据库 schema / 迁移 / DDL（`packages/store`）
- Docker 与部署编排（`docker/`）、GitHub Actions（`.github/workflows/`）
- `.env` 相关与生产配置面

低风险改动（文档、注释、测试补充、错别字）走快速通道：CI 全绿即可
合入。拿不准属于哪一档时，在 PR 里标注影响域，维护者会分流。

## 许可证

提交贡献即表示你同意你的贡献以仓库的 [MIT License](LICENSE) 发布。
前端基底派生自开源项目 NavSphere（MIT），保留其原始版权声明。
