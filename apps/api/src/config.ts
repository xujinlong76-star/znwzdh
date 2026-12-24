/**
 * 运行配置与环境装配模块 (Runtime Configuration & Environment Assembly)
 *
 * 架构支持双运行形态：
 *   - lite:     SQLite + sqlite-vec + FTS5（个人 / NAS / 容器单机零外部依赖运行）
 *   - standard: PostgreSQL + pgvector + tsvector（多节点 / 高并发生产环境）
 *
 * 外部依赖缺省策略：
 *   即便缺少 LLM API Key 或未下载本地向量权重，中枢服务仍将平稳启动并自动降级为
 *   混合启发式逻辑，保障核心导航与搜索的高可用性（具备完整自动化测试验证保护）。
 */

import { randomBytes } from "node:crypto";
import type { McpHostConfig } from "@navhub/core";
import { normalizeOriginAllowlist, parseOriginAllowlist } from "./cors-origins.ts";

export type NavHubMode = "lite" | "standard";

/**
 * 双写约束（评审 P2-3）：AppConfig 必须始终满足 MCP 宿主契约的配置面。
 *
 * 这两行不是运行时断言，而是**编译期**约束——McpHostConfig 是
 * packages/core/src/mcp-host.ts 里 api 与 mcp 共用的同一份声明。
 * 一旦 AppConfig 的对应字段少一个、或把类型改窄（例如 maxRedirects 从
 * number 变成 string），AppConfig 就不再可赋给 McpHostConfig，tsc 直接报错，
 * 而不是等 MCP 侧在运行期拿到 undefined。
 *
 * 为什么需要显式断言：apps/mcp 把 AppContext 直接当 McpHostContext 用，
 * 结构检查能挡住「少字段」，但挡不住 MCP 侧靠放宽类型（如 mode: string）
 * 让检查恒真 —— 收敛到同一份声明 + 这里的正反向断言，才能挡住两边同时改窄。
 */
type Satisfies<Base, Impl extends Base> = Impl;
type _McpHostFetchContract = Satisfies<McpHostConfig["fetch"], AppConfig["fetch"]>;
type _McpHostEmbeddingContract = Satisfies<McpHostConfig["embedding"], AppConfig["embedding"]>;

