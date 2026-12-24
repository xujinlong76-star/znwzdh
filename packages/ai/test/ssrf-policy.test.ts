/**
 * SSRF 防护策略的契约测试（此前这个模块一行测试都没有）。
 *
 * 为什么值得单独锁：这是全系统唯一的「用户可控输入 → 服务端发请求」路径。
 * 这里的每一个 if 都对应一条真实的绕过手法：
 *   - `127.0.0.1.nip.io` 这类域名解析到内网 → 必须校验解析后的 IP；
 *   - `::ffff:127.0.0.1`、`0:0:0:0:0:ffff:7f00:1` 是同一地址的不同写法 → 必须真解析；
 *   - `http://169.254.169.254` 云元数据 → 链路本地必须拦；
 *   - `http://host:6379` 打内网 Redis → 危险端口必须拦。
 */
import { describe, expect, it, afterAll, vi } from "vitest";
import { createServer } from "node:http";
import {
  DEFAULT_GUARD,
  SsrfBlockedError,
  assertUrlShape,
  defineTrustedHosts,
  guardedFetch,
  isBlockedIp,
  isBlockedIpv4,
  isBlockedIpv6,
  isAlwaysBlockedIp,
  isTrustedHost,
  resolveAndCheck,
  safeFetch,
  safeFetchStream,
} from "../src/ssrf.ts";

// 环境无关性（2026-11-24）：DNS 劫持环境（VPN/TUN 网关合成地址）会把 *.invalid
// 也解析到假 IP（本机实测 198.20.2.x），RFC 2606「.invalid 永不解析」不成立——
// 「解析失败 fail-closed」的断言会随环境翻转。这里用 lookup 桩把 .invalid 钉成
// ENOTFOUND（等价不可解析），其余主机名照常走真实解析，断言不再依赖本机 DNS。
vi.mock("node:dns/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return {
    ...actual,
    lookup: (hostname: string, options?: unknown) => {
      if (hostname.endsWith(".invalid")) {
        return Promise.reject(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
      }
      // 私网放行回归与受信主机回归使用受控 DNS 响应，不访问外网，也不改动 /etc/hosts。
      if (["private.example.test", "mixed.example.test", "trusted198.example.test", "trusted127.example.test", "trusted10.example.test", "trusted-public.example.test"].includes(hostname)) {
        return Promise.resolve(answers.get(hostname) ?? []);
      }
      return actual.lookup(hostname, options as never);
    },
  };
});

// allowPrivateNetworks 回归的受控 DNS 响应（普通私网/混合云元数据）。
const answers = new Map<string, Array<{ address: string; family: number }>>();

// mock 卫生（mock-hygiene 门禁）：isolate:false 下 vi.mock 会跨文件泄漏，
// afterAll 里 resetModules 还原模块注册表，不把 node:dns 桩带给后续测试文件。
afterAll(() => {
  answers.clear();
  vi.resetModules();
});

describe("IPv4 网段", () => {
  const blocked = [
    "0.0.0.0",
    "10.1.2.3",
    "127.0.0.1",
    "100.64.0.1", // CGNAT
    "169.254.169.254", // 云元数据
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "192.0.0.1", // IETF 保留
    "192.0.2.5", // TEST-NET-1
    "192.31.196.1", // AS112 sinkhole
    "192.175.48.1", // AS112 sinkhole
    "192.88.99.1", // 6to4 中继
    "198.18.0.1", // 基准测试
    "198.18.246.9", // 基准测试：本机网关合成地址（U-284 实测 weibo.com 所落地址）
    "198.51.100.7", // TEST-NET-2
    "203.0.113.9", // TEST-NET-3
    "224.0.0.1", // 组播
    "240.0.0.1", // 保留
    "255.255.255.255",
  ];

  it.each(blocked)("%s 必须被拦", (ip) => {
    expect(isBlockedIpv4(ip)).toBe(true);
  });

  const allowed = [
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "192.0.1.1", // 与 192.0.0.0/24 相邻但属于正常公网（曾因只比前两段被误杀）
    "172.32.0.1", // 172.16/12 之外
    "100.63.255.255", // CGNAT 之外
    "100.128.0.1",
  ];

  it.each(allowed)("%s 不能被误杀", (ip) => {
    expect(isBlockedIpv4(ip)).toBe(false);
  });
});

