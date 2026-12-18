# SEO 部署后收录验收脚本（2026-12-18，每小时维护轮次）

> Issue #844 切片：SEO 第一优先第 1 项「部署解锁 + 收录数据回路」。
> 认领：fixall 04:17 评论 7819608261（当时阻塞未落地），每小时维护 04:28 评论 7820060358 接续。
> 基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`。流量/收录读数无数据源，不估算。

## 为什么需要它

线上仍是旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，与 main 分叉，
83 个 PR 待用户验收。用户重部署后，需要一条命令回答三件事：
新版本真的上线了吗（build SHA）、规范域名口径没被改坏吗
（apex→www、canonical/og:url 同源）、收录回路通吗
（robots 双 sitemap、sitemap 同 host、/search noindex、验证 meta、IndexNow key）。
既有 `scripts/seo-audit.mjs` 查页面级收录底线（抽样页 title/OG/JSON-LD），
不查部署身份；本脚本补这一段，部署后两个都跑。

## 交付

- `scripts/lib/seo-postdeploy-check.mjs`：纯判定函数（可单测，无网络）。
- `scripts/seo-postdeploy-check.mjs`：只读 GET CLI，匿名、自有 UA、
  网络错误重试 2 次；不登录、不推送、不提交、不需要密钥。
- `scripts/seo-postdeploy-check.test.mjs`：纯函数守卫测试。

用法：

```bash
node scripts/seo-postdeploy-check.mjs --expect-build-sha=<目标 main SHA>
node scripts/seo-postdeploy-check.mjs --json        # 机器可读
node scripts/seo-postdeploy-check.mjs --skip-videos # 跳过 7MB+ videos sitemap
```

## 分级口径

- **fail（exit 1）**：阻断抓取/收录、造成 host 分裂或与已声明口径矛盾——
  apex 非单跳 301/308 或丢 path+query、首页非 200/带 noindex、
  canonical 非恰好一条或异 host、health build SHA 与期望不符、
  robots 全站 Disallow 或声明异 host sitemap、sitemap 空/低于下限/
  异 host/重复/混入 `/search`·`/api/`·`/admin`/超 50,000 条·50MB、
  /search 缺 noindex、IndexNow key 路由已配置但内容非法、软 404。
- **warn（exit 0）**：不阻断收录或有合法替代——站长验证 meta 缺失
  （DNS/文件验证合法）、GA 未见（GTM/同意模式下原始 HTML 可能没有）、
  og:url 缺失/异 host（只影响分享卡，但提示 SITE_URL 口径）、
  robots 缺 sitemap 声明、IndexNow key 未配置（404）、llms.txt 缺失
  （已判不做专项，不设门）、首页 HTML 超 1MB、未给期望 SHA。
- **exit 2**：网络层重试后仍无法判定，不把抖动误判成部署失败。

隐私口径：验证 meta 与 IndexNow key 只报有无/格式/长度，值永不进
输出与日志。sitemap 只看 `<loc>`，video thumbnail 外链不算异 host。
robots 只认 `*` 组全站封禁，具体 UA 组不误报。

依据（2026-12-18 检索一手来源）：Google Search Central canonical
（重定向与 rel=canonical 为强信号）、sitemap 指南（单文件
50MB/50,000 URL、绝对 URL、只列 canonical）、IndexNow 官方文档
（key 8–128 字符、keyLocation）、Open Graph 协议（og:url 为
canonical 永久 ID）。Bing/百度官方页本次未直接取到，验证方式按
仓库 `.env.example` 既有口径（五家 meta 名单）执行。

## 实测证据（2026-12-18 04:40 CST 前后，对线上旧部署只读运行）

- `--skip-videos --expect-build-sha=b3c421dc`：exit 0，
  13 过 / 2 警告 / 0 失败。sitemap 7,652 条全同 host；
  apex 301 保 path+query；canonical/og:url 均为 www；
  /search 带 noindex；IndexNow key 路由 200 格式合法；软 404 真 404。
- `--expect-build-sha=9a295695`（当前 main）：exit 1，唯一失败为
  health-build——线上仍是旧部署，脚本正确挡住「以为部署了」。
- 警告项即解锁清单：站长验证 meta 两次探测分别为 0/5 与 1/5
  （百度），探测结果不一致，部署后需复测并在站长平台确认验证状态；
  GA 标签未见。两者都不阻断收录，但收录数据回路（站长平台读数）
  依赖验证完成，仍属用户项（站长账号操作）。

## 边界与未做

- 不调用 IndexNow/百度推送（在途 PR #897/#894 的独立脚本负责），
  验收与推送解耦；不抓 `site:` 查询冒充收录量。
- 不全站爬取、不伪装 Googlebot；页面级深查归 seo-audit。
- 本轮未在本地克隆内运行仓库测试套件（执行环境限制，见 PR 说明）；
  纯函数以独立 harness 断言复核，CLI 对线上只读实跑两次。
  docs 三件套按生成器计数口径手工增量同步，合入前请以
  `gen-file-index` / `gen-docs-index` / `gen-docs-metrics` 重生成核对。
- PR 默认不合并，等用户验收。部署、nginx、站长账号、密钥、
  runner 恢复仍为用户项。
