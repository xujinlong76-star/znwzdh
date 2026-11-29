# next → 16.4.6 升级冻结方案 rev2（2026-11-28）

> 作者：架构师 ｜ 性质：冻结方案（不含代码/依赖改动）｜ 依据：`docs/arch/next-compression-defect-2026-11-28.md`
> 本单边界：由总管派单授权写入 `docs/arch/`；**不碰** `pnpm-lock.yaml`、不跑 `pnpm install`、不改任何 `package.json`。
> rev2 修正：HEAD 是「半截升级」——`overrides: next` 是压制者而非被压制者；只改 `package.json` 完全无效。
> 升级性质：patch 级修复，不是引入新依赖，无需新 ADR；缺陷根因已落上述证据文档。

## 0. 结论摘要

- 方向：**解除 `overrides: next`，让 16.4.6 真正装上**，修掉 route handler 零压缩（实测 23.05MB → 3.73MB，省 19.3MB）。
- **HEAD（`e3977bb4`）是半截升级**：两个 `package.json` 声明 16.4.6，override 压回 16.4.5，lock 的 `specifier` 被改写成 16.4.5（`git show HEAD:pnpm-lock.yaml:238-239`），磁盘实装 16.4.5 ⇒ 缺陷在 HEAD 上同样活着。工作树把声明改成 16.4.5 是「让撒谎的声明变诚实」，但方向与 HEAD 相反（收敛期红线，总管已上报，本单不照改）。正确第三条路＝解除 override + 声明恢复 16.4.6 + 重解析 lock。
- `minimumReleaseAgeExclude` 与 `overrides: next`：**全删**（10 条 exclude 清空留空数组、override 行删除），不改成 16.4.6；三条核查证据见 §3。
- `overrides: next`：**删除**（非改成 16.4.6），同时删台账行；总管「删除」的判断核实成立：台账 `pnpm-workspace.yaml:79` 写它存在的唯一理由是与 exclude 绑定，exclude 已判全删；next-auth/next-themes 原始 peer 原生接受 16.4.6（§3.3）。唯一例外：`pnpm why next` 举证第二份 next。
- **前置条件**：用户批准 `pnpm install` 重解析 lock（不可逆性中等，总管已明确不自动执行）；前端隔离实证降为交叉验证，不作启动门。

- 验收：`vary` 含 `Accept-Encoding` + `content-encoding: gzip` + wire 落到 gzip6 值附近 + **lock/磁盘版本三处实证**（§6.4），缺一不算升级成功；验收端点先按 §5.5 三层前提筛选。
- 回滚：团队红线禁 `git checkout/restore/reset`，**禁止照抄** `docs/security/dependabot-upgrade-checklist.md:109`；回滚目标是「工作树现状的诚实 16.4.5」，**绝不回 HEAD 的半截状态**（§7）。

## 1. 问题与依据

缺陷根因与实测见 `docs/arch/next-compression-defect-2026-11-28.md:41-95`：16.4.5 的 `NodeNextResponse.appendHeader` 把单值 `Content-Type` 存成单元素数组，内置 compression 中间件 `shouldCompress` 拿到非字符串直接跳过，连 `Vary: Accept-Encoding` 都不加。上游 PR #101220 → backport #101280 随 16.4.6 发布（合并 2026-11-06，npm 时间戳 2026-11-09T20:33:38.821Z，距本次 19 天）。

证据文档 §3.5（`docs/arch/next-compression-defect-2026-11-28.md:98-112`）已有 AB 对照实证：同一份 180,791B payload，16.4.5 header 形态 → `enc=NONE` wire=180,791；16.4.6 header 形态 → `enc=gzip` wire=15,458（-91.4%）。本方案不重复该实证，等前端隔离目录的**整项目版本对照**结果。

## 1.5 因果链：为什么只改 `package.json` 无效（rev2 核心）

