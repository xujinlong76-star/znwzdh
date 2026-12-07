# Chromium 出站网络安全边界设计

状态：设计基线（不是已部署的安全控制）

日期：2026-12-07

## 1. 风险结论

当前截图采集有两条 Chromium 执行路径：

- `apps/api/src/screenshot-capture.ts` 通过外部 CDP 连接常驻浏览器。
- `apps/api/src/vision.ts` 在 API 进程内启动 Playwright Chromium。

两条路径都不能把 DNS 预检查等同于浏览器实际 socket 的目的地址约束。导航后再检查最终 URL 或 `Network.responseReceived` 属于事后检测；页面子资源、iframe、脚本、XHR/fetch、WebSocket 等也必须纳入同一出站策略。因此本设计不把 Playwright route、CDP 事件监听或导航前后 DNS lookup 作为最终安全边界。

## 2. 目标安全性质

对 Chromium 发起的每一个外部连接，必须满足：

1. 浏览器容器没有可直达公网的网络路径。
2. 浏览器只能连接专用 egress proxy；不能通过第二网卡、宿主机网关或 Docker 默认 bridge 绕过代理。
3. 代理解析目标 A/AAAA 记录，并拒绝 loopback、RFC1918、IPv4 link-local、IPv6 ULA/link-local、IPv4-mapped IPv6、未指定地址、多播、保留地址及云元数据地址。
4. 代理必须把实际 TCP 连接固定到本次校验过的解析结果，不能在校验后再次独立解析域名。
5. TLS CONNECT 的目标主机名、证书校验和 SNI 必须一致；禁止不安全 TLS 降级。
6. 所有导航、重定向及子资源请求均经过该代理。新目标域名必须重新解析和校验。
7. 代理不可用时浏览器请求失败关闭（fail closed），不能自动回退直连。
8. 管理 API 与 CDP 控制通道不暴露给公网或不可信容器。

## 3. 目标网络拓扑

```text
                 internal network (internal: true)
  +-------------+       +--------------------+
  | API         |------>| Browser Worker     |
  | screenshot  | CDP   | Chromium           |
  +-------------+       | no direct egress   |
                        +---------+----------+
                                  |
                                  | proxy-only network
                                  v
                        +--------------------+
                        | Egress Proxy       |
                        | internal + egress  |
                        | DNS/IP policy      |
                        +---------+----------+
                                  |
                                  | external network
                                  v
                               Internet
```

约束：

- Browser Worker 只加入 internal network 与 proxy-only network；如果其加入任何能访问公网的网络，设计即失效。
- Egress Proxy 是唯一同时连接 internal 与 external 网络的组件。
- API 仅能访问 Browser Worker 的 CDP 内部地址，不应加入 proxy 的 external 网络。
- CDP 端口仅在 internal network 暴露，不发布宿主机端口。
- 不允许通过环境变量把 `HTTP_PROXY`/`HTTPS_PROXY` 留空后静默直连；Worker 启动时必须验证代理配置。
- Chromium 启动参数应明确设置 HTTP/HTTPS proxy，并通过浏览器策略/网络命名空间阻断绕过代理的 UDP/QUIC、直接 DNS、WebRTC 等路径。

## 4. 代理策略要求

推荐使用专用、可审计的 egress proxy 服务，而不是在应用层拼接 DNS 检查。代理实现必须证明：

- 解析器返回完整 A/AAAA 集合；只要目标解析结果中存在禁止地址，默认拒绝整个目标（避免 Happy Eyeballs 选择未审查地址）。
- 每次新连接使用已校验 IP；不能把域名 ACL 检查与后续 socket DNS lookup 分开。
- DNS 缓存键至少包含规范化 hostname、解析结果及 TTL；缓存过期后重新解析并重新校验。
- 禁止 IP literal 形式绕过域名策略；IPv4、IPv6、带方括号 IPv6、整数/八进制/十六进制 IPv4 表示均须有测试。
- HTTPS CONNECT 只允许标准端口（默认 443；额外端口必须显式配置白名单）。
- 禁止代理自身访问内部管理端口、Docker socket、宿主机管理地址及云元数据服务。
- 代理管理接口、metrics 和日志不得对公网开放；日志记录请求域名、拒绝原因、解析 IP、策略版本，不记录 URL query 或敏感头。