export interface AppConfig {
  mode: NavHubMode;
  port: number;
  host: string;
  publicUrl: string;
  sessionSecret: string;
  /**
   * 管理面静态委托凭据（可选）。
   *
   * 历史上 sessionSecret 同时充当「会话签名密钥」和「管理端 Bearer」，
   * 一旦 Web 侧泄露就等于拿到 admin。配置本项后优先使用独立凭据，
   * sessionSecret 仍保留兼容回退（轮换/拆除前不致断服）。
   */
  adminToken: string | null;
  sqlitePath: string;
  databaseUrl: string | null;
  /** 站点截图资产目录（U-5）：采集产物落盘处，/api/assets/screenshots 从这里读 */
  screenshotDir: string;
  /** 截图采集 CDP 端点（http://host:port 或 ws://…）；为空时 screenshot_capture 任务诚实跳过，批量采集走 scripts/screenshot-capture.mjs */
  screenshotCdpUrl: string | null;
  /** 截图采集允许私网目标（仅本地样本验证用，生产必须为 false） */
  screenshotAllowPrivate: boolean;
  /**
   * 应用内定时全量备份（scheduled_backup 任务）。
   *
   * dir 为 null 时按库文件同目录的 backups/ 子目录（PG 模式为 ./data/backups）。
   * intervalMs 是排期覆盖：任务运行器按「距上次入队满 intervalMs」触发，
   * 默认 24h；改它即改备份频率（管理端状态接口会如实展示生效值）。
   */
  backup: {
    dir: string | null;
    keepDaily: number;
    keepWeekly: number;
    intervalMs: number;
    /**
     * 双产出逻辑冷备（P1-5 线C）：物理快照之外同批产出 .nhbak.json v2 信封包。
     * 默认开启；NAVHUB_BACKUP_LOGICAL=0 可关（关后退回纯物理单产出）。
     */
    logical: boolean;
    /**
     * S3 兼容对象存储 sink（接口预留，P1-5 线C）：四项（endpoint/bucket/
     * accessKeyId/secretAccessKey）齐全才启用异地上传；全空 = 纯本地；
     * 半配置在备份运行时如实抛错，绝不假装已异地冗余。密钥只走 env，
     * 不落库、不进状态接口响应。
     */
    s3: {
      endpoint: string | null;
      bucket: string | null;
      region: string;
      accessKeyId: string | null;
      secretAccessKey: string | null;
      prefix: string;
    };
  };
  embedding: {
    model: string;
    endpoint: string;
    dtype: "q8" | "fp16" | "fp32" | "q4";
    cacheDir: string;
    dim: number;
    enabled: boolean;
    useWorker: boolean;
    /** 是否允许从 endpoint 下载模型（默认关，只用本地缓存；A2-7） */
    allowRemote: boolean;
    /** allowRemote 时允许的下载主机名白名单（逗号分隔 env 解析） */
    allowedRemoteHosts: string[];
    /** 调度器在途上限（默认 2，2 核机口径；NAVHUB_EMBED_MAX_INFLIGHT） */
    maxInFlight: number;
    /** interactive 排队上限（默认 16；NAVHUB_EMBED_INTERACTIVE_QUEUE_MAX） */
    interactiveQueueMax: number;
    /** background 排队上限（默认 64；NAVHUB_EMBED_BACKGROUND_QUEUE_MAX） */
    backgroundQueueMax: number;
  };
  llm: {
    /** 展示名（管理端/健康检查用） */
    name: string;
    baseUrl: string;
    apiKey: string | null;
    model: string;
    timeoutMs: number;
    temperature: number;
    maxTokens: number;
    /** JSON 约束策略：auto 时遇不支持 response_format 的端点自动去参重试 */
    jsonMode: "auto" | "response_format" | "prompt";
    /** 允许模型端点指向内网（本地 Ollama）；仅系统级配置可开启 */
    allowPrivateNetwork: boolean;
    /**
     * 深度思考（部分 OpenAI 兼容端点的 chat_template_kwargs.enable_thinking）。
     * 产品决策（2026-10-19）：全站默认开启 —— 复杂任务质量优先；
     * 富化类批量场景可在系统级配置里关掉以省 token。
     */
    thinking: boolean;
    /** 独立密钥加密口令（不设则回退 sessionSecret） */
    secretsKey: string | null;
    /** 测试装配注入；环境变量与用户配置均不能设置，生产默认走安全出口。 */
    fetchImpl?: typeof fetch;
  };
  fetch: {
    timeoutMs: number;
    maxBytes: number;
    maxRedirects: number;
    allowPrivateNetworks: boolean;
    userAgent: string;
  };
  corsOrigins: string[];
  /**
   * `false` 不读 X-Forwarded-For；`true` 信任整条链（取最左值，客户端可伪造）；
   * 字符串 = 可信代理网段列表（proxy-addr 语法，防伪造的正确配法）。见 trustProxyMode。
   */
  trustProxy: boolean | string;
  /**
   * 是否对管理面强制 Bearer token 鉴权
   * 默认 false（开放模式）：个人 / NAS 部署零配置可用
   */
  authRequired: boolean;
  /**
   * 引导 token（内存明文比对）：解决「开启鉴权后库内尚无 token」的初始引导问题
   */
  bootstrapToken: string | null;
  /**
   * 终端用户身份的 HMAC 签名密钥（可选）。
   *
   * 身份（userId/anonId）是纯字符串，任何持票人都能自称任何身份（IDOR）。
   * 配置本项后，带身份的请求必须携带 x-navhub-identity-signature =
   * HMAC-SHA256(secret, identity)，由前端 /api/hub/* 代理附带。
   * 不配置时行为与历史版本完全一致（零回归，可灰度）。
   */
  identitySecret: string | null;
  /**
   * 关闭身份签名的 v1 兼容回退（默认 true = 只认 v2/v3）。
   *
   * v1 签名是恒定值，可被无限重放；v2 引入时间戳 + nonce。代理已全部升级后
   * 置 1，仅接受 v2 三件套——否则攻击者可剥掉 v2 头退回 v1，重放防护形同虚设。
   * R05（2026-12-05 安全审计）：默认值由 false 改为 true——BFF 代理同时签发
   * v1/v2/v3 三代头，严格模式只认 v2/v3，代理流程不受影响；仅 v1 的直连
   * 客户端会被 401，需显式设 NAVHUB_IDENTITY_SIGNATURE_STRICT=0 才能退回兼容窗口。
   */
  identitySignatureStrict: boolean;
  /**
   * 生产开放模式的单一显式开关（R04，2026-12-05 安全审计收尾）。
   *
   * 置 1 即同时承认两件事：① 回环 publicUrl 下的开放模式（旧开关
   * NAVHUB_ALLOW_INSECURE_LOCALHOST=1）；② 无签名身份（旧开关
   * NAVHUB_ALLOW_UNSIGNED_IDENTITY=1）。两个旧开关仍可用（已废弃，见下），
   * 但新部署只应设这一个；置 1 时启动日志打一条警告（见 loadConfig）。
   */
  allowOpenMode: boolean;
  /**
   * 生产开放模式显式承认「身份未签名」（默认 false）。
   * NODE_ENV=production 且 authRequired=false 时，identitySecret 为空且本项未开
   * ⇒ 中枢拒绝启动（见 security-readiness.ts）；内网 / NAS 部署可显式设 1 退回历史行为。
   * 已废弃：由 NAVHUB_ALLOW_OPEN_MODE=1 替代；保留仅为兼容已按旧开关部署的
   * 存量环境（仍生效，但启动时打一条迁移警告）。新部署不要再用它。
   */
  allowUnsignedIdentity: boolean;
  /**
   * 我方 Web 层服务端取数的限流豁免凭据（可选，`x-navhub-internal-token`）。
   *
   * 只影响限流，不参与鉴权：web 侧所有 SSR/RSC 取数在部署上是同一个出口 IP，
   * 抓取式扫描会把 300 req/min 的按 IP 额度打穿，429 又让详情页渲染成
   * 带 `noindex` 的降级壳并被 ISR 缓存（实测见 docs/seo/ISR-ROUTES.md 5.9）。
   * 不配置时零豁免，与历史行为逐字一致。
   */
  internalToken: string | null;
  /**
   * 全局按 IP 限流的额度（次/分钟）。默认沿用历史值：测试 10000，其余 300。
   * 做成可配是因为「内部豁免」与「公网额度」这两件事都得能在部署时调，
   * 而测试要能在几毫秒内把桶打满（10000 次不可能在单测里跑完）。
   */
  rateLimitMax: number;
  /** 凭据签发与生命周期保护策略 */
  tokenPolicy: {
    maxLifetimeDays: number;
    maxActiveTokens: number;
    allowPermanentTokens: boolean;
  };
  /**
   * 会话密钥轮换环（升级 #7）。
   * previousSecret 为上一代密钥：轮换窗口期内同时接受新旧签名，
   * 新签发一律用 sessionSecret。两者都未设时 previousSecret 为 null。
   */
  previousSecret: string | null;
  /** 任务失败告警 Webhook URL；null 代表不推送（仅终端输出） */
  alertWebhook: string | null;
  /** Webhook 投递超时（毫秒，内部限制于 1s~30s 范围） */
  alertTimeoutMs: number;
  /**
   * 检索质量策略（升级 AI-5）。
   *
   * 语义通道此前**没有任何相似度下限**：KNN 永远返回 top-N，哪怕最相近的向量
   * 余弦相似度只有 0.1，也会按名次进 RRF 融合，污染「写代码的AI」这类查询的
   * 结果。默认 0.40 来自真实模型标定（deliverables/ai5-vector-2026-10-30）：
   * 保留 96.9% 相关命中、剔除 73% 噪声，且 0 个查询丢失相关 top-5。
   */
  search: {
    /** 余弦相似度下限（0..1）；0 = 关闭闸门，保持旧行为 */
    semanticMinSimilarity: number;
    /** 语义通道总预算 ms（默认 700；0=关闭 deadline+熔断回滚旧行为） */
    semanticDeadlineMs: number;
    /** embed 子预算 ms（默认 500；0=不设子预算） */
    embedDeadlineMs: number;
    /** 整请求软上限 ms（默认 1500；0=关闭） */
    searchSoftDeadlineMs: number;
  };
  /**
   * 模型单价（人民币 / 1K token），供观测大盘估算花费。0 = 未配置。
   *
   * 以前大盘直接按 `totalTokens * 0.001` 报一个 ¥ 数：那个单价是凭空写的，
   * 既不是任何厂商的报价，也不区分 prompt/completion，等于在运维面板上放假账。
   * 现在没配单价就回 null，由界面明说「未配置单价」。
   */
  costPer1kTokensRmb: number;
  /**
   * 停用「孤儿插件类目」启动清扫。
   * 类目树迁移（scripts/taxonomy-migrate.mjs）窗口必须置 1：
   * 新树叶子在回填站点前暂无存活引用，正好落在该清扫的删除条件里。
   */
  skipOrphanCleanup: boolean;
  /**
   * LLM 每日额度（24h 滚动窗口，单位：次 / token）。0 = 关闭该档。
   *
   * 为什么必须有：`llm_usage` 以前只写不读，全站没有任何上限对照 —— 公共站上
   * 一段脚本慢慢刷 `/api/enrich`、`/api/copilot/chat`、`recommend-alternative`
   * 就能把运维者那把系统 key 的花费打穿，按 IP 的 rateLimit 只挡频率、挡不住
   * 一天内的持续消耗。详见 `llm-quota.ts`。
   *
   * 默认值给的是「正常单人/小团队一天用不到」的量级：闸门存在的意义是
   * 「无上限」这件事本身不可接受，而不是要限制正常使用。
   */
  llmQuota: {
    /** 单个身份（登录 userId / 带 anonId 的匿名访客） */
    identityDailyCalls: number;
    identityDailyTokens: number;
    /** 无身份流量（identity IS NULL：任务队列、未带 anonId 的请求）合池 */
    anonymousDailyCalls: number;
    anonymousDailyTokens: number;
    /** 运维者 key 的总预算（只数 source ≠ 'user' 的消耗） */
    systemDailyCalls: number;
    systemDailyTokens: number;
    /**
     * 每次调用在预留行里先占住的 token 数（升级改造方案 P0-3）。
     *
     * 它不是「猜得多准」的问题，而是「并发时看得见彼此」的问题：闸门判定和
     * 模型返回之间隔着几秒到几十秒，没有预留就没人知道这些额度已经名花有主。
     * 预估值会夹到该档剩余空间以内，所以上限小于预估值时不会把自己锁死。
     * 0 = 只按次数预留（token 档退化成「只看已落账用量」的老行为）。
     */
    reserveTokens: number;
    /**
     * 预留存活时长（毫秒）。进程被 kill、SSE 半路断开这些来不及结算的行
     * 靠它自愈；太短会在正常慢响应期间把额度提前放出去，太长会让一次崩溃
     * 白占额度 —— 所以有下限守护（见 assertSecurityConstraints）。
     */
    reserveTtlMs: number;
  };
}