| 层 | HEAD（`e3977bb4`）事实 | 证据 |
|---|---|---|
| 声明 | `apps/web/package.json:61` 与 `apps/web-overlay/package.json:61` = `"next": "16.4.6"`；`:87` = `"eslint-config-next": "16.4.6"` | `git show HEAD:apps/web/package.json` |
| 压制 | `pnpm-workspace.yaml:119` = `next: 16.4.5`（overrides，**压制者**）；`:79` 台账写 `next 16.4.2`（工作树已被改成 16.4.5） | `git show HEAD:pnpm-workspace.yaml` |
| 结果 | `pnpm-lock.yaml:238` `specifier: 16.4.5` / `:239` `version: 16.4.5`；`:18` overrides `next: 16.4.5` | `git show HEAD:pnpm-lock.yaml` |
| 对照 | 同 lock `:311-312` `eslint-config-next` specifier/version **都是 16.4.6**，`:1251` `@next/eslint-plugin-next@16.4.6` 真装上 | 同上 |

**因果**：pnpm `overrides` 优先级高于 `package.json`，会把解析出的 specifier 直接改写成 override 值。HEAD 是「声明 16.4.6、实装 16.4.5」的假绿，压缩缺陷在 HEAD 上依旧活着。`eslint-config-next` 16.4.6 真装上没报错，是 16.4.6 与 `eslint@10.15.0`/`typescript@5.9.3` 兼容的旁证——唯一被拦的是 next 本体。

**工作树方向冲突**：`git diff HEAD -- apps/web/package.json apps/web-overlay/package.json` 有 4 处 `16.4.6 → 16.4.5`。方向与 HEAD 相反，按收敛期红线上报而不照改；但这次「相反」不是把已修复改坏，而是把从未生效的声明改成诚实的：HEAD 声明撒谎、工作树一致但缺陷还在。正确第三条路＝解除 override + 声明恢复 16.4.6（= HEAD 值，与其同向）+ 重解析 lock。升级完成后这两个文件 `git diff HEAD` 应为空，**这是预期状态，不是漏改**（§6.4）。

## 2. 联动清单（钉版全部位置，逐处可执行）

总管上一单列的清单漏了压制者本身。完整 6 处 + lock 重解析；漏一处 `--frozen-lockfile` 就报 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` 或装出假绿。

| # | 位置 | 现状 | 目标 | 本单是否改 |
|---|---|---|---|---|
| 1 | `pnpm-workspace.yaml:119` | `next: 16.4.5`（overrides，**压制者**） | **删除该行**（非改 16.4.6） | 否（只冻结） |
| 2 | `pnpm-workspace.yaml:52-62` | exclude 10 条 16.4.5 | 条目全删，键留 `[]` | 否 |
| 3 | `pnpm-workspace.yaml:79` | 台账 `next 16.4.2 硬钉…2027-03-31`（工作树已改成 16.4.5） | 整行删除，或写「已解除（2026-11-28，升 16.4.6）」 | 否 |
| 4 | `apps/web/package.json:61,87` + `apps/web-overlay/package.json:61,87` | HEAD 16.4.6 / 工作树 16.4.5 | **恢复 16.4.6**（与 HEAD 同向，git 无净改动） | 否 |

| 5 | `README.md:135` | 「Next.js 16.4.5」 | 「Next.js 16.4.6」 | 否 |
| 6 | `docs/security/dependabot-upgrade-checklist.md:77` | 台账口径列「next 16.4.5」 | 「next 16.4.6」或从清单移除 | 否 |
| 7（补漏） | `.npmrc:14-15` | HEAD 注释写「当前只有 next 16.4.2…被 backport 标签固定，不含未来补丁」 | **整段改写、不带任何具体版本号**：如「如未来需解除某包发布延迟，先读 pnpm-workspace.yaml 的 minimumReleaseAgeExclude；例外清单复核到期日写在 overrides 台账」 | 否 |

| 8（不改，工具生成） | `pnpm-lock.yaml` | `:238 specifier: 16.4.5` / `:239 version: 16.4.5` | 两者都变 16.4.6 | 禁手改，只跑 `pnpm install` |

`docker/Dockerfile.web:21-27`、`docker/Dockerfile.web.slim:20-24` 均 `COPY pnpm-lock.yaml pnpm-workspace.yaml` 后 `--frozen-lockfile`，不写死版本号，无需改；`docker/Dockerfile.api:35-43` 的注释已说明 overrides 唯一事实源在 workspace 配置，同样无需改。根 `Dockerfile:23-31` 已废弃（`Dockerfile:1-10`），不在链路内。

## 3. 判断一：`minimumReleaseAgeExclude` 的 10 条怎么处理（结论：全删）

**单一结论：删掉全部 10 条条目，保留空键 `minimumReleaseAgeExclude: []`；绝不改成 16.4.6。** 总管要求「要么全删要么改版本号」二选一，这里选全删（清空清单）；键本身保留为空数组是配置健壮性措施（§3.4 第 4 点），不与结论矛盾。

### 3.1 核查证据①：16.4.6 的 10 个钉版对象是否都已发版

对 `.npmrc:2` 镜像源 `https://registry.npmmirror.com` 逐个查询 `versions` 与 `time`（`node -e https.get(...)` 取 `j.versions["16.4.6"]` 与 `j.time["16.4.6"]`），10/10 全部存在，发布时刻集中在 2026-11-09T20:21:39.124Z 至 2026-11-09T20:33:38.821Z：