describe("IPv6 网段与内嵌 IPv4", () => {
  const blocked = [
    "::1",
    "::",
    "fe80::1", // 链路本地
    "febf::1", // 链路本地上边界
    "fec0::1", // 站点本地
    "feff::1", // 站点本地上边界
    "fc00::1", // 唯一本地
    "fd12:3456::1", // 唯一本地
    "ff02::1", // 组播
    "2001:db8::1", // 文档
    "2001:2::1", // 基准测试 2001:2::/48（2026-12-05 R76）
    "2001:2:0:1::1", // 同上，/48 内另一地址
    "2001:10::1", // ORCHID 2001:10::/28（2026-12-05 R76）
    "2001:1f::1", // 同上，/28 上边界内
    "2001:20::1", // ORCHIDv2 2001:20::/28（RFC 7343，见 R76 注释）
    "2001:4:112::1", // AS112-v6
    "2620:4f:8000::1", // AS112-v6
    "64:ff9b:1::8.8.8.8", // local-use NAT64 即使尾部是公网 IPv4 也必须拒绝
    "2002:7f00:1::1", // 6to4
    "2001:0:53aa::1", // Teredo
    "64:ff9b::7f00:1", // NAT64 内嵌 127.0.0.1
    "::ffff:127.0.0.1", // 映射写法
    "::ffff:7f00:1", // 同一地址的十六进制写法
    "0:0:0:0:0:ffff:127.0.0.1", // 又一种写法
    "::127.0.0.1", // 已废弃的 v4 兼容写法，Linux 上仍可路由
    "::ffff:0:127.0.0.1", // IPv4 翻译 ::ffff:0:0/96 内嵌环回（A2-4）
    "::ffff:0:7f00:1", // 同上的十六进制写法
    "::ffff:0:169.254.169.254", // 翻译形态内嵌云元数据
    "5f00::1", // SRv6 SIDs 5f00::/16（A2-4）
    "5f00:ffff::1", // 同上，/16 内另一地址
    "3fff::1", // 文档 3fff::/20（RFC 9637，A2-4）
    "3fff:0fff::1", // 同上，/20 上边界内
    "2001:1::3", // 2001::/23 协议分配（非 anycast 例外，A2-4）
    "2001:5::1", // 2001::/23 内未分配/特殊段
    "2001:100::1", // 2001::/23 内（第二组 0x0100）
    "2001:1ff::1", // 2001::/23 上边界内
  ];

  it.each(blocked)("%s 必须被拦", (ip) => {
    expect(isBlockedIpv6(ip)).toBe(true);
  });

  it("公网 IPv6 不误杀", () => {
    expect(isBlockedIpv6("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIpv6("64:ff9b::8.8.8.8")).toBe(false);
    expect(isBlockedIpv6("2a00:1450:4001:80f::200e")).toBe(false);
    expect(isBlockedIpv6("fe7f::1")).toBe(false);
    // R76 边界外：2001:3::/48 与 2001:30::/28 之外均不拦
    expect(isBlockedIpv6("2001:3::1")).toBe(false);
    expect(isBlockedIpv6("2001:30::1")).toBe(false);
    // A2-4 例外与边界外不误伤：AMT/AS112/anycast 全局可达，/23 与 /20 之外放行
    // AS112 2001:4:112::/48 是 sinkhole，与 v4 AS112 同口径拦截（见上方 blocked 表），不在放行例外内。
    expect(isBlockedIpv6("2001:1::1")).toBe(false); // PCP anycast
    expect(isBlockedIpv6("2001:1::2")).toBe(false); // TURN anycast
    expect(isBlockedIpv6("2001:200::1")).toBe(false); // 2001::/23 之外（正常分配段）
    expect(isBlockedIpv6("3fff:1000::1")).toBe(false); // 3fff::/20 之外
    expect(isBlockedIpv6("5f01::1")).toBe(false); // 5f00::/16 之外
    expect(isBlockedIpv6("::ffff:0:8.8.8.8")).toBe(false); // 翻译形态内嵌公网 v4
    expect(isBlockedIpv6("::ffff:8.8.8.8")).toBe(false); // 映射形态内嵌公网 v4
  });

  it("解析不了的串按 fail-closed 处理", () => {
    expect(isBlockedIpv6("not-an-ip")).toBe(true);
    expect(isBlockedIp("not-an-ip")).toBe(true);
  });
});

describe("isAlwaysBlockedIp：私网放行也不能绕过过渡网段保护", () => {
  it("拒绝整个 local-use NAT64 /48，不依赖错误的 IPv4 尾段解析", () => {
    expect(isAlwaysBlockedIp("64:ff9b:1::8.8.8.8")).toBe(true);
    expect(isAlwaysBlockedIp("64:ff9b:1:abcd::8.8.8.8")).toBe(true);
  });
});

describe("URL 形态：协议 / 凭证 / 危险端口", () => {
  it.each([
    "http://example.com:22/",
    "http://example.com:6379/",
    "http://example.com:2375/containers/json",
    "http://example.com:6443/api",
    "http://example.com:9200/_cat/indices",
    "https://example.com:10250/pods",
  ])("危险端口被拒：%s", (url) => {
    expect(() => assertUrlShape(url)).toThrow(SsrfBlockedError);
  });

  it.each(["https://example.com/", "http://example.com:8080/x", "https://example.com:8443/"])(
    "正常端口放行：%s",
    (url) => {
      expect(() => assertUrlShape(url)).not.toThrow();
    },
  );

  it("非 http/https 协议被拒", () => {
    expect(() => assertUrlShape("file:///etc/passwd")).toThrow(SsrfBlockedError);
    expect(() => assertUrlShape("gopher://example.com/")).toThrow(SsrfBlockedError);
  });

  it("带凭证的 URL 被拒（避免把 Basic Auth 带进日志与跳转）", () => {
    expect(() => assertUrlShape("https://user:pass@example.com/")).toThrow(SsrfBlockedError);
  });

  it("错误原因可读且带分类（界面按 reason 给不同提示）", () => {
    try {
      assertUrlShape("http://example.com:6379/");
      throw new Error("应当抛错");
    } catch (err) {
      expect(err).toBeInstanceOf(SsrfBlockedError);
      expect((err as SsrfBlockedError).reason).toBe("blocked-port");
      expect((err as SsrfBlockedError).message).toContain("禁止访问该端口");
    }
  });
});

describe("allowPrivateNetworks 仍校验并钉扎 DNS 结果", () => {
  it.each([
    ["::1", false],
    ["::", true],
    ["fd00:ec2::254", true],
    ["FD00:EC2:0:0:0:0:0:0254", true],
    ["fe80:0:0:0:0:0:0:1", true],
    ["::ffff:169.254.169.254", true],
    ["::ffff:a9fe:a9fe", true],
    ["::169.254.169.254", true],
    ["::a9fe:a9fe", true],
    ["64:ff9b::169.254.169.254", true],
    ["64:ff9b::a9fe:a9fe", true],
    ["64:ff9b:1::169.254.169.254", true],
    ["64:ff9b:1::a9fe:a9fe", true],
    ["64:ff9b::8.8.8.8", false],
    ["2002:7f00:1::1", true],
    ["2001:0:7f00:1::1", true],
    ["::ffff:0:169.254.169.254", true], // 翻译形态内嵌元数据（A2-4）
    ["::ffff:0:8.8.8.8", false],
    ["5f00::1", true], // 特殊用途段 allowPrivate 也不放行（A2-4）
    ["3fff::1", true],
    ["2001:5::1", true],
    ["2001:3::1", false], // AMT 例外
    ["2001:30::1", false], // R76 口径
    ["::ffff:8.8.8.8", false],
    ["fd12:3456::1", false],
    ["not-an-ip", true],
  ])("无条件封锁判定 %s = %s", (ip, blocked) => {
    expect(isAlwaysBlockedIp(ip)).toBe(blocked);
  });

  it("字面私网 IP 返回可 pin 值，普通 IPv6 ULA 仍放行", async () => {
    const opts = { ...DEFAULT_GUARD, allowPrivateNetworks: true };
    await expect(resolveAndCheck(new URL("http://127.0.0.1/"), opts)).resolves.toEqual(["127.0.0.1"]);
    await expect(resolveAndCheck(new URL("http://[fd12:3456::1]/"), opts)).resolves.toEqual(["fd12:3456::1"]);
    await expect(resolveAndCheck(new URL("http://[fd00:ec2::254]/"), opts)).rejects.toMatchObject({
      name: "SsrfBlockedError",
      reason: "blocked-ip",
    });
    for (const ip of ["::a9fe:a9fe", "64:ff9b::a9fe:a9fe", "64:ff9b:1::a9fe:a9fe"]) {
      await expect(resolveAndCheck(new URL(`http://[${ip}]/`), opts)).rejects.toMatchObject({
        name: "SsrfBlockedError",
        reason: "blocked-ip",
      });
    }
    for (const ip of ["2002:7f00:1::1", "2001:0:7f00:1::1"]) {
      await expect(resolveAndCheck(new URL(`http://[${ip}]/`), opts)).rejects.toMatchObject({
        name: "SsrfBlockedError",
        reason: "blocked-ip",
      });
    }
  });

  it("域名仍解析，全部普通私网结果通过并返回 pin 清单", async () => {
    answers.set("private.example.test", [
      { address: "127.0.0.1", family: 4 },
      { address: "fd12:3456::1", family: 6 },
    ]);
    await expect(resolveAndCheck(new URL("http://private.example.test/"), {
      ...DEFAULT_GUARD,
      allowPrivateNetworks: true,
    })).resolves.toEqual(["127.0.0.1", "fd12:3456::1"]);
  });

  it.each(["169.254.169.254", "fd00:ec2::254", "fe80::1"])(
    "任一 DNS 结果命中 %s 即拒绝整个域名",
    async (blocked) => {
      answers.set("mixed.example.test", [
        { address: "10.0.0.8", family: 4 },
        { address: blocked, family: blocked.includes(":") ? 6 : 4 },
      ]);
      await expect(resolveAndCheck(new URL("http://mixed.example.test/"), {
        ...DEFAULT_GUARD,
        allowPrivateNetworks: true,
      })).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "blocked-ip" });
    },
  );
});

