/**
 * TLS 握手阶段连接重置/致命告警的分类守卫（2026-12-03 巡检 broken 峰值 351 复盘）。
 *
 * 背景：出站网络对 SNI 做过滤时，会在 TLS 握手阶段直接 RST 连接或注入
 * 致命 handshake_failure 告警（alert 40）——2026-12-03 电脑网络实测
 * gjj.tj.gov.cn / gaj.tj.gov.cn 均为 Node EPROTO「SSL alert number 40」。
 * 旧实现把这种错误与「站点真死」混为一谈，健康巡检据此计入连续失败链，
 * 两轮即标 broken——活站被批量误杀。
 *
 * 证伪方式（R7）：本文件用例在旧实现上运行——握手重置与 alert 40 两条
 * 因旧实现抛普通 Error 而非 TlsHandshakeResetError 失败（红）；证书错误、
 * HTTP 重置、alert 70 三条对照用例在旧实现上同样抛普通 Error，
 * `isTlsHandshakeReset` 为 false 的断言在新旧实现下都应成立（它们锁的
 * 是「不误放真失败」）。修复后全绿。
 *
 * 服务器形态：
 *   - 握手重置：裸 TCP 服务收到 ClientHello 首包即 destroy socket，
 *     模拟 SNI 过滤的 RST（握手完成前连接被重置）；
 *   - 致命告警：裸 TCP 服务收到 ClientHello 后回一条 TLS fatal alert
 *     记录（alert 40 handshake_failure / alert 70 protocol_version），
 *     模拟中间盒注入告警与站点自身版本不支持；
 *   - 证书错误：自签证书 HTTPS 服务（证书问题是站点自身问题，仍须判失败）；
 *   - HTTP 重置：明文 HTTP 服务收到请求即 destroy（无 TLS 握手阶段，
 *     不得归入握手重置类）。
 */
import https from "node:https";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createSelfSignedCert } from "./self-signed-cert.ts";
import { guardedFetch, isTlsHandshakeReset, TlsHandshakeResetError } from "../src/ssrf.ts";

// 自签证书（CN=localhost，SAN 见下）测试时现生成（SEC-23）：旧内联常量把私钥
// 明文提交进仓库；现用纯 Node 生成（./self-signed-cert.ts，不调 openssl
// 二进制、不新增依赖），密钥与证书每轮测试全新，仅本地回环测试用。
const { key: TLS_TEST_KEY, cert: TLS_TEST_CERT } = createSelfSignedCert({
  dnsNames: ["localhost"],
  ipAddresses: ["127.0.0.1"],
});

const servers: net.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function listen(server: net.Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** 裸 TCP：收到首包（ClientHello）即 destroy，模拟 SNI 过滤的握手期 RST。 */
function handshakeResetServer(): net.Server {
  return net.createServer((socket) => {
    socket.on("data", () => socket.destroy());
    socket.on("error", () => {});
  });
}

/** 裸 TCP：收到 ClientHello 后回一条 TLS fatal alert 记录再断开。 */
function handshakeAlertServer(alertCode: number): net.Server {
  // TLS 记录：content_type=21(alert) version=0x0303 len=2，body=fatal(2)+code
  const record = Buffer.from([0x15, 0x03, 0x03, 0x00, 0x02, 0x02, alertCode]);
  return net.createServer((socket) => {
    socket.on("data", () => {
      socket.write(record, () => socket.destroy());
    });
    socket.on("error", () => {});
  });
}

describe("TLS 握手阶段连接重置分类", () => {
  it("握手完成前连接被重置 → TlsHandshakeResetError（未证实类）", async () => {
    const port = await listen(handshakeResetServer());
    const err = await guardedFetch(`https://127.0.0.1:${port}/`, {
      allowPrivateNetworks: true,
      timeoutMs: 3000,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TlsHandshakeResetError);
    expect(isTlsHandshakeReset(err)).toBe(true);
  });

  it("握手期致命告警 alert 40（handshake_failure，SNI 过滤实测形态）→ 未证实类", async () => {
    const port = await listen(handshakeAlertServer(40));
    const err = await guardedFetch(`https://127.0.0.1:${port}/`, {
      allowPrivateNetworks: true,
      timeoutMs: 3000,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TlsHandshakeResetError);
    expect(isTlsHandshakeReset(err)).toBe(true);
  });

  it("握手期致命告警 alert 70（protocol_version，站点自身问题）→ 仍是真实失败", async () => {
    const port = await listen(handshakeAlertServer(70));
    const err = await guardedFetch(`https://127.0.0.1:${port}/`, {
      allowPrivateNetworks: true,
      timeoutMs: 3000,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(isTlsHandshakeReset(err)).toBe(false);
  });

  it("证书错误（自签）→ 仍是真实失败，不归未证实", async () => {
    const server = https.createServer({ key: TLS_TEST_KEY, cert: TLS_TEST_CERT }, (_req, res) => res.end("ok"));
    const port = await listen(server);
    const err = await guardedFetch(`https://127.0.0.1:${port}/`, {
      allowPrivateNetworks: true,
      timeoutMs: 3000,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(isTlsHandshakeReset(err)).toBe(false);
  });

  it("明文 HTTP 连接重置 → 无 TLS 握手阶段，不归未证实", async () => {
    const port = await listen(handshakeResetServer());
    const err = await guardedFetch(`http://127.0.0.1:${port}/`, {
      allowPrivateNetworks: true,
      timeoutMs: 3000,
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(isTlsHandshakeReset(err)).toBe(false);
  });
});