| 包 | 16.4.6 发布时间 | 包 | 16.4.6 发布时间 |
|---|---|---|---|
| next | 2026-11-09T20:33:38.821Z | @next/env | 2026-11-09T20:22:29.994Z |
| @next/swc-darwin-arm64 | 2026-11-09T20:21:39.124Z | @next/swc-darwin-x64 | 2026-11-09T20:22:08.694Z |
| @next/swc-linux-arm64-gnu | 2026-11-09T20:22:22.360Z | @next/swc-linux-arm64-musl | 2026-11-09T20:22:07.120Z |
| @next/swc-linux-x64-gnu | 2026-11-09T20:24:13.931Z | @next/swc-linux-x64-musl | 2026-11-09T20:21:57.396Z |
| @next/swc-win32-arm64-msvc | 2026-11-09T20:23:48.766Z | @next/swc-win32-x64-msvc | 2026-11-09T20:27:29.464Z |

**没有任何平台包缺失**：macOS/ARM、win32、CI 的 linux-x64-gnu 都有 16.4.6 二进制。总管清单写「8 条 swc」，实际 `@next/env` 也是钉版对象（`pnpm-workspace.yaml:53`），共 10 条，已全部核实。另查 `next@16.4.6` 的 `optionalDependencies` 声明的 8 个 `@next/swc-*` 版本号全部是精确 `16.4.6`，与上述发版一一对应。

### 3.2 核查证据②：删 exclude 会不会触发 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`

**不会，前提是升级那次 `pnpm install` 不用 `--frozen-lockfile`，并用新生成的 lockfile 走 Docker。**

- `pnpm-workspace.yaml:88-91` 与 `docker/Dockerfile.api:35-43` 记载的坑，触发条件是「改了配置文件却沿用旧 lockfile 再跑 `--frozen-lockfile`」。这是步骤错误，不是 exclude 本身的结论。
- `.npmrc:16` 明确「frozen-lockfile 安装使用锁定的精确版本，不受 minimumReleaseAge 影响；仅在解析新版本时生效」。删 exclude 只影响**重新解析那一次**，不改 lockfile 结构；新 install 生成的 lockfile 与配置一致后，frozen 安装不读 exclude。
- `docker/Dockerfile.web:21-27`、`docker/Dockerfile.web.slim:20-24`、`docker/Dockerfile.api:35-43` 都是 `COPY` 新 `pnpm-lock.yaml` + `pnpm-workspace.yaml` 后 `--frozen-lockfile`，不写死版本号，配置-matched 后不会报 mismatch。
- 反例警示：若只改 7 处配置、不重新解析 lockfile 就拿去 Docker `--frozen-lockfile`，无论 exclude 删还是改成 16.4.6 都会报 mismatch——升级步骤 §5 第 3 步就是为拦这个。

### 3.3 核查证据③：`overrides: next` 解除对 `next-auth` peer 解析的影响

**无影响，可以一并删。**

- 当前 lockfile 的 `pnpm-lock.yaml:4230`、`4244` 显示 `next-auth@5.0.0-beta.32` 要求 `next: 16.4.5`、`next-themes@0.2.1` 要求 `next: 16.4.5`——这是 override 生效后锁文件里的**解析结果**，不是包作者声明的原始 range。
- 直接查镜像 registry 的 `versions["5.0.0-beta.32"].peerDependencies`：`next-auth` 真实声明 `next: ^14.0.0-0 || ^15.0.0 || ^16.0.0`；`next-themes@0.2.1` 真实声明 `next: *`。两者**原生接受 16.4.6**，不存在 peer 冲突。
- `pnpm-lock.yaml:9255` 的解析键 `next-auth@5.0.0-beta.32(next@16.4.5(...))` 与 importer `:242` 会在新 install 中变成 `(next@16.4.6(...))`，工具自动生成；`.npmrc:10` 的 `strict-peer-dependencies=false` 是第二重兜底。
- 保留 override 反而危险：其优先级高于 `package.json`，两处不同步时会把 16.4.6 悄悄解析回 16.4.5（假绿）。因此与台账 `pnpm-workspace.yaml:79` 行一并删除。