describe("trustedHosts 精确主机名白名单（U-284，2026-12-05 R67 改后语义）", () => {
  // 背景：本机出口网关把外域名解析到合成地址 198.18.246.x（198.18.0.0/15
  // 基准测试段），无白名单时 resolveAndCheck 全拦。R67 起白名单只豁免
  // 198.18/15 一段：信任主机仍做 DNS 解析与 IP 校验，校验通过的解析结果
  // 返回供连接级 pinning；其它受保护地址照常拒绝。协议/端口/凭证/重定向
  // 逐跳校验一律保留。白名单只能经 defineTrustedHosts() 显式构造（品牌类型），
  // 全仓唯一合法调用方是热榜刷新。
  // 环境无关写法：受控 DNS 响应由文件顶部的 lookup 桩提供，不依赖本机 DNS；
  // 未命中时只断言抛 SsrfBlockedError，不限定 reason。

  it("isTrustedHost 只认精确主机名（大小写不敏感，无后缀/通配）", () => {
    const list = defineTrustedHosts(["weibo.com"]);
    expect(isTrustedHost("weibo.com", list)).toBe(true);
    expect(isTrustedHost("WEIBO.COM", list)).toBe(true);
    expect(isTrustedHost("sub.weibo.com", list)).toBe(false);
    expect(isTrustedHost("evil-weibo.com", list)).toBe(false);
    expect(isTrustedHost("weibo.com.evil.com", list)).toBe(false);
    expect(isTrustedHost("weibo.com", undefined)).toBe(false);
    expect(isTrustedHost("weibo.com", defineTrustedHosts([]))).toBe(false);
  });

  it("白名单主机：仍解析校验，198.18/15 豁免并返回 IP 供钉扎", async () => {
    answers.set("trusted198.example.test", [{ address: "198.18.246.9", family: 4 }]);
    const ips = await resolveAndCheck(new URL("https://trusted198.example.test/ajax/side/hotSearch"), {
      ...DEFAULT_GUARD,
      trustedHosts: defineTrustedHosts(["trusted198.example.test"]),
    });
    expect(ips).toEqual(["198.18.246.9"]);
  });

  it("白名单主机：解析到公网 IP 时同样返回该 IP（不再返回空数组不钉扎）", async () => {
    answers.set("trusted-public.example.test", [{ address: "93.184.216.34", family: 4 }]);
    const ips = await resolveAndCheck(new URL("https://trusted-public.example.test/"), {
      ...DEFAULT_GUARD,
      trustedHosts: defineTrustedHosts(["trusted-public.example.test"]),
    });
    expect(ips).toEqual(["93.184.216.34"]);
  });

  it("白名单主机：解析到环回/私网时照常拒绝（信任不是免检）", async () => {
    answers.set("trusted127.example.test", [{ address: "127.0.0.1", family: 4 }]);
    await expect(
      resolveAndCheck(new URL("https://trusted127.example.test/"), {
        ...DEFAULT_GUARD,
        trustedHosts: defineTrustedHosts(["trusted127.example.test"]),
      }),
    ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "blocked-ip" });
    answers.set("trusted10.example.test", [{ address: "10.0.0.8", family: 4 }]);
    await expect(
      resolveAndCheck(new URL("https://trusted10.example.test/"), {
        ...DEFAULT_GUARD,
        trustedHosts: defineTrustedHosts(["trusted10.example.test"]),
      }),
    ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "blocked-ip" });
  });

  it("未列名主机：仍走 DNS 校验，解析失败也 fail-closed", async () => {
    // .invalid 在干净 DNS 下不可解析（RFC 2606）；被劫持环境由文件顶部的
    // lookup 桩钉成 ENOTFOUND，两种环境都应抛 SsrfBlockedError（fail-closed）
    await expect(
      resolveAndCheck(new URL("https://nonexistent.invalid/"), {
        ...DEFAULT_GUARD,
        trustedHosts: defineTrustedHosts(["weibo.com"]),
      }),
    ).rejects.toThrow(SsrfBlockedError);
    await expect(
      resolveAndCheck(new URL("https://nonexistent.invalid/"), { ...DEFAULT_GUARD }),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it("白名单不适用于字面 IP：198.18.246.9 写进白名单也照拦", async () => {
    await expect(
      resolveAndCheck(new URL("http://198.18.246.9/"), {
        ...DEFAULT_GUARD,
        trustedHosts: defineTrustedHosts(["198.18.246.9"]),
      }),
    ).rejects.toThrow(SsrfBlockedError);
  });

  it("guardedFetch 全程走白名单：解析校验后钉住解析 IP，响应照常返回", async () => {
    // 受信主机解析到 127.0.0.1（受控 DNS 桩），allowPrivateNetworks 下放行，
    // 校验通过的首个 IP 被钉到本次连接；本地服务器即在该地址上监听。
    answers.set("trusted127.example.test", [{ address: "127.0.0.1", family: 4 }]);
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const res = await guardedFetch(`http://trusted127.example.test:${port}/ajax/side/hotSearch`, {
        ...DEFAULT_GUARD,
        timeoutMs: 2000,
        allowPrivateNetworks: true,
        trustedHosts: defineTrustedHosts(["trusted127.example.test"]),
      });
      expect(res.status).toBe(200);
      expect(res.body).toContain("ok");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it("guardedFetch：白名单外主机不做 DNS 就放行不了（.invalid 抛错）", async () => {
    const stub = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", stub);
    try {
      await expect(
        guardedFetch("https://nonexistent.invalid/", { ...DEFAULT_GUARD }),
      ).rejects.toThrow(SsrfBlockedError);
      expect(stub).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("guardedFetch 逐跳执行 allowedHosts 与 allowedPorts（2026-12-05 R66）", () => {
  // 背景：此前 runGuardedFetch 全程不调 isHostAllowed，FetchGuardOptions 公开了
  // allowedHosts 字段却静默忽略；且无 allowedPorts 概念。修复后两项都在循环头
  // 逐跳执行，与 safeFetch 同口径（parity 由 ssrf-parity.test.ts 与本文件共守）。
  // 端口默认：guardedFetch 不设白名单（只拦 BLOCKED_PORTS）——调用方抓任意站点
  // URL 时 8080/8443 等合法端口必须可达（ai.test.ts 本地随机端口回归即为此作证）；
  // 显式传入 allowedPorts 时才收紧。

  it("allowedHosts 未命中时在 DNS 之前就拒绝（不发网络包）", async () => {
    await expect(
      guardedFetch("https://not-in-list.example/", {
        ...DEFAULT_GUARD,
        timeoutMs: 1500,
        allowedHosts: ["api.github.com"],
      }),
    ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "host_not_allowed" });
    await expect(
      safeFetch("https://not-in-list.example/", {
        timeoutMs: 1500,
        allowedHosts: ["api.github.com"],
      }),
    ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "host_not_allowed" });
  });

  it("allowedHosts 命中时放行判断，本地服务器照常返回", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const res = await guardedFetch(`http://127.0.0.1:${port}/`, {
        ...DEFAULT_GUARD,
        timeoutMs: 2000,
        allowPrivateNetworks: true,
        allowedHosts: ["127.0.0.1"],
      });
      expect(res.status).toBe(200);
      expect(res.body).toBe("hello");
    } finally {
      await new Promise<void>((r) => server.close(r));
    }
  });

  it("重定向到白名单外主机时逐跳拦截（不跟随、不发包）", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(302, { location: "https://example.com/evil" });
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(
        guardedFetch(`http://127.0.0.1:${port}/start`, {
          ...DEFAULT_GUARD,
          timeoutMs: 2000,
          allowPrivateNetworks: true,
          allowedHosts: ["127.0.0.1"],
        }),
      ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "host_not_allowed" });
    } finally {
      await new Promise<void>((r) => server.close(r));
    }
  });

  it("allowedPorts 显式传入时逐跳强制执行", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200);
      res.end("hello");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      // 随机端口不在 [80, 443] 内：拒绝，且 reason 与 safeFetch 默认行为一致
      await expect(
        guardedFetch(`http://127.0.0.1:${port}/`, {
          ...DEFAULT_GUARD,
          timeoutMs: 2000,
          allowPrivateNetworks: true,
          allowedPorts: [80, 443],
        }),
      ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "port_not_allowed" });
      // 显式 null = 不设白名单：照常返回（与旧默认行为一致）
      const res = await guardedFetch(`http://127.0.0.1:${port}/`, {
        ...DEFAULT_GUARD,
        timeoutMs: 2000,
        allowPrivateNetworks: true,
        allowedPorts: null,
      });
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((r) => server.close(r));
    }
  });

  it("不传 allowedPorts 时默认不设白名单（本地随机端口回归）", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200);
      res.end("hello");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const res = await guardedFetch(`http://127.0.0.1:${port}/`, {
        ...DEFAULT_GUARD,
        timeoutMs: 2000,
        allowPrivateNetworks: true,
      });
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((r) => server.close(r));
    }
  });
});

