/**
 * 动态工具合成器与安全执行沙箱 (Dynamic WebMCP Tool Synthesizer & Guarded Executor)
 *
 * 核心设计目标：
 * 1. 自动化接口工具化 (API-to-Tool Synthesis)：将 OpenAPI / REST 端点规格实时合成为标准 WebMCP 工具
 * 2. 站点检索动作工具化 (Site Action Synthesis)：将站点搜索引擎、聚合 API 动态注册为 AI Agent 可调用的工具
 * 3. 严格 SSRF 防护沙箱 (Guarded SSRF Shield)：阻断本地回环、内网私有地址、云元数据服务请求
 * 4. 弹性调用保障：具备可配置超时、响应体尺寸阈值截断与参数合法性校验
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export interface SynthesizedToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export type SynthesizedToolHandler = (params: Record<string, unknown>) => Promise<unknown> | unknown;

export interface GuardOptions {
  /**
   * 主机白名单（必填语义）：执行器只请求白名单主机（含子域），每一跳
   * 重定向都重新校验。动态工具的目标 API 在合成时已知，白名单把
   * 「任意公开 URL」收窄为「配置过的 API 主机」，是 SSRF 纵深的
   * 最后一层；未配置时拒绝一切请求（fail-closed）。
   */
  allowedHosts?: string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
  allowPrivateIps?: boolean;
  fetchFn?: typeof fetch;
  customHeaders?: Record<string, string>;
  validateUrl?: (url: string) => Promise<{ safe: boolean; reason?: string }> | { safe: boolean; reason?: string };
}

export interface RestParameterSpec {
  name: string;
  type: 'string' | 'number' | 'boolean';
  // OpenAPI 参数描述可缺失，生产侧透传 undefined，类型如实带 | undefined。
  description?: string | undefined;
  required?: boolean | undefined;
  in: 'query' | 'path' | 'body' | 'header';
  default?: string | number | boolean | undefined;
}

/**
 * 转义正则元字符（CodeQL js/regex-injection 的认可清理方式）。
 *
 * 路径参数名来自调用方提供的 OpenAPI 文档（MCP developer-tools 入口），
 * 未转义就拼进 `new RegExp(`\{${name}\}`)` 会改变正则本身（注入）。
 * 与 metadata.ts / highlight.ts 用的同一标准转义。
 */
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;
// 正则元字符转义：把值里的 . * + ? ^ $ { } ( ) | [ ] \ 前加反斜杠


function escapeRegExp(value: string): string {
  return value.replace(REGEX_SPECIALS, "\\$&");
}

export interface RestEndpointSpec {
  name: string;
  description: string;
  url: string; // 支持模板变量，如 "https://api.example.com/items/{id}"
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  headers?: Record<string, string> | undefined;
  parameters?: RestParameterSpec[] | undefined;
  bodyType?: 'json' | 'form' | undefined;
}

export interface SiteActionSpec {
  siteId: string;
  siteName: string;
  searchUrlTemplate?: string | undefined; // 如 "https://github.com/search?q={query}"
  apiEndpoint?: string | undefined;
  category?: string | undefined;
}

/**
 * 检验目标 URL 是否安全（SSRF 防御）
 */