### 3.4 为什么选「全删」而不是「改成 16.4.6」

1. 目的失效：`.npmrc:12-15` 的用途是「只装发布满 24h 的版本，挡刚发布即投毒」，16.4.6 已过 19 天；改成 16.4.6 等于让已过安全期的版本无谓绕过供应链门，纯负收益。其注释「当前只排除 next」已过期两轮（16.4.2→16.4.5→16.4.6），全删 exclude 后这句话本身不再成立，必须整段改写且**不带任何具体版本号**，否则下一轮同类事故会照着旧注释误判（总管本轮要求）。
2. 精确匹配无效：条目是精确版本（如 `@next/swc-linux-x64-gnu@16.4.5`），留着也不匹配 16.4.6，升级后是纯残留。
3. frozen 不读：`.npmrc:16` 明确 frozen 安装不受该机制影响，升级后对日常 CI/Docker 零作用。
4. 键保留：YAML 键无值会解析成 `null`，部分 pnpm 版本对非数组值报配置错误；留 `[]` 零风险，也便于未来真有「不足 24h 必须装」的包时按原格式加回。

## 4. `overrides: next` 是压制者（红线教训）

**核实结论：总管「删除」的判断成立——删除 `pnpm-workspace.yaml:119` 与台账 `:79` 行；不改成 16.4.6。** 例外只有一种：`pnpm why next` 举证第二份 next 版本，此时暂留并写明举证。

依据一（台账自述）：`pnpm-workspace.yaml:79` 写的依据是「硬钉：与 minimumReleaseAgeExclude 平台包绑定」。§3 已判定 exclude 整段删除，这条依据随之消失。台账机制的说明（`pnpm-workspace.yaml:65-71`）明确「到期复核上游是否已发修复版，能解除就解除；到期未复核视为技术债」。

依据二（明文要求）：`docs/security/dependabot-upgrade-checklist.md:80-81`「若某条旧 override 的上游已发修复版且本轮升级覆盖了它，顺手解除（删 override 行 + 台账行），不要留着过期钉版」。16.4.6 正是覆盖了 16.4.5 的修复版。

依据三（钉版陷阱，已被 HEAD 证实）：pnpm overrides 优先级高于 `package.json` 声明。HEAD 两个 `package.json` 改成 `16.4.6` 而 override 仍写 `16.4.5`，lock 的 specifier/version 双双被改写成 16.4.5（`pnpm-lock.yaml:238-239`），构建看似成功、缺陷依然存在——这是已发生的假绿，不是假设。留着它就必须永远同步两处，违背台账「减少维护负担」的初衷。删除后版本由两个 `package.json:61` 单独决定，单一事实源。

风险与例外：删 override 后，若某传递依赖声明了不同的 next range，理论上可能解析出第二份 next。从 `pnpm-lock.yaml:242-245` 看 `next-auth@5.0.0-beta.32` 与 `next-themes@0.2.1` 都是 peer 依赖，由根版本满足，不会独立引入。执行时必须在 `apps/web` 目录用 `pnpm why next` 确认全仓只有一个版本（16.4.6）；若出现第二份，暂留 override 并把举证写进台账，再单独评估。

## 5. 执行顺序（用户批准 `pnpm install` 后才启动）

1. 逐处改 §2 表 #1–#7（含 `.npmrc` 注释、台账、两个 `package.json` 恢复 16.4.6）；#8 `pnpm-lock.yaml` 不动。
2. **`pnpm install` 重新解析**（**禁止 `--frozen-lockfile`**：old lock 还是 16.4.5，frozen 会拒绝或保留旧版）。此步生成新 lock，属破坏性依赖变更，须用户批准。
3. 按 §6.4 核 lock/磁盘版本实证；任一不对即停，不带疑点往下走。
4. `pnpm why next` 在 `apps/web` 目录下确认为单一 16.4.6（§3.3 例外闸门；根目录返回空不算数）。
5. `pnpm install --frozen-lockfile` 复跑一次，确认新 lockfile 与清单一致（模拟 CI/镜像）。
6. 生产构建（`next build`）四件套齐全后再量测，**不许读半成品 BUILD_ID 残骸**（ADR-0007）。
7. 按 §6 取证；任一红即按 §7 回滚。前端隔离目录实证作为交叉验证并行推进，不作启动门。

