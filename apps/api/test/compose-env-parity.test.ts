/**
 * compose 透传守卫：`.env` 里写的安全变量必须真的能进到容器里。
 *
 * 背景（2026-10-21 深扫）：`docker-compose.yml` 只列了部分 `NAVHUB_*`，其余一律
 * 不透传——而 compose 只会把「列在 environment 里」的变量交给容器。于是出现过两个
 * 死路：
 *  - `NAVHUB_AUTH_REQUIRED=1` 时 `security-readiness.ts` 要求生产必须有
 *    `NAVHUB_IDENTITY_SECRET`，但 compose 两个服务都没透传 → api 容器崩溃重启循环，
 *    且没有不改 compose 就能解开的办法；
 *  - `NAVHUB_BOOTSTRAP_TOKEN` 在 compose 里是**注释掉的**，而同一行上方的注释又写着
 *    「开启后先用 NAVHUB_BOOTSTRAP_TOKEN 引导首个 token」→ 照文档做会直接把自己锁在门外；
 *  - `api-standard` 服务连 `NAVHUB_AUTH_REQUIRED` 都没有 → standard 模式生产部署
 *    永远处于开放模式（管理面匿名可写）。
 * 这些都不是运行时 bug，靠单测跑不到，所以用「配置面契约测试」锁住。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const COMPOSE = join(ROOT, "docker", "docker-compose.yml");
const COMPOSE_STANDARD = join(ROOT, "docker", "docker-compose.standard.yml");
const ENV_EXAMPLE = join(ROOT, ".env.example");

/** 服务名 → 「活跃」的 environment 键值；注释掉的键单独收集，用于识别「写了但没生效」 */
function parseEnvBlocks(yaml: string): {
  active: Map<string, Map<string, string>>;
  commented: Map<string, Set<string>>;
} {
  const active = new Map<string, Map<string, string>>();
  const commented = new Map<string, Set<string>>();
  const lines = yaml.split(/\r?\n/);
  let service: string | null = null;
  let inEnvironment = false;
  for (const line of lines) {
    const svc = /^  ([A-Za-z][\w-]*):\s*$/.exec(line);
    if (svc) {
      service = svc[1]!;
      inEnvironment = false;
      continue;
    }
    if (!service) continue;
    if (/^    environment:\s*$/.test(line)) {
      inEnvironment = true;
      active.set(service, active.get(service) ?? new Map());
      continue;
    }
    if (!inEnvironment) continue;
    if (/^ {4}\S/.test(line)) {
      inEnvironment = false;
      continue;
    }
    const set = active.get(service)!;
    const commentedEntry = /^      #+\s*([A-Z][A-Z0-9_]*):/.exec(line);
    if (commentedEntry) {
      if (!commented.has(service)) commented.set(service, new Set());
      commented.get(service)!.add(commentedEntry[1]!);
      continue;
    }
    const entry = /^      ([A-Z][A-Z0-9_]*):\s*(.*)$/.exec(line);
    if (entry) set.set(entry[1]!, entry[2]!.trim());
  }
  return { active, commented };
}

// standard 的服务（postgres、api-standard）已拆到 docker-compose.standard.yml，
// 两文件拼起来才是部署全貌（服务名在两文件间唯一，按行解析的边界安全）。
const source =
  readFileSync(COMPOSE, "utf8") +
  "\n" +
  readFileSync(COMPOSE_STANDARD, "utf8");
const { active: envBlocks, commented: commentedBlocks } = parseEnvBlocks(source);

/**
 * 必须由 `.env` 可达的安全开关：漏一个就等于「文档承诺的能力在容器里做不到」。
 * 空默认值是有意的——保持未配置时的历史行为，透传本身不改变任何东西。
 */