describe("重定向状态码口径（2026-12-05 R73）", () => {
  // 只有 301/302/303/307/308 才跟随；304/305 等按终态返回，不跟随。
  // safeFetch 与 guardedFetch 对齐；流式端点（safeFetchStream）拒绝一切 3xx。
  async function redirectServer(): Promise<{ base: string; hits: string[]; close: () => Promise<void> }> {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? "");
      const path = req.url ?? "";
      if (path === "/s301") { res.writeHead(301, { location: "/final" }); res.end(); return; }
      if (path === "/s304") { res.writeHead(304, { location: "/final" }); res.end(); return; }
      if (path === "/s305") { res.writeHead(305, { location: "/final" }); res.end(); return; }
      if (path === "/s301-noloc") { res.writeHead(301); res.end(); return; }
      if (path === "/s304-noloc") { res.writeHead(304); res.end(); return; }
      if (path === "/final") { res.writeHead(200, { "content-type": "text/plain" }); res.end("final"); return; }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    return {
      base: `http://127.0.0.1:${port}`,
      hits,
      close: () => new Promise<void>((r) => server.close(r)),
    };
  }
  const guard = { ...DEFAULT_GUARD, timeoutMs: 2000, allowPrivateNetworks: true };

  it("guardedFetch：301 跟随，304/305 按终态返回（不跟随）", async () => {
    const { base, hits, close } = await redirectServer();
    try {
      const r301 = await guardedFetch(base + "/s301", guard);
      expect(r301.status).toBe(200);
      expect(r301.body).toBe("final");
      expect(hits).toEqual(["/s301", "/final"]);
      hits.length = 0;
      const r304 = await guardedFetch(base + "/s304", guard);
      expect(r304.status).toBe(304);
      expect(hits).toEqual(["/s304"]);
      hits.length = 0;
      const r305 = await guardedFetch(base + "/s305", guard);
      expect(r305.status).toBe(305);
      expect(hits).toEqual(["/s305"]);
    } finally {
      await close();
    }
  });

  it("safeFetch：301 跟随，304 按终态返回", async () => {
    const { base, hits, close } = await redirectServer();
    try {
      const r301 = await safeFetch(base + "/s301", { ...guard, allowedPorts: null });
      expect(r301.status).toBe(200);
      expect(new TextDecoder().decode(r301.body)).toBe("final");
      expect(hits).toEqual(["/s301", "/final"]);
      hits.length = 0;
      const r304 = await safeFetch(base + "/s304", { ...guard, allowedPorts: null });
      expect(r304.status).toBe(304);
      expect(hits).toEqual(["/s304"]);
    } finally {
      await close();
    }
  });

  it("重定向状态缺 Location 时两者都抛错（不再静默按正常响应返回）", async () => {
    const { base, close } = await redirectServer();
    try {
      await expect(guardedFetch(base + "/s301-noloc", guard)).rejects.toThrow(/Location/);
      await expect(safeFetch(base + "/s301-noloc", { ...guard, allowedPorts: null })).rejects.toThrow(
        SsrfBlockedError,
      );
    } finally {
      await close();
    }
  });

  it("无 Location 的 304 按终态返回（不抛错）", async () => {
    const { base, hits, close } = await redirectServer();
    try {
      const r = await guardedFetch(base + "/s304-noloc", guard);
      expect(r.status).toBe(304);
      expect(hits).toEqual(["/s304-noloc"]);
    } finally {
      await close();
    }
  });
});