## 5.5 压缩生效的三层前提（验收必读，防「升了版怎么还不压」误判）

1. **应用层**：Next 的 compression 中间件要装（`next.config.js` 没关 `compress` ⇒ 满足）。
2. **header 形态层**：`Content-Type` 必须是字符串（**16.4.5 不满足，这是本次缺陷**；16.4.6 修复此层）。
3. **语义层**：`Cache-Control` 不得含 `no-transform`、响应不得已带 `content-encoding`（合法跳过，非缺陷）。

16.4.6 只解决第 2 层。第 3 层会长期存在且**行为正确**：

- web 侧唯一 `no-transform` 在 `apps/web-overlay/src/app/api/hub/[...path]/route.ts:349`（SSE 分支，`:340 isStreamingContentType`）。
- 中枢侧唯一 `no-transform` 在 `apps/api/src/routes/shared.ts:245`（`setupSseStream()`，配合 `apps/api/src/http-compression.ts:39` 排除 event-stream；后端工程师本轮 `git grep -n "no-transform" -- apps/api/src` 命中数 1）。
- 中枢压缩响应（`apps/api/src/http-compression.ts:78-115`）已正确发 `content-encoding: gzip` + 累加 `Vary: accept-encoding`（`:107-110` 不覆盖 CORS 的 `Vary: Origin`）+ 删 `content-length`（`:112`）；经 `/api/hub/*` 透传 `vary` 后，16.4.6 的 already-encoded 跳过让 web 层不再压一次——这是正确的双层协作，**不能拿它当升级验收对象**。
- 中枢非 SSE 的大 JSON 端点缓存头均不含 `no-transform`（`apps/api/src/server.ts:458-492` 统一生成）：`/api/videos` 与 `/api/videos/:id` 是 `private, max-age=30`（`routes/videos.ts:162,238`）、`/api/storage` 是 `private, no-cache`（`routes/navsphere.ts:45-48`）、`/api/search` 是 `private, max-age=20`（`routes/search.ts:104`）、`/api/sites` 是 `private, max-age=60`（`routes/sites.ts:54`）。

⇒ **验收对象必须是既不带 `no-transform`、也不带 `content-encoding` 的端点**（建议 `/api/videos?view=index`；SSE 与中枢已压缩响应一律避开），否则会把正确行为误判成修复无效。

## 6. 验证清单（缺一不可，不许只贴「构建成功」）

### 6.1 构建完整性（ADR-0007）

贴 `BUILD_ID` + `preview-props.json` + `export-marker.json` + `required-server-files.json` 四件齐全与 mtime 时序新鲜；再贴 `git status --porcelain --untracked-files=all -- apps/web-overlay/src` 的脏文件数（团队纪律：报 wire 数字必须带这两样）。中枢 8787 需先起（否则 `sitemap.ts:174` 抛错留下半成品构建）。

### 6.2 压缩指纹（主判据）

对同一构建、同一份中枢数据，逐路由贴 `status / vary / content-encoding / wire` 四项：

| 路由 | 16.4.5 实测 wire | 16.4.6 期望 wire（gzip6 基准） | 必过判据 |
|---|---|---|---|
| `/api/videos?view=index` | 929,019 | ≈291,718 | `vary` 含 `Accept-Encoding` 且 `content-encoding: gzip` |
| `/api/videos?compact=1` | 10,836,616 | ≈1,699,064 | 同上 |
| `/api/videos` | 9,631,042 | ≈1,393,507 | 同上 |
| `/sitemap.xml` | 1,017,809 | ≈128,973 | 同上 |
| `/api/hub/search?q=python` | 41,731 | ≈5,082 | 同上 |
| `/`（HTML 对照） | gzip 641,387 | 应保持 gzip，不回退 | 防回归 |