const SECURITY_KEYS_BY_SERVICE: Record<string, string[]> = {
  api: [
    "NAVHUB_AUTH_REQUIRED",
    "NAVHUB_BOOTSTRAP_TOKEN",
    "NAVHUB_ADMIN_TOKEN",
    "NAVHUB_IDENTITY_SECRET",
    // 限流豁免凭据：中枢这一侧没有它，web 侧发了头也换不到豁免（收录页照样刷成 noindex 壳）
    "NAVHUB_INTERNAL_TOKEN",
    "NAVHUB_SESSION_SECRET",
    "NAVHUB_SESSION_SECRET_PREV",
    "NAVHUB_TRUST_PROXY",
    "NAVHUB_PUBLIC_URL",
    "NAVHUB_ALERT_WEBHOOK",
    "NAVHUB_BUILD_SHA",
    "NAVHUB_VERSION",
    "NAVHUB_SMTP_HOST",
    "NAVHUB_SMTP_PORT",
    "NAVHUB_SMTP_SECURE",
    "NAVHUB_SMTP_USER",
    "NAVHUB_SMTP_PASS",
    "NAVHUB_SMTP_FROM",
    "NAVHUB_SMTP_REPLY_TO",
  ],
  "api-standard": [
    "NAVHUB_AUTH_REQUIRED",
    "NAVHUB_BOOTSTRAP_TOKEN",
    "NAVHUB_ADMIN_TOKEN",
    "NAVHUB_IDENTITY_SECRET",
    // 限流豁免凭据：中枢这一侧没有它，web 侧发了头也换不到豁免（收录页照样刷成 noindex 壳）
    "NAVHUB_INTERNAL_TOKEN",
    "NAVHUB_SESSION_SECRET",
    "NAVHUB_SESSION_SECRET_PREV",
    "NAVHUB_TRUST_PROXY",
    "NAVHUB_PUBLIC_URL",
    "NAVHUB_ALERT_WEBHOOK",
    "NAVHUB_BUILD_SHA",
    "NAVHUB_VERSION",
    "NAVHUB_SMTP_HOST",
    "NAVHUB_SMTP_PORT",
    "NAVHUB_SMTP_SECURE",
    "NAVHUB_SMTP_USER",
    "NAVHUB_SMTP_PASS",
    "NAVHUB_SMTP_FROM",
    "NAVHUB_SMTP_REPLY_TO",
  ],
  web: [
    "NAVHUB_SESSION_SECRET",
    "NAVHUB_IDENTITY_SECRET",
    "NAVHUB_INTERNAL_TOKEN",
    // B 站高清解析：不透传则「面板上能填 key」这件事在容器里永远兑现不了，
    // 而 FORWARD_USER_KEY 是唯一能改变「访客凭据会不会出站」的开关。
    "NAVHUB_BILIBILI_ACCESS_KEY",
    "NAVHUB_BILI_FORWARD_USER_KEY",
    "NAVHUB_BUILD_SHA",
    "NAVHUB_VERSION",
    "NAVHUB_HSTS",
    "NAVHUB_PUBLIC_URL",
    "NAVHUB_INDEXNOW_KEY",
    // IndexNow 旧别名：web seo-index 路由与旧脚本回退读它，只填旧名时
    // 不透传等于没配（#844）。
    "INDEXNOW_KEY",
    // 搜索引擎站点验证五家（#844 收录数据回路）：首页 generateMetadata
    // 按非空输出 meta，.env.example 已登记；不透传则宿主 .env 填值后
    // 容器读不到，站长验证必然失败。360 的变量名是 SITE_VERIFICATION_360。
    "GOOGLE_SITE_VERIFICATION",
    "BING_SITE_VERIFICATION",
    "BAIDU_SITE_VERIFICATION",
    "SITE_VERIFICATION_360",
    "SOGOU_SITE_VERIFICATION",
    // GA4 衡量 ID（#844 收录数据回路）：web layout 读 process.env.GA_ID
    // 白名单校验后注入 gtag，.env.example 已登记；不透传则宿主 .env
    // 填了 GA_ID 容器也读不到，线上永远无 GA 代码且无任何报错。
    "GA_ID",
  ],
};

