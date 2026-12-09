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
import { guardedFetch, isTlsHandshakeReset, TlsHandshakeResetError } from "../src/ssrf.ts";

// 自签证书（CN=localhost，SAN=DNS:localhost,IP:127.0.0.1）；与
// ssrf-connection-pinning.test.ts 同源内联常量，仅本地回环测试用。
const TLS_TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDTE2INdUsP1514
okwOyJLY7rytZ46ACEwjMmL8WJHtHrZtjD5b3gK4/z3YbH2WXh7gkLcQQgDCLYcl
wS6M+prFs+NI1SHD1LLPSqymBewaH3D13lSI/5l7TPV6kyFtu1cIV4ODKLfqAthF
/unPujy/ocusjRxCXT6joYNp9mLckBwdQhCTWMtI7ilnVTn3gVID7uw1q6cWhmD0
xQpCxYEngdjfKLrmua1oVMxUTVuIwhpsLs74tqgNVIOddXBYLQjgBO3R1jT9U58e
mjRTjh/eiGW2eA0O11zFi/UtK3j24eNJij8xmc8OysHgulYW8FOloUnBQcnOfm0I
ceQJ1sV/AgMBAAECggEABa5r4TjbAF4pWunjajJz4WrroS88Yq3WfswIZgpsQxmk
h2ZS914ObLRSEdU5vCZkZl7+zm04YAGhtZ5xhlHogJHK+FbkRcUf2vyDkSRvqnRW
Mgf99oIKu4riwJ3dNHrqaMsSOyGJcb8J2zh1SqYUpIPSW56guBiSaw0Z4GxFVPJv
imZSiZDVMVRpktSSQn5o+KpoyySPZPNxZQHvT06jkckZBwUe2TQSeHv97rzBOAbD
w/Kug3Pq4vdQX7Acp7tVU+P2KLDA+b5mHXQygQ4QNFgvqFq/xgUodkBKMRSYoUe3
f0r9yQvEPjPbm6ytfe77hSieCjilI3dL2cqbOmA5oQKBgQDvWN84IbV04eFB/Chq
zIqDfLYI5tYlLItQ7AbCqsqZB6CdqucGE8p1NGY04RHNWi24QCMOSGl5g8sC9tbM
4R22YCzbdGPNnMhg0ltTLaeSvMbEqrFfF2ZPvctjy8yYpsjwE6CaUBcR3LbPMKzC
9rj4kGLptkn7pryo79YbTbmjAwKBgQDhwvRqKlP9Rbqh3mIOk+/rG1bcsnu+EQr5
6OnFYbX9iphCu8gcZWB20OPKt+wIjciomWex3c7fwF16/Z+/7qTv7V8H0kjyVZrv
86yZkKFKBmqNz6KriG5eYsgM0+egL4oI1TBO9i71zHnaX+cXrl6eZn5YqjcsLhRL
xmbPjuoM1QKBgQDJlpK7Vjjc7vqodtcbzJbFVB6FtNacjL3yNDklcHAfH7t50F2w
Uq7stGt5Ei/KQ6/KRcrA1uBvRj+QiZI1EU3TM4HUfF0q6mgilEny7rr67iCDuDiY
HL9BXluV/CqgT6lh+0YDcn1bwAgAzcBUnTUBtap5qdz6JV808nvklzxJPQKBgQCB
dzqQ82ss8GLh1tTmxUGt0wTSFWzPB5kCzeXZsnoaRvOgOW29kwlpucsYArdSBHUQ
8sA7iRbMy9UP5ghJmgJuMPLxWk9I4XyzpErT2dQUzm8mme8QbXHVoNJWQOMwwnJn
NFK6xYUSoksyxxKQSwep0N8d26c+J8Kt3b4xwyRHbQKBgQCcLikwZFQYPOOdQfjv
0/sSX3K/IwJf+L6asPvFZIQZkJ/J6zwLr74Ar0OypQRcNWmC71KmxW1tTEWrRmsp
1fJ9Qpl8URHrmwFMrUZlp6qKfN3O5njEbebhHi9Kod8hyl+HfAMNTklmTSqN1PDU
AjOaVspGh6G/nQgiLl06Ztl9ZQ==
-----END PRIVATE KEY-----
`;

const TLS_TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDNzCCAh+gAwIBAgIUdeUyukVveMVu8MHxvPVtJ1vSryowDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEyNzE4MjMyN1oYDzIxMjYx
MTAzMTgyMzI3WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDTE2INdUsP1514okwOyJLY7rytZ46ACEwjMmL8WJHt
HrZtjD5b3gK4/z3YbH2WXh7gkLcQQgDCLYclwS6M+prFs+NI1SHD1LLPSqymBewa
H3D13lSI/5l7TPV6kyFtu1cIV4ODKLfqAthF/unPujy/ocusjRxCXT6joYNp9mLc
kBwdQhCTWMtI7ilnVTn3gVID7uw1q6cWhmD0xQpCxYEngdjfKLrmua1oVMxUTVuI
whpsLs74tqgNVIOddXBYLQjgBO3R1jT9U58emjRTjh/eiGW2eA0O11zFi/UtK3j2
4eNJij8xmc8OysHgulYW8FOloUnBQcnOfm0IceQJ1sV/AgMBAAGjfzB9MB0GA1Ud
DgQWBBSODfqxkU9kqDDL4QH75WigQw2DwjAfBgNVHSMEGDAWgBSODfqxkU9kqDDL
4QH75WigQw2DwjAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwDwYDVR0TAQH/
BAUwAwEB/zAOBgNVHQ8BAf8EBAMCAqQwDQYJKoZIhvcNAQELBQADggEBAHDAh8VE
4cTVg8eyJbnlf7I5ayiampz+PH8yqTr+F2hIrCa1u1WrB0cI7vcKJluH4iepwhzT
0dntdFhhbbC+ftDI53PEOUBD+/VQZHE9bt7zPjtAbuZZTVFpMTrbRf0nTJVHd5mo
6PoZ3uCHv09RgJBg/VGuK5i3cwtRQ5w/tpFW2aGP4rbkMoGr88sjR7nj/Gd2kaQG
kMbxeAWc09KQlGEF/pnswBt9BoySJQzSp1CkgcLSKVpDaVe7AF6+xF+1PF40VyID
hpSz8k90TFh9t2T7IjjtggeGo2Fd01J8jmHwW4kUjjV6c9Bv2hgeGYRt1TGkiKXI
WBRTPU5gBOZ4P8Y=
-----END CERTIFICATE-----
`;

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
