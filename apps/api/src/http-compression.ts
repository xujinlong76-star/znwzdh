/**
 * 响应压缩（brotli 优先，gzip 回落）。
 *
 * 为什么需要：中枢的 JSON 响应体量很不均匀——插件市场列表一页 24 条，
 * 每条都带完整 manifest，单次响应 **1.16MB**（实测 `content-length:
 * 1157817`）。默认部署（docker-compose 双服务）没有反向代理压缩，
 * 这 1.16MB 是原样走网络的；移动端弱网下就是数秒白屏。
 *
 * 为什么不引 `@fastify/compress`：
 *  - 依赖面：本项目刻意保持「核心零额外依赖」（安全头、指标、限流都是手写/官方插件）；
 *  - 需求面：我们只需要「JSON 文本 > 1KB 时压缩」，不需要流式压缩、
 *    阈值按路由配置这些能力。brotli 用 node:zlib 内置实现协商
 *    （2026-12-24 SEO 审计「无 brotli」；服务器 nginx 无 brotli
 *    模块，API 侧补齐不依赖反代），仍零新依赖。
 *  30 行的 onSend 钩子即可覆盖，且行为完全可读。
 *
 * 刻意不压缩的响应：
 *  - `text/event-stream`（SSE）：压缩会把事件缓冲在压缩窗口里，心跳与任务
 *    事件将不再实时——这是功能问题，不是性能取舍；
 *  - 已有 `content-encoding` 的响应（上游/下游任一环节已压过，重复压会直接损坏）；
 *  - 流式 payload（Buffer/string 之外的 Readable）：钩子里拿不到完整体，
 *    交给 Node 自己处理；
 *  - 304/204 与 HEAD：没有实体，压缩无意义（但 Vary 声明照旧，见下）；
 *  - `Cache-Control: no-transform`：声明明文禁止变换，压了就是声明
 *    与事实不一致（SSE 的 no-cache, no-transform 同理）；
 *  - 206 部分内容：Content-Range 按 identity 字节计，gzip 后区间失效。
 *
 * 缓存声明一致性（2026-12-20 P2）：同一 URL 的表示随 Accept-Encoding
 * 变化（gzip / identity 两变体），`Vary: accept-encoding` 就必须出现
 * 在**每个**可压缩变体上——identity、小体、gzip;q=0、HEAD、304 都
 * 一样。此前只在压缩成功后才写 Vary，共享缓存（s-maxage 公开聚合
 * 端点）先存到无 Vary 的 identity 变体时无从分键，会把未压缩体复用
 * 给所有编码的请求，两变体的 Cache-Control/Vary 声明互相矛盾。
 * 304 无 content-type（缓存钩子已剥），按「对应 200 会带 Vary」补齐。
 */
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { promisify } from "node:util";
import type { FastifyInstance } from "fastify";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

/** 小于该字节数的响应压了反而更大（gzip 头 + 压缩率不足） */
const MIN_COMPRESS_BYTES = 1024;

/** gzip 级别：6 是压缩率/CPU 的常用折中（1.16MB JSON 实测约 6~10ms） */
const GZIP_LEVEL = 6;

/**
 * brotli 质量：5。2026-12-24 本机量测（602KB 源码文本样本）：
 * gzip6 211,043B / br q4 205,303B / q5 183,414B（-13%）/ q6
 * 180,463B，q5 与 gzip6 同 CPU 档、wire 明显更小；q9+ CPU
 * 陡增（合成样本 q9 710ms、q11 24s）绝不用于在线响应，
 * 高质量档只留给打包期预压缩（scripts/precompress-static.mjs）。
 */
const BROTLI_QUALITY = 5;

/** 可压缩的 content-type 前缀（SSE 单独排除，见文件头注释） */
function isCompressibleType(contentType: string): boolean {
  const type = contentType.toLowerCase();
  if (!type) return false;
  if (type.includes("text/event-stream")) return false;
  return (
    type.startsWith("application/json") ||
    type.startsWith("application/javascript") ||
    type.startsWith("text/") ||
    type.startsWith("image/svg+xml")
  );
}

/**
 * 某编码在 Accept-Encoding 中的质量值（0 = 不接受，含未声明）。
 * RFC 9110：显式列出的编码优先于 `*`。所以不能「先遇到谁就返回谁」——
 * `*;q=0, gzip` 里通配符排在前面，会被误判成拒绝；`gzip;q=0, *` 则相反。
 */
