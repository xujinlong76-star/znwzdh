/**
 * 纯 Node 自签证书生成器（SEC-23：测试私钥现生成）。
 *
 * 背景：4 个 SSRF/TLS 测试文件曾把同一份自签私钥明文内联进仓库（SEC-23）。
 * 旧实现用 `execFile('openssl', ...)` 现场签证书，但在没有 openssl 二进制
 * 的机器上直接失败——所以当时改成了内联常量。本 helper 走第三条路：只用
 * `node:crypto` 生成 RSA 密钥对，再手工拼 DER 编出自签 X.509 证书——不调
 * 任何外部二进制、不新增依赖，密钥与证书每轮测试全新生成。
 *
 * 生成的证书与旧内联证书同口径：CN=localhost、CA:TRUE、keyUsage
 * digitalSignature/keyEncipherment/keyCertSign、100 年期；SAN 由调用方传。
 * 与 apps/api/test/self-signed-cert.ts、apps/web-overlay/test/
 * self-signed-cert.ts 同源三份，保持同步。
 */
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

export interface SelfSignedCertOptions {
  /** SAN DNS 名，如 ["localhost"]。 */
  dnsNames: string[];
  /** SAN IP，如 ["127.0.0.1"]。 */
  ipAddresses?: string[];
  /** CN，默认 "localhost"。 */
  commonName?: string;
  /** 有效期天数，默认 36500（100 年，与旧内联证书同口径）。 */
  days?: number;
}

export interface SelfSignedCert {
  /** PKCS#8 PEM 私钥（`-----BEGIN PRIVATE KEY-----`）。 */
  key: string;
  /** X.509 PEM 证书（`-----BEGIN CERTIFICATE-----`）。 */
  cert: string;
}

function derLen(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  let x = n;
  while (x > 0) {
    bytes.unshift(x & 0xff);
    x >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function oid(arcs: number[]): Buffer {
  const out: number[] = [arcs[0] * 40 + arcs[1]];
  for (const a of arcs.slice(2)) {
    const enc: number[] = [];
    let x = a;
    enc.unshift(x & 0x7f);
    x >>= 7;
    while (x > 0) {
      enc.unshift(0x80 | (x & 0x7f));
      x >>= 7;
    }
    out.push(...enc);
  }
  return tlv(0x06, Buffer.from(out));
}

/** 正整数 DER（去前导零、高位为 1 时补 0x00）。 */
function derInt(bytes: Buffer): Buffer {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0x00 && (b[1] & 0x80) === 0) b = b.subarray(1);
  if ((b[0] & 0x80) !== 0) b = Buffer.concat([Buffer.from([0x00]), b]);
  return tlv(0x02, b);
}

/** 2050 年前用 UTCTime，否则用 GeneralizedTime（与 openssl 口径一致）。 */
function timeDer(d: Date): Buffer {
  const p = (n: number, w = 2): string => String(n).padStart(w, "0");
  const y = d.getUTCFullYear();
  const body = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  if (y < 2050) return tlv(0x17, Buffer.from(`${p(y % 100)}${body}`, "ascii"));
  return tlv(0x18, Buffer.from(`${p(y, 4)}${body}`, "ascii"));
}

/** 单 RDN 的 Name：SEQUENCE { SET { SEQUENCE { OID 2.5.4.3, UTF8String CN } } }。 */
function nameDer(cn: string): Buffer {
  const atv = tlv(
    0x30,
    Buffer.concat([oid([2, 5, 4, 3]), tlv(0x0c, Buffer.from(cn, "utf8"))]),
  );
  return tlv(0x30, tlv(0x31, atv));
}

function extension(oidArcs: number[], critical: boolean, valueDer: Buffer): Buffer {
  const parts: Buffer[] = [oid(oidArcs)];
  if (critical) parts.push(tlv(0x01, Buffer.from([0xff])));
  parts.push(tlv(0x04, valueDer));
  return tlv(0x30, Buffer.concat(parts));
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString("base64");
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export function createSelfSignedCert(opts: SelfSignedCertOptions): SelfSignedCert {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const cn = opts.commonName ?? "localhost";
  const now = Date.now();
  const notBefore = new Date(now - 24 * 60 * 60 * 1000);
  const notAfter = new Date(now + (opts.days ?? 36500) * 24 * 60 * 60 * 1000);

  const sha256WithRsa = tlv(
    0x30,
    Buffer.concat([oid([1, 2, 840, 113549, 1, 1, 11]), tlv(0x05, Buffer.alloc(0))]),
  );
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;

  const generalNames: Buffer[] = [];
  for (const dns of opts.dnsNames) generalNames.push(tlv(0x82, Buffer.from(dns, "ascii")));
  for (const ip of opts.ipAddresses ?? []) {
    generalNames.push(tlv(0x87, Buffer.from(ip.split(".").map((n) => Number(n)))));
  }
  const extensions = tlv(
    0xa3,
    tlv(
      0x30,
      Buffer.concat([
        // basicConstraints critical CA:TRUE
        extension([2, 5, 29, 19], true, tlv(0x30, tlv(0x01, Buffer.from([0xff])))),
        // keyUsage critical digitalSignature(0) + keyEncipherment(2) + keyCertSign(5)
        extension([2, 5, 29, 15], true, tlv(0x03, Buffer.from([0x02, 0xa4]))),
        // subjectAltName
        extension([2, 5, 29, 17], false, tlv(0x30, Buffer.concat(generalNames))),
      ]),
    ),
  );

  const tbs = tlv(
    0x30,
    Buffer.concat([
      tlv(0xa0, tlv(0x02, Buffer.from([0x02]))), // v3
      derInt(randomBytes(9)), // serial
      sha256WithRsa,
      nameDer(cn), // issuer == subject（自签）
      tlv(0x30, Buffer.concat([timeDer(notBefore), timeDer(notAfter)])),
      nameDer(cn),
      spki,
      extensions,
    ]),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certDer = tlv(
    0x30,
    Buffer.concat([
      tbs,
      sha256WithRsa,
      tlv(0x03, Buffer.concat([Buffer.from([0x00]), signature])),
    ]),
  );
  return { key, cert: toPem("CERTIFICATE", certDer) };
}