export function isSafeUrl(rawUrl: string, allowPrivate = false): { safe: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { safe: false, reason: 'Invalid URL format' };
  }

  // 必须是 http 或 https 协议
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { safe: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  if (allowPrivate) {
    return { safe: true };
  }

  // 去掉尾随点：`localhost.` / `127.0.0.1.` 与不带点写法解析结果完全相同，
  // 但字符串比较会漏掉它们。
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');

  // 1. 本地域名阻断
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return { safe: false, reason: 'Access to local domain is forbidden' };
  }

  // 1b. 非点分四段的 IP 变体：2130706433 / 0x7f000001 / 127.1 在多数解析器里
  //     都指向 127.0.0.1，但字符串层面看不出是私有地址。看不懂就拒绝，不做「尽力猜测」。
  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/.test(hostname)) {
    return { safe: false, reason: 'Numeric-encoded host forbidden' };
  }
  if (/^\d+\.\d+$/.test(hostname)) {
    return { safe: false, reason: 'Shorthand IPv4 host forbidden' };
  }

  // 1c. 泛域名解析服务（如 nip.io, sslip.io）内嵌私有/环回/元数据 IP 阻断
  const embeddedIpv4 = hostname.match(/(?:^|\.)(?:(\d{1,3})[-.](\d{1,3})[-.](\d{1,3})[-.](\d{1,3}))(?:\.|$)/);
  if (embeddedIpv4) {
    const b0 = Number.parseInt(embeddedIpv4[1]!, 10);
    const b1 = Number.parseInt(embeddedIpv4[2]!, 10);
    const b2 = Number.parseInt(embeddedIpv4[3]!, 10);
    const b3 = Number.parseInt(embeddedIpv4[4]!, 10);
    if (b0 <= 255 && b1 <= 255 && b2 <= 255 && b3 <= 255) {
      if (
        b0 === 0 ||
        b0 === 127 ||
        b0 === 10 ||
        (b0 === 172 && b1 >= 16 && b1 <= 31) ||
        (b0 === 192 && b1 === 168) ||
        (b0 === 169 && b1 === 254)
      ) {
        return { safe: false, reason: 'Embedded private IP in domain is forbidden' };
      }
    }
  }

  // 2. IPv4 私有及保留网段阻断
  // 匹配 IPv4 格式: d.d.d.d
  const ipv4Regex = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const match = hostname.match(ipv4Regex);
  if (match) {
    const octets = [
      Number.parseInt(match[1]!, 10),
      Number.parseInt(match[2]!, 10),
      Number.parseInt(match[3]!, 10),
      Number.parseInt(match[4]!, 10),
    ];

    if (octets.some((o) => o < 0 || o > 255)) {
      return { safe: false, reason: 'Invalid IPv4 octet' };
    }

    // 前导 0 的段会被解析器当八进制（0177 === 127），十进制 parseInt 看不出私有段
    const raw = [match[1]!, match[2]!, match[3]!, match[4]!];
    if (raw.some((o) => o.length > 1 && o.startsWith('0'))) {
      return { safe: false, reason: 'Octal-encoded IPv4 octet forbidden' };
    }

    const [b0, b1] = octets;

    // 0.0.0.0/8
    if (b0 === 0) return { safe: false, reason: 'Current network (0.0.0.0/8) forbidden' };
    // 127.0.0.0/8 (Loopback)
    if (b0 === 127) return { safe: false, reason: 'Loopback address forbidden' };
    // 10.0.0.0/8 (Private)
    if (b0 === 10) return { safe: false, reason: 'Private IP range (10.0.0.0/8) forbidden' };
    // 172.16.0.0/12 (Private)
    if (b0 === 172 && b1 !== undefined && b1 >= 16 && b1 <= 31) {
      return { safe: false, reason: 'Private IP range (172.16.0.0/12) forbidden' };
    }
    // 192.168.0.0/16 (Private)
    if (b0 === 192 && b1 === 168) {
      return { safe: false, reason: 'Private IP range (192.168.0.0/16) forbidden' };
    }
    // 169.254.0.0/16 (Link-local & Cloud Metadata: AWS/GCP/Azure)
    if (b0 === 169 && b1 === 254) {
      return { safe: false, reason: 'Link-local / Cloud metadata service forbidden' };
    }
    // 100.64.0.0/10 (Carrier-grade NAT)
    if (b0 === 100 && b1 !== undefined && b1 >= 64 && b1 <= 127) {
      return { safe: false, reason: 'Carrier-grade NAT address forbidden' };
    }
  }

  // 3. IPv6 阻断：覆盖各种等价写法（::1 / 0:0:0:0:0:0:0:1 / IPv4 映射写法）
  const ipv6 = hostname.replace(/^\[/, '').replace(/\]$/, '');
  if (ipv6.includes(':')) {
    // IPv4 映射/兼容写法（::ffff:127.0.0.1）等价于内嵌的 IPv4，直接拒绝
    if (ipv6.includes('ffff:')) {
      return { safe: false, reason: 'IPv4-mapped IPv6 host forbidden' };
    }
    if (ipv6 === '::' || ipv6 === '::1' || /^(0{1,4}:){7}0{0,3}1$/.test(ipv6)) {
      return { safe: false, reason: 'IPv6 loopback/unspecified forbidden' };
    }
    // 链路本地 fe80::/10 与已废弃的站点本地 fec0::/10（SEC-21，与 ai 的
    // isBlockedIpv6 一致；2001:db8 等特殊段见下方的过渡/文档段阻断）
    if (
      ipv6.startsWith('fe80') ||
      ipv6.startsWith('fec0') ||
      ipv6.startsWith('fc') ||
      ipv6.startsWith('fd') ||
      ipv6.startsWith('ff')
    ) {
      return { safe: false, reason: 'IPv6 link-local/private/multicast range forbidden' };
    }
    // 特殊用途 IPv6 段（字符串层纵深防御；服务端真实抓取走 guardedFetch 的 DNS
    // 逐跳校验，这里只拦字面量）：6to4 2002::/16、Teredo 2001:0000::/32、NAT64
    // 64:ff9b::/96（前三者都内嵌 IPv4）、文档网段 2001:db8::/32。注意 WHATWG
    // 归一化：[2001:0000::1] 会变成 2001::1，因此 Teredo 要同时认 2001:0: 与 2001::。
    if (
      ipv6.startsWith('2002:') ||
      ipv6.startsWith('2001:0:') ||
      ipv6.startsWith('2001::') ||
      ipv6.startsWith('64:ff9b:') ||
      ipv6.startsWith('2001:db8:')
    ) {
      return { safe: false, reason: 'IPv6 transition/documentation range forbidden' };
    }
  }

  return { safe: true };
}