function encodingQuality(header: string | undefined, encoding: string): number {
  if (!header) return 0;
  let explicit: number | null = null;
  let wildcard: number | null = null;
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (name !== encoding && name !== "*") continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const parsed = qParam ? Number(qParam.slice(2)) : 1;
    const quality = Number.isFinite(parsed) ? parsed : 1;
    if (name === encoding) {
      // 同一编码重复出现时取最高的 q（宽松处理，避免受头顺序影响）
      if (explicit === null || quality > explicit) explicit = quality;
    } else if (wildcard === null || quality > wildcard) {
      wildcard = quality;
    }
  }
  if (explicit !== null) return explicit;
  return wildcard ?? 0;
}

/**
 * 协商编码：q 更高者胜；同 q 优先 br（同 CPU 档 wire 更小）。
 * 两者 q 均为 0 返回 null（identity）。
 */
function negotiateEncoding(header: string | undefined): "br" | "gzip" | null {
  const br = encodingQuality(header, "br");
  const gz = encodingQuality(header, "gzip");
  if (br <= 0 && gz <= 0) return null;
  return br >= gz ? "br" : "gzip";
}

/** Vary 累加 accept-encoding（不覆盖 CORS 的 Origin / 路由的身份头声明） */
function appendVaryAcceptEncoding(reply: { getHeader(name: string): unknown; header(name: string, value: string): unknown }): void {
  const vary = String(reply.getHeader("vary") ?? "").trim();
  if (!/\baccept-encoding\b/i.test(vary)) {
    reply.header("vary", vary ? `${vary}, accept-encoding` : "accept-encoding");
  }
}

/** Cache-Control 是否声明 no-transform（响应或请求任一声明都禁止变换） */
function hasNoTransform(value: unknown): boolean {
  return /(?:^|,)\s*no-transform\b/i.test(String(value ?? ""));
}

/**
 * 注册 gzip 压缩钩子。
 *
 * 必须在 `app.listen()` / `app.ready()` **之前**调用：Fastify 在 ready 时
 * 固化插件树与钩子链，之后追加的根级钩子不会再应用到已注册的子插件路由。
 */
export function registerCompression(app: FastifyInstance): void {
  app.addHook("onSend", async (req, reply, payload) => {
    if (reply.statusCode === 204) return payload;
    // 304：实体已剥、content-type 已去、payload 为 null，但对应 200
    // 的 Vary 声明必须原样带上（RFC 9110 §15.4.5），否则缓存拿 304
    // 新鲜化时分不清编码。须在 payload 类型判断之前处理。
    if (reply.statusCode === 304) {
      appendVaryAcceptEncoding(reply);
      return payload;
    }
    // 只处理能拿到完整实体的响应
    if (typeof payload !== "string" && !Buffer.isBuffer(payload)) return payload;
    if (!isCompressibleType(String(reply.getHeader("content-type") ?? ""))) return payload;
    // no-transform：表示永不随编码变化，不压缩、也不声明 Vary。
    if (hasNoTransform(reply.getHeader("cache-control")) || hasNoTransform(req.headers["cache-control"])) {
      return payload;
    }
    // 先声明、后决定压不压：identity/小体/q=0/HEAD/已编码变体与
    // gzip 变体同 Cache-Control、同 Vary，共享缓存才能按编码分键。
    appendVaryAcceptEncoding(reply);
    if (req.method === "HEAD") return payload;
    // 206：Content-Range 按 identity 字节计，压缩会让区间与实体对不上。
    if (reply.statusCode === 206 || reply.getHeader("content-range")) return payload;
    // 已编码（例如上游代理压过）就不再动，否则会二次压缩损坏内容
    if (reply.getHeader("content-encoding")) return payload;
    const encoding = negotiateEncoding(req.headers["accept-encoding"] as string | undefined);
    if (!encoding) return payload;

    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
    if (body.length < MIN_COMPRESS_BYTES) return payload;

    let compressed: Buffer;
    try {
      compressed =
        encoding === "br"
          ? await brotliAsync(body, {
              params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
            })
          : await gzipAsync(body, { level: GZIP_LEVEL });
    } catch {
      // 压缩失败不能影响响应本身：原样返回未压缩体
      return payload;
    }
    // 极小概率压完更大（已高度随机的短文本）：此时保留原体更划算
    if (compressed.length >= body.length) return payload;

    reply.header("content-encoding", encoding);
    // Vary 已在上方统一声明（所有变体一致），这里不再重复写。
    // 长度由 Fastify 按新 payload 重新计算；残留旧值会让客户端读少/读多字节
    reply.removeHeader("content-length");
    return compressed;
  });
}