**指纹判据优先于体积**：`vary` 里有没有 `Accept-Encoding` 比看 `content-encoding` 更早暴露问题（证据文档 `:94-95`）。wire 允许与 gzip6 基准有 ±5% 实现差异，但不许仍等于明文值。

量测命令（照抄 `docs/arch/next-compression-defect-2026-11-28.md:174-176`，端口按实际改）：

```powershell
node -e "const h=require('http'),z=require('zlib');for(const p of ['/','/videos/player','/api/videos?view=index','/sitemap.xml']){h.get({host:'127.0.0.1',port:3005,path:p,headers:{'accept-encoding':'gzip, br'}},r=>{const c=[];r.on('data',d=>c.push(d));r.on('end',()=>{const b=Buffer.concat(c);let raw=b;try{raw=zlib.gunzipSync(b)}catch(e){}const g=zlib.gzipSync(raw,{level:6}).length;console.log(p,'wire='+b.length,'gzip6='+g,'enc='+(r.headers['content-encoding']||'NONE'),'vary='+(r.headers['vary']||'-'))})})}"
```

### 6.3 回归门禁

`pnpm install --frozen-lockfile`、`pnpm audit --prod --audit-level high`、`pnpm typecheck`、`pnpm test`、`pnpm build`、Playwright E2E，口径见 `docs/security/dependabot-upgrade-checklist.md:83-108`。patch 升级不豁免任何一项。

### 6.4 lock 重解析实证（总管硬要求：只贴「install 成功」不算证据）

`pnpm install` 后五条全贴，缺一不算升级成功：

1. `grep -n -A2 "^  next:" pnpm-lock.yaml` 的 importer 段：`specifier: 16.4.6` **且** `version: 16.4.6(...)` 同时成立（HEAD 是 16.4.5/16.4.5，见 `git show HEAD:pnpm-lock.yaml:238-239`）。
2. `git show HEAD:pnpm-lock.yaml:18` 的 overrides `next: 16.4.5` 在新 lock 中**消失**（本方案要求删除 override）。
3. `ls node_modules/.pnpm/ | grep next@16.4.6`（项目根运行）至少有 next 本体与 8 个 `@next/swc-*@16.4.6` 平台包命中；`node_modules/.pnpm/next@16.4.5*/` 不再被 `apps/web` 引用。
4. `node -e "console.log(require('./apps/web/node_modules/next/package.json').version)"` 输出 `16.4.6`。**路径必须是 `apps/web/node_modules/next`**：本仓根目录没有 next（根 `node_modules/next/package.json` 为 MISSING），next 实际装在 `apps/web/node_modules/next`（当前 16.4.5，`apps/web/node_modules/next/package.json:3`）；写根路径会 MODULE_NOT_FOUND，被误判成升级失败。
5. `pnpm why next` **必须在 `apps/web` 目录下运行**（在该目录执行 `pnpm why next`）。从项目根运行大概率返回空（根不是 next 的安装点），**返回空不等于验收通过，也不等于没有第二份 next**；只看第 3、4 条的磁盘实证。若出现第二份，按 §3.3 例外处理。

注意：升级完成后 `git diff HEAD -- apps/web/package.json apps/web-overlay/package.json` 应为空（工作树从 16.4.5 改回 HEAD 的 16.4.6），**这是预期状态，不是漏改**；真正的变化在 §2 表 #1–#3、#7 与 lock。

隔离预演（总管在 `%TEMP%` 副本上跑通，非主仓事实）：删 override 与 exclude 10 条、两个 `package.json` 设 16.4.6 后 `pnpm install --lockfile-only --ignore-scripts` EXIT=0（supply-chain 1019 entries / 22.6s），新 lock 的 `specifier` 与 `version` 全是 16.4.6、含 16.4.5=false，8 个平台包 integrity 全解析；**lock 自身变动只有 72+/62−（134 行、10689→10699），全是版本串**，工作树此前 243 行 diff 是既有收敛期改动，与本次升级无关。此证据支持「134 行变动」的预期，但主仓实测仍以执行后 §6.4 为准。

## 7. 回滚方案

### 7.1 红线警告

`docs/security/dependabot-upgrade-checklist.md:109` 给的回滚命令是 `git checkout -- pnpm-lock.yaml pnpm-workspace.yaml` + 对应 `package.json`。**本仓禁止照抄**：共享工作树有大量未提交改动（含他人并行单），`git checkout` 会连带抹掉他人工作；团队红线明禁 `git stash/checkout/restore/reset`。