describe("docker compose 安全变量透传契约", () => {
  it("每个中枢/web 服务都活跃地透传安全变量（注释掉的等于没透传）", () => {
    for (const [service, keys] of Object.entries(SECURITY_KEYS_BY_SERVICE)) {
      const block = envBlocks.get(service);
      expect(block, `compose 里找不到服务 ${service} 的 environment 块`).toBeTruthy();
      for (const key of keys) {
        expect(
          block!.has(key),
          `${service} 未透传 ${key}（.env 里写了也进不了容器）${
            commentedBlocks.get(service)?.has(key) ? "；当前是被注释掉的一行" : ""
          }`
        ).toBe(true);
      }
    }
  });

  it("身份签名密钥同时给到中枢与 Web：只配一侧会让所有带身份请求 401", () => {
    expect(envBlocks.get("api")?.has("NAVHUB_IDENTITY_SECRET")).toBe(true);
    expect(envBlocks.get("web")?.has("NAVHUB_IDENTITY_SECRET")).toBe(true);
  });

  it("限流豁免凭据同时给到中枢与 Web：只配一侧等于没配", () => {
    // web 侧没配 → 请求不带 x-navhub-internal-token → 收录页照旧撞 300/min，
    // 429 之后渲染的 noindex 降级壳被 ISR 缓存（docs/seo/ISR-ROUTES.md 5.9）。
    // 中枢没配 → 带了头也不豁免（fail closed），症状与上面一模一样。
    for (const service of ["api", "api-standard", "web"]) {
      expect(envBlocks.get(service)?.get("NAVHUB_INTERNAL_TOKEN"), `${service} 未透传豁免凭据`)
        .toBe("${NAVHUB_INTERNAL_TOKEN:-}");
    }
  });

  it("GA_ID 只给 web 且空值透传：写死衡量 ID 会把所有部署的流量记到同一个账号", () => {
    expect(envBlocks.get("web")?.get("GA_ID")).toBe("${GA_ID:-}");
    // api 侧不读 GA_ID，透传过去只会扩大暴露面。
    expect(envBlocks.get("api")?.has("GA_ID")).toBe(false);
    expect(envBlocks.get("api-standard")?.has("GA_ID")).toBe(false);
  });

  it("凭据类变量不得内置默认值（升级改造方案 P0-1）", () => {
    const secretish = /^(NAVHUB_[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|API_KEY))$/;
    // `${VAR:-}` / `${VAR}` 两种形式才算「只透传不兜底」
    const passthroughOnly = /^\$\{([A-Z0-9_]+):-?\}$/;
    for (const [service, block] of envBlocks) {
      for (const [key, value] of block) {
        if (!secretish.test(key)) continue;
        expect(
          passthroughOnly.test(value),
          `${service} 的 ${key} 写了硬编码兜底值：公开可查的默认凭据等于没有凭据`
        ).toBe(true);
      }
    }
  });

  it("compose 里活跃透传的安全变量在 .env.example 必须有文档", () => {
    const example = readFileSync(ENV_EXAMPLE, "utf8");
    // 登记面含非 NAVHUB_ 前缀变量（站长验证五家、INDEXNOW_KEY 等），
    // 正则须覆盖全部大写变量名，否则已登记变量会被误判为缺文档。
    const documented = new Set(
      [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1])
    );
    for (const keys of Object.values(SECURITY_KEYS_BY_SERVICE)) {
      for (const key of keys) {
        expect(documented.has(key), `.env.example 缺少 ${key} 的说明`).toBe(true);
      }
    }
  });
});

/**
 * LLM 配置面透传契约。
 *
 * 2026-10-23 补这一档的原因：`config.ts` 会读 9 个 `NAVHUB_LLM_*` 调参项与 7 个
 * 额度项，`.env.example` 也全部写了说明，但 compose 只透传 BASE_URL / API_KEY /
 * （仅 lite）MODEL。后果分两种，都只能改 compose 才能解开：
 *  - `api-standard` 没有 MODEL → 用 `.env` 里的 deepseek 端点配代码默认的
 *    模型名，请求必然 invalid model（2026-11-18 起代码已无默认模型名，
 *    未配置时 model 为空串，不会再配错厂商的模型名）；
 *  - `NAVHUB_LLM_ALLOW_PRIVATE` 进不了容器 → 本地 Ollama/llama.cpp（无 API Key）
 *    在 Docker 部署里永远得到「尚未配置可用的模型密钥」，等于文档承诺的能力做不到。
 */