/* ------------------------------------------------------------------ *
 * 环境变量安全提取辅助 (Environment Extraction Helpers)
 * ------------------------------------------------------------------ */

function env(key: string, fallback?: string): string {
  const v = process.env[key];
  if (v === undefined || v === "") {
    if (fallback !== undefined) return fallback;
    throw new Error(`缺少必需的环境变量: ${key}`);
  }
  return v;
}

// 读数字型环境变量：缺失或非法时记警告并回退默认值
function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) {
    // 配置打错字（NAVHUB_PORT=abc）此前静默回退，排查时毫无痕迹（P2-10）
    console.warn(`[config] 环境变量 ${key}="${v}" 不是合法数字，回退默认值 ${fallback}`);
    return fallback;
  }
  return n;
}

// 读布尔型环境变量：1 / true / yes 视为真，缺失回退默认值
function bool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined || v === "") return fallback;
  return v === "1" || v.toLowerCase() === "true" || v.toLowerCase() === "yes";
}

const TRUST_PROXY_ALIASES = new Set(["loopback", "linklocal", "uniquelocal"]);
/** 只做「形状」粗校验（挡住 abc / bogus 这类拼错），CIDR 语义是否合法交给 proxy-addr 判定 */
const IP_CIDR_SHAPE_RE = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;

/**
 * `NAVHUB_TRUST_PROXY` 解析。三种取值，语义差异很大：
 *
 *  - `0` / 未设 → `false`：完全不读 `X-Forwarded-For`，`req.ip` 就是 socket 对端。
 *    中枢直接暴露公网时这是唯一安全选项。
 *  - `1` / `true` → `true`：Fastify 采信**整条** XFF 链并取**最左**条目当客户端 IP。
 *    最左条目由客户端自己写 → 每个请求换一个伪造值就换一个限流桶，
 *    300/min、投稿 5/hour 这类按 IP 的限流形同虚设。保留只是为了兼容既有部署。
 *  - 其它字符串 → 原样交给 Fastify 当作 proxy-addr 的**可信代理网段列表**
 *    （如 `loopback, 172.16.0.0/12`）。只有当 socket 对端落在列表里时才解析 XFF，
 *    并取「最近一个可信代理看到的那个地址」（= 从右数第一个不可信条目），
 *    客户端塞在左边的伪造条目被忽略 —— 这才是防伪造的正确配法。
 *
 * ⚠️ 数字**不是**跳数：实测 Fastify v5 把 `trustProxy: 2` 当成「不认识的配置」，
 * XFF 整段忽略，所有人退回共享桶。所以除 `1` 以外的纯数字一律报错，
 * 而不是静默接受（`"2"` 作为网段串同样匹配不到任何东西，同样是静默失效）。
 */
function trustProxyMode(): boolean | string {
  const raw = (process.env.NAVHUB_TRUST_PROXY ?? "").trim();
  const v = raw.toLowerCase();
  if (!v || v === "0" || v === "false" || v === "no" || v === "off") return false;
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (/^\d+$/.test(v)) {
    throw new Error(
      `NAVHUB_TRUST_PROXY=${raw} 无效：Fastify 不支持按跳数信任代理（纯数字会让 X-Forwarded-For 整段失效，` +
        `所有访客共享一个限流桶）。请填 0（不信任）、1（信任整条链，可被伪造 XFF 绕过限流），` +
        `或可信代理网段列表如 "loopback, 172.16.0.0/12"`,
    );
  }
  const tokens = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (tokens.length === 0) return false;
  for (const t of tokens) {
    if (!TRUST_PROXY_ALIASES.has(t.toLowerCase()) && !IP_CIDR_SHAPE_RE.test(t)) {
      // 提前报错：proxy-addr 对非法条目抛的是 "invalid IP address: xxx"，
      // 而且是在 Fastify 构造期抛，栈里看不出是本变量配的，排查成本高。
      throw new Error(
        `NAVHUB_TRUST_PROXY 含无法识别的条目 "${t}"：只接受 proxy-addr 别名 ` +
          `(loopback / linklocal / uniquelocal) 或 IPv4/IPv6(/CIDR)`,
      );
    }
  }
  return tokens.join(", ");
}

/** jsonMode 只接受三个枚举值，非法输入静默回退 auto（不阻断启动） */
function jsonMode(key: string, fallback: "auto" | "response_format" | "prompt" = "auto"): "auto" | "response_format" | "prompt" {
  const v = (process.env[key] ?? "").trim();
  if (v === "auto" || v === "response_format" || v === "prompt") return v;
  return fallback;
}

/**
 * R51：`NAVHUB_SESSION_SECRET` 不再有公开弱默认值（旧默认值
 * `insecure-dev-secret-change-me` 任何人都能查到，用它签发的会话可被伪造）。
 *
 *  - 已配置（非空）：直接用（生产仍由 assertSecurityConstraints 校验长度/黑名单）。
 *  - 未配置 + 生产：拒绝启动（与既有生产守卫同义，此处先抛，错误信息一致）。
 *  - 未配置 + 测试：返回固定的测试专用值（测试会话是 throwaway 的；215 个测试文件
 *    与 CI 的 check:generated 都在无该变量时跑 loadConfig，缺失即抛会全红）。
 *  - 未配置 + 其他（开发/脚本/无头工具）：生成一次性进程内随机密钥并告警——
 *    会话随进程重启失效，运维看到告警就该去配正式密钥。
 *
 * 注意：这不是“默认值换了个值”——除测试外，任何长期运行的部署都必须显式配置，
 * 否则每次重启都会登出全部用户。Docker entrypoint 在密钥文件缺失时已会生成
 * 持久密钥文件，生产部署走那条路，不走这里的回退。
 */
function resolveSessionSecret(isProd: boolean, isTest: boolean): string {
  const v = process.env.NAVHUB_SESSION_SECRET?.trim();
  if (v) return v;
  if (isProd) {
    throw new Error(
      "生产环境必须设置 NAVHUB_SESSION_SECRET（>=32 字符随机串），当前为默认值/过短",
    );
  }
  if (isTest) return "test-only-session-secret-not-for-production-use-32plus";
  console.warn(
    "[navhub] 警告：未设置 NAVHUB_SESSION_SECRET，已生成一次性进程内随机密钥；" +
      "重启后全部会话失效，长期部署请显式配置 >=32 字符随机串。",
  );
  return randomBytes(32).toString("base64url");
}

const INSECURE_SECRETS_BLACKLIST = new Set([
  "change-me-please-use-a-long-random-string",
  "insecure-dev-secret-change-me",
  "change-me-in-production",
  "change-me-in-production-min-32-chars-secret-key",
]);

const VALID_EMBEDDING_DTYPES = new Set(["q8", "fp16", "fp32", "q4"]);

