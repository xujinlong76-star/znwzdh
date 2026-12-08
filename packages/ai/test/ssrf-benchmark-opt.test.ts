import { describe, expect, it } from "vitest";
import { DEFAULT_GUARD, resolveAndCheck, SsrfBlockedError, type DnsResolverLike } from "../src/ssrf.ts";

function fakeResolver(map: Record<string, string[]>): DnsResolverLike {
  return {
    async lookup(host: string) {
      const ips = map[host.toLowerCase()];
      if (!ips) throw new Error(`ENOTFOUND ${host}`);
      return ips.map((address) => ({ address }));
    },
  };
}

describe("resolveAndCheck allowBenchmarkNet 双栈透明代理放行边界", () => {
  const resolver = fakeResolver({
    "proxy-v4.example.test": ["198.18.3.64"],
    "proxy-dual.example.test": ["198.18.3.64", "2001:2::231"],
    "private-lan.example.test": ["10.0.0.8"],
    "metadata.example.test": ["169.254.169.254"],
    "loopback.example.test": ["127.0.0.1"],
  });

  it("默认 allowBenchmarkNet=false 仍严格拦截 198.18/15 与 2001:2::/48", async () => {
    await expect(
      resolveAndCheck(new URL("https://proxy-dual.example.test/"), { ...DEFAULT_GUARD, dnsResolver: resolver }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it("显式 allowBenchmarkNet=true 时放行域名解析出的 198.18/15 与 2001:2::/48", async () => {
    const ips = await resolveAndCheck(new URL("https://proxy-dual.example.test/"), {
      ...DEFAULT_GUARD,
      allowBenchmarkNet: true,
      dnsResolver: resolver,
    });
    expect(ips).toEqual(["198.18.3.64", "2001:2::231"]);
  });

  it("即使 allowBenchmarkNet=true，裸 IP、内网、环回与云元数据仍全部硬拦截", async () => {
    for (const u of [
      "http://198.18.3.64/",
      "https://private-lan.example.test/",
      "https://metadata.example.test/",
      "https://loopback.example.test/",
    ]) {
      await expect(
        resolveAndCheck(new URL(u), { ...DEFAULT_GUARD, allowBenchmarkNet: true, dnsResolver: resolver }),
        `应拦截 ${u}`,
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    }
  });
});