const QUOTA_KEYS = [
  "NAVHUB_LLM_QUOTA_IDENTITY_CALLS",
  "NAVHUB_LLM_QUOTA_IDENTITY_TOKENS",
  "NAVHUB_LLM_QUOTA_ANON_CALLS",
  "NAVHUB_LLM_QUOTA_ANON_TOKENS",
  "NAVHUB_LLM_QUOTA_SYSTEM_CALLS",
  "NAVHUB_LLM_QUOTA_SYSTEM_TOKENS",
  // 并发预留两项同属额度闸门：少透传一个，多副本部署就只能用代码默认值，
  // 「.env 里调 TTL」变成写了没用的假旋钮。
  "NAVHUB_LLM_QUOTA_RESERVE_TOKENS",
  "NAVHUB_LLM_QUOTA_TTL_MS",
  "NAVHUB_LLM_QUOTA_DISABLED",
];

const LLM_KEYS_BY_SERVICE: Record<string, string[]> = {
  api: [
    "NAVHUB_LLM_BASE_URL",
    "NAVHUB_LLM_API_KEY",
    "NAVHUB_LLM_MODEL",
    "NAVHUB_LLM_NAME",
    "NAVHUB_LLM_TIMEOUT_MS",
    "NAVHUB_LLM_MAX_TOKENS",
    "NAVHUB_LLM_TEMPERATURE",
    "NAVHUB_LLM_JSON_MODE",
    "NAVHUB_LLM_THINKING",
    "NAVHUB_LLM_ALLOW_PRIVATE",
    // 大盘折算花费的单价：不透传就只能永远显示「未配置单价」，配了也不生效
    "NAVHUB_LLM_COST_PER_1K_TOKENS",
    ...QUOTA_KEYS,
  ],
  "api-standard": [
    "NAVHUB_LLM_BASE_URL",
    "NAVHUB_LLM_API_KEY",
    "NAVHUB_LLM_MODEL",
    "NAVHUB_LLM_NAME",
    "NAVHUB_LLM_TIMEOUT_MS",
    "NAVHUB_LLM_MAX_TOKENS",
    "NAVHUB_LLM_TEMPERATURE",
    "NAVHUB_LLM_JSON_MODE",
    "NAVHUB_LLM_THINKING",
    "NAVHUB_LLM_ALLOW_PRIVATE",
    // 大盘折算花费的单价：不透传就只能永远显示「未配置单价」，配了也不生效
    "NAVHUB_LLM_COST_PER_1K_TOKENS",
    ...QUOTA_KEYS,
  ],
};

describe("docker compose LLM 配置透传契约", () => {
  it("中枢两个服务都活跃透传全部 LLM 调参项与额度项", () => {
    for (const [service, keys] of Object.entries(LLM_KEYS_BY_SERVICE)) {
      const block = envBlocks.get(service);
      expect(block, `compose 里找不到服务 ${service} 的 environment 块`).toBeTruthy();
      for (const key of keys) {
        expect(
          block!.has(key),
          `${service} 未透传 ${key}（.env 里写了也进不了容器）${
            commentedBlocks.get(service)?.has(key) ? "；当前是被注释掉的一行" : ""
          }`
        ).toBe(true);
      }
    }
  });

  it("活跃透传的 LLM 变量在 .env.example 必须有文档", () => {
    const example = readFileSync(ENV_EXAMPLE, "utf8");
    const documented = new Set(
      [...example.matchAll(/^#?\s*(NAVHUB_[A-Z0-9_]+)=/gm)].map((m) => m[1])
    );
    for (const keys of Object.values(LLM_KEYS_BY_SERVICE)) {
      for (const key of keys) {
        expect(documented.has(key), `.env.example 缺少 ${key} 的说明`).toBe(true);
      }
    }
  });

  it("额度项一律空值透传：compose 里写死数字会悄悄接管「没配 .env」的部署", () => {
    // config.ts 的 num() 把空串读成「未配置」→ 落回代码默认值；
    // 而 compose 写 `${KEY:-300}` 时，删掉自己 .env 那行的人会静默换上一个他没选过的上限。
    for (const service of Object.keys(LLM_KEYS_BY_SERVICE)) {
      for (const key of QUOTA_KEYS) {
        expect(envBlocks.get(service)?.get(key), `${service} 的 ${key} 应空值透传`).toBe(
          `\${${key}:-}`
        );
      }
    }
  });
});