/**
 * 出站请求前的强制校验门：不安全直接抛错，安全则返回解析后的 URL。
 * 执行器每一跳（首跳 + 每次重定向）都必须先过这道门、且只 fetch
 * 返回的已校验 URL，校验与使用的是同一个解析结果，不存在
 * 「校验的是 A、请求的是 B」的缝。
 */
export function validateFetchUrl(rawUrl: string, allowPrivate = false): URL {
  const safety = isSafeUrl(rawUrl, allowPrivate);
  if (!safety.safe) {
    throw new Error(`SSRF Guard Violation: ${safety.reason} (${rawUrl})`);
  }
  return new URL(rawUrl);
}

/**
 * 创建受 SSRF 和超时保护的 API 执行器
 */
export function createGuardedApiExecutor(options: GuardOptions = {}) {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxResponseBytes ?? 512 * 1024;
  const allowPrivate = options.allowPrivateIps ?? false;
  // 不提供默认 fetch：core 只做字面校验，识别不了解析到私网的域名
  // （DNS rebinding）；真执行必须由服务端调用方注入带 DNS 校验的
  // guarded fetch（apps/api agents 的 guardedToolFetch）。无注入时
  // fail-closed 抛错，绝不裸 fetch 用户给的 URL。
  const fetchImpl = options.fetchFn;

  return async (
    targetUrl: string,
    init: RequestInit = {}
  ): Promise<{ status: number; data: unknown; headers: Record<string, string> }> => {
    /**
     * 逐跳校验：fetch 默认**自动跟随重定向**，公开 URL 只要 302 到
     * http://169.254.169.254/... 就能整体绕过校验（一次性 isSafeUrl 只看首跳）。
     * 改成手动跟跳，每一跳都重新校验目标。
     */
    const maxRedirects = 3;
    const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const mergedHeaders = {
        'User-Agent': 'NavHub-Agent/5.0 (Dynamic-Synthesizer)',
        Accept: 'application/json, text/plain, */*',
        ...options.customHeaders,
        ...(init.headers as Record<string, string>),
      };

      let currentUrl = targetUrl;
      let currentMethod = (init.method ?? 'GET').toUpperCase();
      let currentBody = init.body;
      const currentHeaders: Record<string, string> = { ...mergedHeaders };
      let res: Response | undefined;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const validatedUrl = validateFetchUrl(currentUrl, allowPrivate);
        if (options.validateUrl) {
          const customSafety = await options.validateUrl(currentUrl);
          if (!customSafety.safe) {
            throw new Error(`SSRF Guard Violation: ${customSafety.reason} (${currentUrl})`);
          }
        }
        // 主机白名单：未配置 = 拒绝一切（fail-closed）。每一跳都查，
        // 重定向到白名单外主机同样拦截。
        const hostname = new URL(currentUrl).hostname.toLowerCase();
        const allowedHosts = (options.allowedHosts ?? []).map((h) => h.toLowerCase());
        if (!allowedHosts.some((h) => hostname === h || hostname.endsWith(`.${h}`))) {
          throw new Error(`SSRF Guard Violation: host not in allowlist (${currentUrl})`);
        }
        const requestInit: RequestInit = {
          ...init,
          method: currentMethod,
          headers: currentHeaders,
          redirect: 'manual',
          signal: controller.signal,
        };
        if (currentMethod === 'GET' || currentMethod === 'HEAD') {
          // GET/HEAD 不得带 body：删键而非赋 undefined（exactOptional 下赋 undefined 不合法，
          // fetch 对「无 body 键」与「body: undefined」行为一致）。
          delete requestInit.body;
        } else if (currentBody !== undefined) {
          requestInit.body = currentBody;
        }
        if (!fetchImpl) {
          throw new Error('Guarded executor requires an injected fetchFn with DNS-level SSRF guard');
        }
        const response = await fetchImpl(validatedUrl.href, requestInit);
        if (!REDIRECT_STATUS.has(response.status)) {
          res = response;
          break;
        }
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirect response without Location header (${currentUrl})`);
        }
        // 丢弃中间响应体，避免连接悬挂
        try {
          await response.body?.cancel();
        } catch {
          // 取消失败无关紧要：这个响应不会再被使用
        }
        if (hop === maxRedirects) {
          throw new Error(`Too many redirects (>${maxRedirects}) from ${targetUrl}`);
        }
        const nextUrl = new URL(location, currentUrl);
        // 跨源跳转不携带调用方凭据，避免把 spec 里的 Authorization 带到另一主机。
        if (nextUrl.origin !== new URL(currentUrl).origin) {
          for (const key of Object.keys(currentHeaders)) {
            if (['authorization', 'cookie', 'proxy-authorization'].includes(key.toLowerCase())) {
              delete currentHeaders[key];
            }
          }
        }
        // 301/302 的 POST 与 303 的非 GET/HEAD 降级为 GET；307/308 保留方法和请求体。
        if (
          (response.status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') ||
          ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
        ) {
          currentMethod = 'GET';
          currentBody = undefined;
          delete currentHeaders['content-type'];
          delete currentHeaders['Content-Type'];
        }
        currentUrl = nextUrl.toString();
      }
      if (!res) {
        throw new Error(`Redirect chain exceeded limit (>${maxRedirects}) from ${targetUrl}`);
      }

      const responseHeaders: Record<string, string> = {};
      res.headers.forEach((val, key) => {
        setOwnRecordValue(responseHeaders, key.toLowerCase(), val);
      });

      // 读取响应体并控制尺寸：边读边计数，超限立即 cancel。
      // 先 arrayBuffer() 全量缓冲再比大小会让 maxBytes 形同虚设——
      // 慢速大响应/解压炸弹能在超时窗口内把内存吃满。
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(
              `Response payload exceeded threshold: ${total} > ${maxBytes} bytes`
            );
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const decoder = new TextDecoder('utf-8');
      const text = decoder.decode(merged);

      let data: unknown = text;
      const contentType = responseHeaders['content-type'] || '';
      if (contentType.includes('application/json')) {
        try {
          data = JSON.parse(text);
        } catch {
          // 回退为文本
        }
      }

      return {
        status: res.status,
        data,
        headers: responseHeaders,
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * 将 RestEndpointSpec 合成为标准 WebMCP 工具
 */
export function synthesizeRestTool(
  spec: RestEndpointSpec,
  options: GuardOptions = {}
): { definition: SynthesizedToolDefinition; handler: SynthesizedToolHandler } {
  // 构建 JSON Schema properties
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const param of spec.parameters || []) {
    setOwnRecordValue(properties, param.name, {
      type: param.type,
      description: param.description || `Parameter ${param.name} (${param.in})`,
    });
    if (param.required) {
      required.push(param.name);
    }
  }

  const definition: SynthesizedToolDefinition = {
    name: spec.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64),
    description: spec.description,
    inputSchema: {
      type: 'object',
      properties,
      // 无必填参数时省略 required 键（JSON Schema 口径：缺省即无必填）。
      ...(required.length > 0 ? { required } : {}),
    },
  };

  // 白名单默认锁定 spec 自身主机：工具只能打它声明的 API，重定向
  // 跳到别的主机即拦截；调用方可显式扩白名单。
  let specHost = "";
  try {
    specHost = new URL(spec.url.replace(/\{[^}]{0,100}\}/g, "x")).hostname;
  } catch {
    specHost = "";
  }
  const executor = createGuardedApiExecutor({
    ...options,
    allowedHosts: options.allowedHosts ?? (specHost ? [specHost] : []),
  });

  // 按参数位置装配请求（path/query/header/body）并发起受防护的 API 调用
  const handler: SynthesizedToolHandler = async (params: Record<string, unknown>) => {
    // 1. 参数校验与分类装配
    let url = spec.url;
    const queryParams = new URLSearchParams();
    const bodyObj: Record<string, unknown> = {};
    const headerObj: Record<string, string> = { ...(spec.headers || {}) };

    for (const p of spec.parameters || []) {
      const val = params[p.name] ?? p.default;
      if (p.required && val === undefined) {
        throw new Error(`Missing required parameter: ${p.name}`);
      }
      if (val === undefined) continue;

      if (p.in === 'path') {
        url = url.replace(new RegExp(`\\{${escapeRegExp(p.name)}\\}`, 'g'), encodeURIComponent(String(val)));
      } else if (p.in === 'query') {
        queryParams.set(p.name, String(val));
      } else if (p.in === 'header') {
        setOwnRecordValue(headerObj, p.name, String(val));
      } else if (p.in === 'body') {
        setOwnRecordValue(bodyObj, p.name, val);
      }
    }

    // 拼接 Query String
    const qs = queryParams.toString();
    if (qs) {
      url += (url.includes('?') ? '&' : '?') + qs;
    }

    const requestInit: RequestInit = {
      method: spec.method,
      headers: headerObj,
    };

    if (spec.method !== 'GET' && Object.keys(bodyObj).length > 0) {
      if (spec.bodyType === 'form') {
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(bodyObj)) {
          form.set(k, String(v));
        }
        requestInit.body = form.toString();
        headerObj['content-type'] = 'application/x-www-form-urlencoded';
      } else {
        requestInit.body = JSON.stringify(bodyObj);
        headerObj['content-type'] = 'application/json';
      }
    }

    const response = await executor(url, requestInit);
    return {
      status: response.status,
      data: response.data,
      endpoint: url,
    };
  };

  return { definition, handler };
}

/**
 * 将站点站内搜索能力合成为 WebMCP 工具
 */
export function synthesizeSiteSearchTool(site: SiteActionSpec): {
  definition: SynthesizedToolDefinition;
  handler: SynthesizedToolHandler;
} {
  const toolName = `search_${site.siteId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  const definition: SynthesizedToolDefinition = {
    name: toolName,
    description: `在 ${site.siteName} (${site.category || '导航分类'}) 中搜索资源与内容`,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词',
        },
      },
      required: ['query'],
    },
  };

  // 站内搜索工具处理函数：空查询报错，否则按模板/API 端点/Google site: 拼出目标 URL 并返回导航动作
  const handler: SynthesizedToolHandler = (params: Record<string, unknown>) => {
    const q = typeof params.query === 'string' ? params.query.trim() : '';
    if (!q) {
      throw new Error('Query string cannot be empty');
    }

    let targetUrl = '';
    if (site.searchUrlTemplate) {
      targetUrl = site.searchUrlTemplate.replace(/\{query\}/g, encodeURIComponent(q));
    } else if (site.apiEndpoint) {
      const sep = site.apiEndpoint.includes('?') ? '&' : '?';
      targetUrl = `${site.apiEndpoint}${sep}q=${encodeURIComponent(q)}`;
    } else {
      targetUrl = `https://www.google.com/search?q=site:${site.siteId}+${encodeURIComponent(q)}`;
    }

    return {
      siteId: site.siteId,
      siteName: site.siteName,
      query: q,
      navigableUrl: targetUrl,
      action: 'NAVIGATE_OR_FETCH',
    };
  };

  return { definition, handler };
}