### 7.2 回滚目标：工作树现状的「诚实 16.4.5」，绝不回 HEAD 的半截状态

HEAD（声明 16.4.6 / override 16.4.5 / 实装 16.4.5）是假绿，回滚**不是**回到 HEAD。目标是当前工作树的诚实状态：两个 `package.json` = 16.4.5、override = 16.4.5、exclude 10 条、台账 16.4.5、lock specifier/version = 16.4.5。

### 7.2.1 手工反向编辑（唯一允许路径）

1. 用 `edit` 工具逐处反向编辑 §2 表 #1–#7：重建 exclude 的 10 条 `@16.4.5`；恢复台账 `:79` 的 16.4.5；恢复 `overrides: next: 16.4.5`；两个 `package.json` 改回 16.4.5；`README.md:135`、`docs/security/dependabot-upgrade-checklist.md:77`、`.npmrc:14-15`（HEAD 原文 16.4.2）改回。
2. `pnpm install` 重新解析，让 lock 回到 16.4.5（lock 由工具生成，禁手改）；再 `pnpm install --frozen-lockfile` 复跑确认一致。
3. 全程禁 `git add/commit/push`；回滚完成贴逐处 diff 供终审。

### 7.3 反假绿判据：必须确认缺陷复现

回滚后**不许只确认「构建成功」**，必须证明缺陷回来了，否则可能是构建缓存或旧产物在骗人：

- `/api/videos?view=index` 的 `vary` **不含** `Accept-Encoding`；
- `content-encoding` 缺失（NONE）；
- wire 回到明文值：以 **`/api/videos?view=index`、3005 生产构建、`Accept-Encoding: gzip`、wire 口径（实际响应体字节）** 为准，16.4.5 实测 `929,019B`，升级后 gzip6 基准约 `291,718B`；换端点或换口径数字不同，不能拿别的数字对比。

三条同时成立才算真正回到 16.4.5 状态；任何一条不成立，说明回滚不完整，继续排查而不是宣布完成。

## 8. 影响面与风险

- 影响面：前端构建链（本地/CI/Docker 三处 `--frozen-lockfile`）、所有 route handler 与 XML 端点的传输体积、`video-content.tsx:118-148` 的静默预拉（每访 /videos 从 10.8MB 降到 ≈1.7MB）。业务源码零改动。
- 风险一：16.4.6 除该修复外还含其他 patch 变更，需靠 §6.3 全量门禁兜底，不看 CHANGELOG 就升等于盲升——执行前读 16.4.6 release note 的 Breaking changes 一节（`docs/security/dependabot-upgrade-checklist.md:117-118`）。
- 风险二：删 override 后出现第二份 next（见 §4 例外），在 `apps/web` 目录用 `pnpm why next` 拦截；从根运行返回空不代表没有第二份。
- 风险四：升级后仍有端点不压缩（SSE/`no-transform`/中枢已压缩响应），属 §5.5 第 3 层合法跳过，不计入升级失败；验收只验符合前提的端点。
- 风险三：exclude 删空键后 pnpm 配置解析异常，用 `pnpm install` 首跑拦截；异常则退回 `minimumReleaseAgeExclude: []` 外的显式空数组写法并复查 pnpm 版本。
- 风险五（rev2 新增）：两个 `package.json` 升级后与 HEAD 无净 diff，用 `git diff HEAD` 自查会误判「没改」；以 §6.4 lock/磁盘实证为准。
- 回滚成本：6 处手工反向编辑 + 一次重新解析，约 10 分钟；无数据结构变更、无迁移。

## 9. 与其他单的关系

- 与前端隔离实证（并行单）：作为交叉验证，不作启动门；其 `no-transform`/`no-store`/HEAD/Content-Length 边界结论回来后补进 §5.5。
- 与 `/videos` 预取改造：总管裁定顺序＝先压缩（19.3MB、零业务代码）→ 再取数时机（省 10.8MB/人）→ 最后页面字节；本方案是第一步的前置。
- 与首页 C2/C3 契约、四页瘦身：它们与传输压缩正交，产物不因升级作废；但升级落地前继续抠页面字节是低效的。
- 与 ADR-0007：构建完整性判据直接复用，不重定义。