/* ------------------------------------------------------------------ *
 * 生产安全断言校验 (Production Guard Asserter)
 * ------------------------------------------------------------------ */

/**
 * 判断 publicUrl 是否指向本机/内网。
 *
 * 旧实现用正则直接匹配整串 URL（`/10\./` 等），会把 `http://10.example.com`
 * 这类公网域名误判为内网，从而跳过「生产公网必须开鉴权」的硬校验。
 * 这里改为解析 hostname 后按 IP 段判断。
 */
function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }

  // IPv6 唯一本地地址（fc00::/7）与链路本地（fe80::/10）
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true;
  return false;
}

/**
 * 启动时安全约束校验：生产密钥强度、限流凭据长度、额度合法性、向量维度与模型匹配、公网暴露鉴权；任一不满足立即抛错。
 * @param config 已加载的配置
 * @param isProd 是否生产环境
 * @param allowInsecureLocalhost 是否允许不安全的 localhost 部署
 * @returns 无返回值；不满足约束时抛错
 */
export function assertSecurityConstraints(
  config: AppConfig,
  isProd: boolean,
  allowInsecureLocalhost: boolean
): void {
  // 1. 生产环境密钥强度校验
  const secret = process.env.NAVHUB_SESSION_SECRET;
  if (isProd && (!secret || secret.length < 32 || INSECURE_SECRETS_BLACKLIST.has(secret))) {
    throw new Error(
      "生产环境必须设置 NAVHUB_SESSION_SECRET（>=32 字符随机串），当前为默认值/过短"
    );
  }

  // 2. 数据库模式一致性校验
  if (config.mode === "standard" && !config.databaseUrl) {
    throw new Error("standard 模式必须提供 NAVHUB_DATABASE_URL");
  }

  // 2b. 限流豁免凭据一旦配置就必须够长：它换到的是「不吃按 IP 额度」，
  // 短凭据可被暴力猜中，等于给公网开了一个免限流的后门。
  if (isProd && config.internalToken && config.internalToken.length < 32) {
    throw new Error(
      "生产环境的 NAVHUB_INTERNAL_TOKEN 至少 32 字符（它豁免的是按 IP 限流，弱凭据等于对公网开放免限流通道）"
    );
  }

  // 2c. 限流额度必须落在正数：0/负数会让桶永满（整站 429），NaN 会静默放行。
  if (!Number.isFinite(config.rateLimitMax) || config.rateLimitMax < 1) {
    throw new Error(`NAVHUB_RATE_LIMIT_MAX 必须是 >=1 的数字，当前 ${config.rateLimitMax}`);
  }

  // 2d. LLM 额度必须是 >=0 的整数。闸门把 0 读成「关闭该档」，于是负数或 NaN
  // （典型来源：环境变量写成 `NAVHUB_LLM_QUOTA_IDENTITY_CALLS=` 或 `30O` 打错字）
  // 会被 clampNonNegative 静默吞成 0 —— 「配置打错一个字符」= 烧钥防护整个失效，
  // 而且没有任何日志。这类闸门不能靠「配错就当作没配」活着。
  for (const [key, value] of Object.entries(config.llmQuota)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`LLM 额度 ${key} 必须是 >=0 的整数（0 = 关闭该档），当前收到 ${String(value)}`);
    }
  }

  // 2e. 预留 TTL 要有下限。TTL 比一次正常模型响应还短，意味着预留会在调用
  // 还在飞的时候过期 —— 并发判定退化成原来的「先查后写」，而这条退化没有任何
  // 日志：看起来闸门配了、跑着、生效了，实际拦不住第二个并发请求。
  // 1s 是「肯定小于任何真实生成」的保守边界，比它小一定是配置写错。
  if (config.llmQuota.reserveTtlMs > 0 && config.llmQuota.reserveTtlMs < 1_000) {
    throw new Error(
      `LLM 额度 reserveTtlMs 至少 1000（毫秒），当前 ${config.llmQuota.reserveTtlMs}：` +
        "比一次模型响应还短的预留等于没有并发闸门。",
    );
  }

  // 2f. 向量维度必须与 embedding 模型匹配（M25）。
  //
  // dim 配错不会在启动时炸，而是在第一次编码后才由 embedding.ts 的
  // `vec.length !== cfg.dim` 校验抛错——此时向量表可能已经混进一批错维度的行，
  // 重建索引要全量重灌。已知模型的维度是模型本身的属性，不是可调参数：
  // bge-small-zh-v1.5 = 512、bge-base-zh-v1.5 = 768、bge-large-zh-v1.5 / bge-m3 = 1024。
  // 未知模型只做范围校验（正整数、≤4096），不替用户猜维度。
  {
    const modelKey = config.embedding.model.trim().toLowerCase().replace(/^xenova\//, "");
    const KNOWN_EMBEDDING_DIMS: Record<string, number> = {
      "bge-small-zh-v1.5": 512,
      "bge-base-zh-v1.5": 768,
      "bge-large-zh-v1.5": 1024,
      "bge-m3": 1024,
    };
    const expectedDim = Object.hasOwn(KNOWN_EMBEDDING_DIMS, modelKey) ? KNOWN_EMBEDDING_DIMS[modelKey] : undefined;
    if (expectedDim !== undefined && config.embedding.dim !== expectedDim) {
      throw new Error(
        `向量维度与模型不匹配：${config.embedding.model} 的维度是 ${expectedDim}，` +
          `当前 NAVHUB_EMBEDDING_DIM=${config.embedding.dim}。维度是模型属性，请改回 ${expectedDim} 或换模型。`,
      );
    }
    if (
      expectedDim === undefined &&
      (!Number.isInteger(config.embedding.dim) || config.embedding.dim < 1 || config.embedding.dim > 4096)
    ) {
      throw new Error(
        `NAVHUB_EMBEDDING_DIM 必须是 1~4096 的整数，当前 ${config.embedding.dim}`,
      );
    }
  }

  // 3b. 生产环境不允许把全部 LLM 额度一起关掉。
  //
  // 三档全 0 意味着「闸门形同不存在」，而生产站正是匿名流量能摸到系统 key 的
  // 那种部署。要关闸门得有意识地关（显式 NAVHUB_LLM_QUOTA_DISABLED=1），
  // 不能让「六个变量都没配」这种默认状态长成无上限。
  if (isProd && !process.env.NAVHUB_LLM_QUOTA_DISABLED?.trim()) {
    const q = config.llmQuota;
    const allDisabled =
      q.identityDailyCalls === 0 &&
      q.identityDailyTokens === 0 &&
      q.anonymousDailyCalls === 0 &&
      q.anonymousDailyTokens === 0 &&
      q.systemDailyCalls === 0 &&
      q.systemDailyTokens === 0;
    if (allDisabled) {
      throw new Error(
        "生产环境不允许同时关闭全部 LLM 额度档位（六个 NAVHUB_LLM_QUOTA_* 全为 0）：" +
          "这等于对匿名流量开放无上限的系统密钥消耗。" +
          "确需自管额度时显式设置 NAVHUB_LLM_QUOTA_DISABLED=1。"
      );
    }
  }

  // 3. 生产公网暴露鉴权守护（防管理后台未授权公开裸奔）
  //
  // 仅靠 publicUrl 判断会有一个致命缺口：未显式配置时默认值是 localhost，
  // 于是一次漏配就让「公网 + 未开鉴权」被当成内网部署放行。
  // 生产环境未开鉴权时，必须**显式**声明 publicUrl（哪怕是 localhost），
  // 让「我不知道自己部署在哪」无法成为逃生阀。
  if (isProd && !config.authRequired && !process.env.NAVHUB_PUBLIC_URL?.trim()) {
    throw new Error(
      "生产环境未开启鉴权时，必须显式设置 NAVHUB_PUBLIC_URL（例如 http://localhost:8787 或 https://your-domain）。" +
        "未配置时的 localhost 默认值会让公网部署绕过鉴权守护。"
    );
  }

  // 2e. 生产必须显式配置管理面凭据（2026-11-09 S-1）。
  // server.ts 已不再接受 NAVHUB_SESSION_SECRET 作为 admin Bearer，
  // 若生产既无 ADMIN_TOKEN 也无 BOOTSTRAP_TOKEN，管理面将完全不可用：
  // 与其等到运维点开后台才 401，不如启动即失败，把问题暴露在上线那一刻。
  // 保留 BOOTSTRAP_TOKEN 作为「首次引导」逃生口（用完应删除，见下方告警）。
  if (isProd && !config.adminToken && !config.bootstrapToken) {
    throw new Error(
      "生产环境必须设置 NAVHUB_ADMIN_TOKEN（建议 >=32 字符随机串）；" +
        "首次引导可临时使用 NAVHUB_BOOTSTRAP_TOKEN，引导出正式 api_tokens 后删除。" +
        "NAVHUB_SESSION_SECRET 已不再作为管理面凭据。"
    );
  }

  // 2f. 静态管理凭据强度（2026-11-06 深扫 S-2 / P1-3）。
  // server.ts 把 adminToken / bootstrapToken 当作 admin Bearer 恒定时间比对；
  // 短口令或含 dev/test/local 字样的低熵串一旦被猜中 = 拿 admin scope。
  const weakStaticSecret = (v: string | null): boolean => {
    if (!v) return false;
    if (v.length < 32 || INSECURE_SECRETS_BLACKLIST.has(v)) return true;
    // 长度达标但字面含开发/测试/占位字样的，同样视为低熵（实测 .env 里的
    // navhub-session-secret-local-prod-test-32chars 能通过旧的 >=32 校验）。
    return /(?:dev|test|local|change-me|example|placeholder|insecure)/i.test(v);
  };
  for (const [key, value] of [
    ["NAVHUB_ADMIN_TOKEN", config.adminToken],
    ["NAVHUB_BOOTSTRAP_TOKEN", config.bootstrapToken],
  ] as const) {
    if (isProd && weakStaticSecret(value)) {
      throw new Error(
        `生产环境 ${key} 必须是 >=32 字符的随机串且不得含 dev/test/local/change-me 等占位字样` +
          "（它是静态 admin Bearer 凭据，弱口令等于把管理面交给公网爆破）。"
      );
    }
  }
  if (isProd && config.bootstrapToken) {
    // 引导 token 是一次性凭据：用完应删除并重启。长期留在环境变量里 = 永久 admin 后门。
    console.warn(
      "[navhub] 警告：NAVHUB_BOOTSTRAP_TOKEN 仍处于配置中；引导出正式 api_tokens 后请删除该变量并重启，" +
        "否则这个长期有效的引导凭据一直可用。"
    );
  }

  // 解析失败按「公网」处理：宁可多要一次鉴权，也不能让畸形 URL 成为逃生阀
  let isLocalPublic = false;
  try {
    isLocalPublic = isLocalHostname(new URL(config.publicUrl).hostname);
  } catch {
    isLocalPublic = false;
  }

  if (!isLocalPublic && !config.authRequired) {
    // 2026-11-09 S-2：公网可访问 + 开放模式一律拒绝启动。
    // 旧行为允许 NAVHUB_ALLOW_INSECURE_PUBLIC=1 把阻断降级成警告，实测这是最常被
    // 「先跑起来再说」滥用的一条；现在要开放模式只能把 publicUrl 改回回环地址并
    // 显式承认（单一开关 NAVHUB_ALLOW_OPEN_MODE=1；旧开关
    // NAVHUB_ALLOW_INSECURE_LOCALHOST=1 仍可用但已废弃）。
    if (isProd) {
      throw new Error(
        "生产环境公网部署必须开启鉴权：请设置 NAVHUB_AUTH_REQUIRED=true（并配 NAVHUB_BOOTSTRAP_TOKEN 引导首个 token）。" +
          "若确实是仅本机可访问的部署，把 NAVHUB_PUBLIC_URL 设为 http://localhost:<port> 并显式设置 " +
          "NAVHUB_ALLOW_OPEN_MODE=1（或旧开关 NAVHUB_ALLOW_INSECURE_LOCALHOST=1，已废弃）；NAVHUB_ALLOW_INSECURE_PUBLIC 已不再能免除该阻断。"
      );
    }
    console.warn(
      "[navhub] 警告：publicUrl 指向公网但 NAVHUB_AUTH_REQUIRED=false，管理面默认开放，建议设为 true"
    );
  }

  // 内网 + 开放模式是个人/NAS 部署的合法默认，但当 8787 被直接发布到宿主机时，
  // 这条默认等价于「同网段任何人都能匿名读写管理面」。
  // 2026-11-09 S-2：生产环境下开放模式必须被「有意识地承认」——单靠回环 publicUrl
  // 不再自动放行，必须显式承认（单一开关 NAVHUB_ALLOW_OPEN_MODE=1；旧开关
  // NAVHUB_ALLOW_INSECURE_LOCALHOST=1 仍可用但已废弃），避免漏配 publicUrl
  // 就让一次公网暴露静默变成匿名 admin。
  if (isProd && !config.authRequired && isLocalPublic && !allowInsecureLocalhost) {
    throw new Error(
      "生产环境开放模式需要显式承认：请设置 NAVHUB_ALLOW_OPEN_MODE=1（或旧开关 NAVHUB_ALLOW_INSECURE_LOCALHOST=1，已废弃），并确认 publicUrl 仅本机可访问；" +
        "或直接开启鉴权 NAVHUB_AUTH_REQUIRED=true（推荐）。"
    );
  }

  if (isProd && !config.authRequired && isLocalPublic) {
    console.warn(
      "[navhub] 警告：开放模式（NAVHUB_AUTH_REQUIRED=0）且 publicUrl 为本机地址——" +
        "web 网关已按能力白名单拦截匿名管理请求，但直连 8787 时匿名等同管理员权限。" +
        "请勿把 8787 直接暴露到公网；公网部署请设 NAVHUB_AUTH_REQUIRED=1 并配置 ≥32 字符的 NAVHUB_IDENTITY_SECRET。"
    );
  }

  // R48：生产 publicUrl 必须为 https——会话 cookie 的 Secure 标志与 __Secure-
  // 前缀完全取决于 publicUrl 是否为 https（better-auth 跟 baseURL）。http 的
  // 生产 publicUrl 会让会话 cookie 可经明文 HTTP 泄露。
  // 位置刻意在上面三段公网/鉴权校验之后：公网 + 未开鉴权仍先报鉴权错（既有测试
  // 按此顺序断言），本校验只拦「已开鉴权、但 publicUrl 仍是 http 公网地址」的部署。
  // 本地回环豁免（loopback 上无明文窃听面；开发/内网调试仍可用 http://localhost）。
  if (isProd) {
    let publicIsHttps = false;
    let publicIsLocalForHttps = false;
    try {
      const u = new URL(config.publicUrl);
      publicIsHttps = u.protocol === "https:";
      publicIsLocalForHttps = isLocalHostname(u.hostname);
    } catch {
      publicIsLocalForHttps = false;
    }
    if (!publicIsHttps && !publicIsLocalForHttps) {
      throw new Error(
        "生产环境 NAVHUB_PUBLIC_URL 必须以 https:// 开头（会话 cookie 的 Secure 标志依赖它）；" +
          "本地回环部署除外。当前值：" + config.publicUrl,
      );
    }
  }

  // 私网出站开关生产守卫（2026-12-16 安全审计）：NAVHUB_ALLOW_PRIVATE_NETWORKS
  // / NAVHUB_SCREENSHOT_ALLOW_PRIVATE 在公网部署下等于匿名内网 SSRF
  // （prefill/archive/check-urls 等公开路由传播该开关）。NAS 内网场景
  // publicUrl 为回环时放行；公网 publicUrl 一律拒绝启动，防误带上公网。
  if (isProd && !isLocalPublic && (config.fetch?.allowPrivateNetworks || config.screenshotAllowPrivate)) {
    throw new Error(
      "生产环境公网部署禁止开启私网出站：请关闭 NAVHUB_ALLOW_PRIVATE_NETWORKS 与 NAVHUB_SCREENSHOT_ALLOW_PRIVATE；" +
        "确为内网部署请把 NAVHUB_PUBLIC_URL 设为回环地址。",
    );
  }

  // 4. CORS 显式通配仍需告警。
  //
  // 默认值已收紧为本地前端（http://localhost:3000 / http://127.0.0.1:3000）：
  // 浏览器侧调用全部走 Next.js BFF 同源代理，不直连 8787，因此本地开发不受影响；
  // 生产部署必须显式把 NAVHUB_CORS_ORIGINS 列为前端域名。`*` 只有显式配置时才生效，
  // 且它同时把 `credentials` 关掉（server.ts 里 allowAll ⇒ credentials:false），
  // 于是任何想带 cookie 的第三方前端都会「配了 CORS 还是不回凭据」，排查起来最费时间。
  // 显式通配时至少要让人在启动第一屏看到：你现在是谁都能读，且凭据模式已自动关闭。
  if (isProd && config.corsOrigins.includes("*")) {
    console.warn(
      "[navhub] 警告：NAVHUB_CORS_ORIGINS 显式设为通配（*）——任意来源都能跨域读取接口，" +
        "同时 credentials 已被自动关闭（浏览器禁止 * 与凭据并存）。" +
        "生产请显式列为前端域名，例如 NAVHUB_CORS_ORIGINS=https://nav.example.com"
    );
  }

  // 5. 量化格式合法性预检
  if (!VALID_EMBEDDING_DTYPES.has(config.embedding.dtype)) {
    throw new Error(`NAVHUB_EMBEDDING_DTYPE 非法: ${config.embedding.dtype}`);
  }
  // 6. 生产邮件投递（SMTP）：未配 SMTP 时密码重置/验证邮件只能进日志投递，
  // 用户收不到真实邮件。生产环境必须配好 SMTP，或显式设置
  // NAVHUB_MAIL_LOG_TRANSPORT_OK=1 选择加入日志投递（链接仍脱敏）。
  // “已配置”与 packages/ai/src/mail.ts 的 parseSmtpConfig 同义：
  // NAVHUB_SMTP_HOST（或 legacy SMTP_HOST）与 NAVHUB_SMTP_FROM
  //（或 legacy SMTP_FROM）缺一不可。
  if (isProd) {
    const smtpHost = (process.env.NAVHUB_SMTP_HOST || process.env.SMTP_HOST || "").trim();
    const smtpFrom = (process.env.NAVHUB_SMTP_FROM || process.env.SMTP_FROM || "").trim();
    const mailLogTransportOptIn = process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK === "1";
    if ((!smtpHost || !smtpFrom) && !mailLogTransportOptIn) {
      throw new Error(
        "生产环境未配置 SMTP：密码重置/验证邮件无法投递，请设置 NAVHUB_SMTP_HOST 与 NAVHUB_SMTP_FROM；" +
          "如确认接受日志投递（重置链接仅以脱敏形式进日志、用户收不到邮件），请显式设置 NAVHUB_MAIL_LOG_TRANSPORT_OK=1",
      );
    }
  }

}