/**
 * 极简 OpenAPI 3.0 / Swagger 规范解析器
 */
export interface MinimalOpenApiSpec {
  openapi?: string;
  swagger?: string;
  info?: { title: string; description?: string };
  servers?: Array<{ url: string }>;
  paths?: Record<
    string,
    Record<
      string,
      {
        operationId?: string;
        summary?: string;
        description?: string;
        parameters?: Array<{
          name: string;
          in: 'query' | 'path' | 'header';
          required?: boolean;
          description?: string;
          schema?: { type?: string };
        }>;
      }
    >
  >;
}

/**
 * 把极简 OpenAPI 3.0 / Swagger 规范解析为 REST 端点规格列表。
 * @param spec OpenAPI 规范对象
 * @param fallbackBaseUrl 无 servers 时的默认根地址
 * @returns 端点规格数组（只含 get/post/put/delete/patch）
 */
export function parseOpenApiToSpecs(
  spec: MinimalOpenApiSpec,
  fallbackBaseUrl = 'https://api.example.com'
): RestEndpointSpec[] {
  const specs: RestEndpointSpec[] = [];
  const baseUrl = spec.servers?.[0]?.url || fallbackBaseUrl;

  const validMethods = ['get', 'post', 'put', 'delete', 'patch'];

  for (const [path, methods] of Object.entries(spec.paths || {})) {
    for (const [method, op] of Object.entries(methods)) {
      const mLower = method.toLowerCase();
      if (!validMethods.includes(mLower)) continue;

      const fullUrl = baseUrl.endsWith('/') && path.startsWith('/')
        ? `${baseUrl.slice(0, -1)}${path}`
        : `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;

      const name =
        op.operationId ||
        `${mLower}_${path.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')}`;

      const parameters: RestParameterSpec[] = (op.parameters || []).map((p) => {
        let pType: 'string' | 'number' | 'boolean' = 'string';
        if (p.schema?.type === 'integer' || p.schema?.type === 'number') {
          pType = 'number';
        } else if (p.schema?.type === 'boolean') {
          pType = 'boolean';
        }

        return {
          name: p.name,
          type: pType,
          description: p.description,
          required: Boolean(p.required),
          in: p.in,
        };
      });

      specs.push({
        name,
        description: op.summary || op.description || `Call ${method.toUpperCase()} ${path}`,
        url: fullUrl,
        method: method.toUpperCase() as RestEndpointSpec['method'],
        parameters,
      });
    }
  }

  return specs;
}