普通 HTTP CONNECT 代理无法检查加密 TLS 会话内的 URL path；这不是本设计的目标。它必须保证每个实际网络连接的目标 IP 安全。若业务未来要求按 HTTPS 路径过滤，需要单独评估 TLS interception 的隐私、证书信任和运维成本，不应默认引入 MITM。

## 5. 迁移顺序

### 阶段 A：收敛入口

- 为截图和 vision 定义统一的 Browser Worker 接口。
- 生产环境拒绝在 API 进程内直接启动未隔离 Chromium。
- 旧 CDP 配置仅作为过渡入口；必须明确标记为不满足强制 egress 安全要求。
- 关闭 `allowPrivate` 的生产配置入口或限制为受控测试环境；不能让普通调用者自行打开。

### 阶段 B：部署网络边界

- 增加 Browser Worker 镜像与专用 internal network。
- 增加 Egress Proxy 镜像、最小配置与健康检查。
- Browser Worker 只允许访问代理与 API/CDP 控制面；网络策略阻断 direct egress。
- 在 compose 中用显式 network attachment 表达隔离，不依赖注释或环境变量约定。

### 阶段 C：安全验收

- 从 Worker 容器内尝试访问 loopback、RFC1918、link-local、IPv6 ULA、Docker 网关、宿主机、云 metadata，全部必须失败。
- 从 Worker 容器内直接解析 DNS、直连外网 IP、使用 UDP/QUIC、连接 WebSocket，确认绕过路径被阻断或受代理策略约束。
- 使用可控 DNS 测试服务器模拟 public -> private rebinding，证明代理实际连接的是校验 IP 或拒绝连接。
- 页面测试必须覆盖主文档 30x、跨域 iframe、图片、脚本、XHR/fetch、WebSocket、Service Worker、下载及弹窗。
- 同时运行 API 内 vision 路径和 CDP 截图路径，确认它们都只能调用隔离 Worker。
- 代理停止、DNS 失败、解析返回混合公私网地址时必须 fail closed。
- 运行时检查容器网络 attachment 和路由表，不能只靠配置文件静态审查。

## 6. 必须新增的自动化测试

| 测试层 | 必测场景 | 通过标准 |
|---|---|---|
| Proxy unit | IPv4/IPv6 地址分类、IP literal 变体 | 禁止地址全部拒绝 |
| Proxy integration | DNS rebinding、混合 A/AAAA | 不连接禁止 IP |
| Network integration | Worker direct egress、直连 DNS、UDP | 无代理路径不可达 |
| Browser E2E | 子资源、iframe、重定向、WebSocket | 所有连接均被代理策略记录 |
| Fail-closed | proxy down、DNS timeout、无可用安全 IP | 请求失败，不直连 |
| Deployment | Compose 网络与端口检查 | Worker 无公网直连，CDP 不公开 |

## 7. 上线门槛

以下条件全部满足前，不得宣称 Chromium SSRF P0 已修复：

- [ ] 两条 Chromium 启动路径统一迁移到隔离 Worker。
- [ ] Worker 不存在公网直连网络路径。
- [ ] 代理将 DNS 校验结果绑定到实际 socket 连接。
- [ ] 所有子资源与重定向都经过同一策略。
- [ ] DNS rebinding 集成测试通过。
- [ ] IPv4/IPv6 私网与 metadata 测试通过。
- [ ] proxy down 时 fail-closed 测试通过。
- [ ] CI 包含上述测试，部署文档与 compose 拓扑一致。

## 8. 当前状态说明

本文件只记录威胁模型、目标拓扑和验收标准，不代表已经部署 Browser Worker 或 Egress Proxy。当前仓库的导航前 DNS 检查、导航后 URL 检查及 CDP Document IP 复核均不能单独满足上述门槛。未完成网络隔离前，Chromium SSRF 风险仍然开放。