/* ------------------------------------------------------------------ *
 * 配置聚合装配入口 (Config Assembler)
 * ------------------------------------------------------------------ */

/**
 * 测试/嵌入式装配用的覆盖项：四个子配置允许「部分字段」覆盖，
 * 其余顶层字段保持 Partial。这样新增配置项不会强迫所有调用点同步补齐。
 */
export type ConfigOverrides = Partial<
  Omit<AppConfig, "llm" | "embedding" | "fetch" | "tokenPolicy" | "llmQuota" | "search" | "backup">
> & {
  llm?: Partial<AppConfig["llm"]>;
  embedding?: Partial<AppConfig["embedding"]>;
  fetch?: Partial<AppConfig["fetch"]>;
  tokenPolicy?: Partial<AppConfig["tokenPolicy"]>;
  llmQuota?: Partial<AppConfig["llmQuota"]>;
  search?: Partial<AppConfig["search"]>;
  backup?: Partial<AppConfig["backup"]>;
};

/**
 * 从环境变量加载全部配置并校验安全约束，返回应用配置。
 * @param overrides 测试 / 调用方覆盖项
 * @returns 完整 AppConfig；必需变量缺失或模式非法时抛错
 */
export function loadConfig(overrides: ConfigOverrides = {}): AppConfig {
  const mode = env("NAVHUB_MODE", "lite") as NavHubMode;
  if (mode !== "lite" && mode !== "standard") {
    throw new Error(`NAVHUB_MODE 只能是 lite 或 standard，收到: ${mode}`);
  }

  const isProd = (process.env.NODE_ENV ?? "") === "production";
  const isTest = (process.env.NODE_ENV ?? "") === "test";
  // R04（2026-12-05 安全审计收尾）：生产开放模式的单一显式开关。
  // NAVHUB_ALLOW_OPEN_MODE=1 同时承认 S-2 回环开放模式与无签名身份，
  // 替代 NAVHUB_ALLOW_INSECURE_LOCALHOST / NAVHUB_ALLOW_UNSIGNED_IDENTITY
  // 两个旧开关。旧开关仍生效（存量部署不因此起不来），但启动时打一条
  // 迁移警告；新部署只应设新开关。
  const allowOpenMode = bool("NAVHUB_ALLOW_OPEN_MODE", false);
  const allowInsecureLocalhost = bool("NAVHUB_ALLOW_INSECURE_LOCALHOST", false);
  const allowUnsignedIdentityLegacy = bool("NAVHUB_ALLOW_UNSIGNED_IDENTITY", false);
  if (allowInsecureLocalhost) {
    console.warn(
      "[navhub] 警告：NAVHUB_ALLOW_INSECURE_LOCALHOST 已废弃，仍生效；请改为单一开关 NAVHUB_ALLOW_OPEN_MODE=1。"
    );
  }
  if (allowUnsignedIdentityLegacy) {
    console.warn(
      "[navhub] 警告：NAVHUB_ALLOW_UNSIGNED_IDENTITY 已废弃，仍生效；请改为单一开关 NAVHUB_ALLOW_OPEN_MODE=1。"
    );
  }
  if (allowOpenMode) {
    console.warn(
      "[navhub] 警告：NAVHUB_ALLOW_OPEN_MODE=1 已显式开启生产开放模式——匿名请求等同管理员权限、" +
        "无签名身份可自称任意 userId/anonId；仅限回环/内网部署，切勿暴露到公网；" +
        "公网部署请改设 NAVHUB_AUTH_REQUIRED=1 并配置 ≥32 字符的 NAVHUB_IDENTITY_SECRET。"
    );
  }

  const base: AppConfig = {
    mode,
    port: process.env.NAVHUB_PORT ? num("NAVHUB_PORT", 8787) : num("PORT", 8787),
    host: env("NAVHUB_HOST", env("HOST", "0.0.0.0")),
    publicUrl: env("NAVHUB_PUBLIC_URL", "http://localhost:8787"),
    // R51：无公开弱默认值；显式 overrides 优先，其次按环境解析（见 resolveSessionSecret）。
    sessionSecret: overrides.sessionSecret ?? resolveSessionSecret(isProd, isTest),
    adminToken: process.env.NAVHUB_ADMIN_TOKEN?.trim() || null,
    sqlitePath: env("NAVHUB_SQLITE_PATH", env("NAVHUB_DB_PATH", "./data/navhub.db")),
    databaseUrl: process.env.NAVHUB_DATABASE_URL || null,
    screenshotDir: env("NAVHUB_SCREENSHOT_DIR", "./data/screenshots"),
    screenshotCdpUrl: process.env.NAVHUB_SCREENSHOT_CDP_URL?.trim() || null,
    screenshotAllowPrivate: bool("NAVHUB_SCREENSHOT_ALLOW_PRIVATE", false),
    backup: {
      dir: process.env.NAVHUB_BACKUP_DIR?.trim() || null,
      keepDaily: Math.max(0, Math.floor(num("NAVHUB_BACKUP_KEEP_DAILY", 7))),
      keepWeekly: Math.max(0, Math.floor(num("NAVHUB_BACKUP_KEEP_WEEKLY", 4))),
      intervalMs: Math.max(60_000, Math.floor(num("NAVHUB_BACKUP_INTERVAL_MS", 86_400_000))),
      logical: bool("NAVHUB_BACKUP_LOGICAL", true),
      s3: {
        endpoint: process.env.NAVHUB_BACKUP_S3_ENDPOINT?.trim() || null,
        bucket: process.env.NAVHUB_BACKUP_S3_BUCKET?.trim() || null,
        region: env("NAVHUB_BACKUP_S3_REGION", "us-east-1"),
        accessKeyId: process.env.NAVHUB_BACKUP_S3_ACCESS_KEY_ID?.trim() || null,
        secretAccessKey: process.env.NAVHUB_BACKUP_S3_SECRET_ACCESS_KEY?.trim() || null,
        prefix: process.env.NAVHUB_BACKUP_S3_PREFIX?.trim() || "",
      },
    },

    embedding: {
      model: env("NAVHUB_EMBEDDING_MODEL", "Xenova/bge-small-zh-v1.5"),
      endpoint: env("NAVHUB_EMBEDDING_ENDPOINT", "https://hf-mirror.com"),
      dtype: env("NAVHUB_EMBEDDING_DTYPE", "q8") as "q8",
      cacheDir: env("NAVHUB_EMBEDDING_CACHE", "./data/models"),
      dim: num("NAVHUB_EMBEDDING_DIM", 512),
      enabled: bool("NAVHUB_EMBEDDING_ENABLED", true),
      useWorker: bool("NAVHUB_WORKER_EMBEDDING", true),
      // 默认关：模型只从本地缓存加载。首次部署/换模型需下载时显式开，
      // endpoint 主机仍须在白名单内（embedding.ts assertEmbeddingRemoteAllowed）。
      allowRemote: bool("NAVHUB_EMBEDDING_ALLOW_REMOTE", false),
      allowedRemoteHosts: env("NAVHUB_EMBEDDING_ALLOWED_HOSTS", "")
        .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
      // 调度器有界队列（线64 缺口一）：负数/0 钳到下限，避免误配把
      // 语义通道整段关死；队列上限 0 是合法的「不排队」口径，保留。
      maxInFlight: Math.max(1, Math.floor(num("NAVHUB_EMBED_MAX_INFLIGHT", 2))),
      interactiveQueueMax: Math.max(0, Math.floor(num("NAVHUB_EMBED_INTERACTIVE_QUEUE_MAX", 16))),
      backgroundQueueMax: Math.max(0, Math.floor(num("NAVHUB_EMBED_BACKGROUND_QUEUE_MAX", 64))),
    },

    llm: {
      // 无内置默认模型（2026-11-18 起 Agnes 已彻底移除）：
      // 未配置时 name/baseUrl/model 为空串，AI 功能降级为本地（启发式/模板），
      // 管理员可通过环境变量或管理端配置任意 OpenAI 兼容接口（如 DeepSeek / Ollama）。
      // 密钥只从环境变量或管理端加密配置读取，代码里不留任何密钥。
      name: env("NAVHUB_LLM_NAME", ""),
      baseUrl: env("NAVHUB_LLM_BASE_URL", ""),
      apiKey: process.env.NAVHUB_LLM_API_KEY || null,
      model: env("NAVHUB_LLM_MODEL", ""),
      timeoutMs: num("NAVHUB_LLM_TIMEOUT_MS", 20_000),
      temperature: num("NAVHUB_LLM_TEMPERATURE", 0.2),
      maxTokens: num("NAVHUB_LLM_MAX_TOKENS", 1024),
      jsonMode: jsonMode("NAVHUB_LLM_JSON_MODE", "auto"),
      allowPrivateNetwork: bool("NAVHUB_LLM_ALLOW_PRIVATE", false),
      thinking: bool("NAVHUB_LLM_THINKING", true),
      secretsKey: process.env.NAVHUB_SECRETS_KEY?.trim() || null,
    },

    fetch: {
      timeoutMs: num("NAVHUB_FETCH_TIMEOUT_MS", 10_000),
      maxBytes: num("NAVHUB_FETCH_MAX_BYTES", 2 * 1024 * 1024),
      maxRedirects: num("NAVHUB_FETCH_MAX_REDIRECTS", 3),
      allowPrivateNetworks: bool("NAVHUB_ALLOW_PRIVATE_NETWORKS", false),
      userAgent: env("NAVHUB_USER_AGENT", "NavHubBot/0.1"),
    },

    // 唯一解析口径见 cors-origins.ts（与 MCP NAVHUB_MCP_ALLOWED_ORIGINS、
    // better-auth 受信源共用）；未配/空串回退本地前端两源，默认值不变。
    corsOrigins: parseOriginAllowlist(
      env("NAVHUB_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"),
    ),

    trustProxy: trustProxyMode(),

    // 2026-11-09 S-2：默认值跟随 NODE_ENV。生产默认开鉴权，开发/测试保持开放，
    // 避免「升级即 401」也避免「上线即裸奔」。存量 NAS 部署需按迁移说明显式降级。
    authRequired: bool("NAVHUB_AUTH_REQUIRED", isProd),
    bootstrapToken: process.env.NAVHUB_BOOTSTRAP_TOKEN || null,
    identitySecret: process.env.NAVHUB_IDENTITY_SECRET || null,
    identitySignatureStrict: bool("NAVHUB_IDENTITY_SIGNATURE_STRICT", true),
    allowOpenMode,
    allowUnsignedIdentity: allowUnsignedIdentityLegacy,
    internalToken: process.env.NAVHUB_INTERNAL_TOKEN?.trim() || null,
    // 默认值刻意保持历史口径：只有显式配置才改变限流强度
    rateLimitMax: num("NAVHUB_RATE_LIMIT_MAX", process.env.NODE_ENV === "test" ? 10_000 : 300),

    tokenPolicy: {
      maxLifetimeDays: num("NAVHUB_TOKEN_MAX_LIFETIME_DAYS", 365),
      allowPermanentTokens: bool("NAVHUB_TOKEN_ALLOW_PERMANENT", false),
      maxActiveTokens: num("NAVHUB_TOKEN_MAX_ACTIVE", 50),
    },

    // 密钥轮换：上一代密钥仍接受校验（不断签），新签发只用新密钥
    previousSecret: process.env.NAVHUB_SESSION_SECRET_PREV || null,

    search: {
      // 越界值钳到 [0,1]：负数会被当成「关闭」（意外的宽松），>1 会剔除一切（语义通道静默失效）
      semanticMinSimilarity: Math.min(1, Math.max(0, num("NAVHUB_SEMANTIC_MIN_SIMILARITY", 0.4))),
      // 语义 deadline 三档（线64 缺口一）：0 是显式关闭/回滚开关保留，
      // 负数钳到 0（等同关闭，不产生负预算的未定义行为）。
      semanticDeadlineMs: Math.max(0, Math.floor(num("NAVHUB_SEARCH_SEMANTIC_DEADLINE_MS", 700))),
      embedDeadlineMs: Math.max(0, Math.floor(num("NAVHUB_SEARCH_EMBED_DEADLINE_MS", 500))),
      searchSoftDeadlineMs: Math.max(0, Math.floor(num("NAVHUB_SEARCH_SOFT_DEADLINE_MS", 1_500))),
    },

    alertWebhook: process.env.NAVHUB_ALERT_WEBHOOK?.trim() || null,
    alertTimeoutMs: num("NAVHUB_ALERT_TIMEOUT_MS", 5_000),
    costPer1kTokensRmb: num("NAVHUB_LLM_COST_PER_1K_TOKENS", 0),

    // 测试环境默认全 0（关闭闸门）：单测要能在毫秒级构造「额度耗尽」的场景，
    // 靠真实默认值不可能跑到上限；关闭后由 llm-quota.test.ts 显式注入上限。
    llmQuota: {
      identityDailyCalls: num("NAVHUB_LLM_QUOTA_IDENTITY_CALLS", isTest ? 0 : 300),
      identityDailyTokens: num("NAVHUB_LLM_QUOTA_IDENTITY_TOKENS", isTest ? 0 : 1_500_000),
      anonymousDailyCalls: num("NAVHUB_LLM_QUOTA_ANON_CALLS", isTest ? 0 : 60),
      anonymousDailyTokens: num("NAVHUB_LLM_QUOTA_ANON_TOKENS", isTest ? 0 : 300_000),
      systemDailyCalls: num("NAVHUB_LLM_QUOTA_SYSTEM_CALLS", isTest ? 0 : 5_000),
      systemDailyTokens: num("NAVHUB_LLM_QUOTA_SYSTEM_TOKENS", isTest ? 0 : 4_000_000),
      // 预估值取「一次典型问答的输入+输出」量级：偏大一档换的是并发判定的保守，
      // 偏小则等于闸门不吃并发。测试环境同样给非 0 值，让并发用例能真的撞上限。
      reserveTokens: num("NAVHUB_LLM_QUOTA_RESERVE_TOKENS", 1_500),
      reserveTtlMs: num("NAVHUB_LLM_QUOTA_TTL_MS", 300_000),
    },

    skipOrphanCleanup: bool("NAVHUB_SKIP_ORPHAN_CLEANUP", false),
  };

  const finalConfig: AppConfig = {
    ...base,
    ...overrides,
    // overrides 注入同样过唯一解析口径，不留第二条原样保留的入口。
    corsOrigins: normalizeOriginAllowlist(overrides.corsOrigins ?? base.corsOrigins),
    embedding: { ...base.embedding, ...(overrides.embedding ?? {}) },
    llm: { ...base.llm, ...(overrides.llm ?? {}) },
    fetch: { ...base.fetch, ...(overrides.fetch ?? {}) },
    tokenPolicy: { ...base.tokenPolicy, ...(overrides.tokenPolicy ?? {}) },
    llmQuota: { ...base.llmQuota, ...(overrides.llmQuota ?? {}) },
    search: { ...base.search, ...(overrides.search ?? {}) },
    backup: { ...base.backup, ...(overrides.backup ?? {}) },
  };
  // R04：单一开关 NAVHUB_ALLOW_OPEN_MODE=1 同时满足 S-2 回环承认闸门；
  // 旧开关 NAVHUB_ALLOW_INSECURE_LOCALHOST=1 仍按别名计入（已废弃）。
  assertSecurityConstraints(finalConfig, isProd, allowInsecureLocalhost || allowOpenMode);

  // 开发开放模式明示风险：非生产、非测试且未开鉴权时，匿名等同管理员权限，
  // 且未配 NAVHUB_IDENTITY_SECRET 时任何请求可自称任意身份；仅限本机回环开发使用，
  // 切勿把 8787 暴露到局域网或公网。
  // 生产部署请设 NAVHUB_AUTH_REQUIRED=1 并配置 ≥32 字符的 NAVHUB_IDENTITY_SECRET。
  // （生产侧的拒绝启动由 assertSecurityConstraints / assertIdentitySecurity 负责，
  // 这里只在开发模式把风险写进启动日志，避免「默认开放」被静默当成安全。）
  if (!isProd && !isTest && !finalConfig.authRequired) {
    console.warn(
      "[navhub] 警告：开放模式（NAVHUB_AUTH_REQUIRED=false）——匿名请求等同管理员权限，" +
        "且未配置 NAVHUB_IDENTITY_SECRET 时任何请求可自称任意身份；仅限本机开发使用，请勿把 8787 暴露到局域网或公网；" +
        "生产部署请设 NAVHUB_AUTH_REQUIRED=1 并配置 ≥32 字符的 NAVHUB_IDENTITY_SECRET。"
    );
  }

  // 限流共享桶告警（fullscan-1211 C2-F3）：配了公网地址（反代部署）却
  // trustProxy=false 时，API 忽略 X-Forwarded-For，全部访客共用 BFF 出口
  // IP 一个限流桶——按 IP 的限流（投稿/注册/找回等）一人打满即全站锁死。
  // 账号与投稿两类已改复合分桶，其余按 IP 限流仍共享；正确配法是填
  // 可信代理网段串（如 "loopback, 172.16.0.0/12"），不要裸填 1。
  if (!isTest && finalConfig.trustProxy === false && finalConfig.publicUrl) {
    console.warn(
      "[navhub] 警告：已配置公网地址但 NAVHUB_TRUST_PROXY=false——反代后的全部访客将共用一个 IP 限流桶，" +
        "按 IP 的限流可能被单人打满锁死全站。请按部署拓扑设置 NAVHUB_TRUST_PROXY 为可信代理网段串（如 \"loopback, 172.16.0.0/12\"）。",
    );
  }

  return finalConfig;
}