describe("流式与缓冲出口的方法校验（2026-12-05 R72）", () => {
  it("safeFetchStream 拒绝 TRACE/CONNECT 等方法（DNS 之前就拦，不发包）", async () => {
    await expect(safeFetchStream("https://example.com/", { method: "TRACE" })).rejects.toMatchObject({
      name: "SsrfBlockedError",
      reason: "method",
    });
    await expect(safeFetchStream("https://example.com/", { method: "CONNECT" })).rejects.toMatchObject({
      name: "SsrfBlockedError",
      reason: "method",
    });
  });

  it("safeFetch 同样拒绝非法方法", async () => {
    await expect(safeFetch("https://example.com/", { method: "OPTIONS" })).rejects.toMatchObject({
      name: "SsrfBlockedError",
      reason: "method",
    });
  });
});

describe("safeFetch 请求头克隆与跨源剥离（A2-5）", () => {
  it("含换行符的请求头按 header-injection 拦截（cloneHeaders，DNS 之前）", async () => {
    await expect(
      safeFetch("https://example.com/", { headers: { "x-test": "a\r\nInjected: 1" } }),
    ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "header-injection" });
  });

  it("跨源重定向剥离 x-api-key/api-key，且 A->B->B 第二跳不重新带上", async () => {
    const seen: Array<Record<string, string | string[] | undefined>> = [];
    const serverB = createServer((req, res) => {
      seen.push({ ...req.headers });
      if (req.url === "/first") {
        res.writeHead(302, { location: "/second" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("landed");
    });
    await new Promise<void>((resolve) => serverB.listen(0, "127.0.0.1", resolve));
    const addrB = serverB.address();
    const portB = typeof addrB === "object" && addrB ? addrB.port : 0;
    const serverA = createServer((req, res) => {
      seen.push({ ...req.headers });
      res.writeHead(302, { location: `http://127.0.0.1:${portB}/first` });
      res.end();
    });
    await new Promise<void>((resolve) => serverA.listen(0, "127.0.0.1", resolve));
    const addrA = serverA.address();
    const portA = typeof addrA === "object" && addrA ? addrA.port : 0;
    try {
      const res = await safeFetch(`http://127.0.0.1:${portA}/start`, {
        allowPrivateNetworks: true,
        allowedPorts: null,
        timeoutMs: 5000,
        headers: {
          Authorization: "Bearer secret",
          "x-api-key": "key-1",
          "api-key": "key-2",
          "x-keep": "yes",
        },
      });
      expect(res.status).toBe(200);
      expect(seen).toHaveLength(3);
      // 第一跳（原源）带全部凭据
      expect(seen[0]?.["x-api-key"]).toBe("key-1");
      // 跨源后的两跳都不带凭据类头，非敏感头保留
      for (const hop of seen.slice(1)) {
        expect(hop.authorization).toBeUndefined();
        expect(hop["x-api-key"]).toBeUndefined();
        expect(hop["api-key"]).toBeUndefined();
        expect(hop["x-keep"]).toBe("yes");
      }
    } finally {
      await new Promise<void>((resolve) => serverA.close(() => resolve()));
      await new Promise<void>((resolve) => serverB.close(() => resolve()));
    }
  });
});
