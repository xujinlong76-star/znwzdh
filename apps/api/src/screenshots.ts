/**
 * 站点截图资产服务（U-5）：校验、落盘、读取、删除。
 *
 * 资产口径与 #308 详情槽契约对齐：sites.screenshot_key 存浏览器侧同源路径
 * `/api/hub/assets/screenshots/<file>`（前端 screenshotSrc 接受 `/` 开头路径，
 * web 的 /api/hub 代理转发到中枢资产路由），文件本体落在数据目录（config.screenshotDir），不进 git 仓库——
 * 6,689 站 × 约 40KB 的截图进仓库会让每次克隆背 270MB 级历史，
 * 且采集是运行时行为，产物天然属于数据目录（与图标磁盘缓存同理）。
 *
 * 单图体积上限与 scripts/check-public-asset-size.mjs 的 brandIconAnyKb
 * 同口径（120KB）：采集端按此压缩，上传端按此拒绝，两处都判，
 * 超限图永远进不了资产目录。
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";

/** 单图体积上限（与 check-public-asset-size 的 brandIconAnyKb=120 同口径） */
export const SCREENSHOT_MAX_BYTES = 120 * 1024;
/** 采集目标尺寸：1280×800 视口 @0.5 缩放 → 640×400（详情槽 220px 宽的 2 倍图） */
export const SCREENSHOT_TARGET_WIDTH = 640;
export const SCREENSHOT_TARGET_HEIGHT = 400;
/** 可接受尺寸范围：太小看不清、太大浪费流量；宽高比须接近桌面视口 */
export const SCREENSHOT_MIN_WIDTH = 320;
export const SCREENSHOT_MAX_WIDTH = 1600;
export const SCREENSHOT_MIN_HEIGHT = 200;
export const SCREENSHOT_MAX_HEIGHT = 1000;

export class ScreenshotValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ScreenshotImageInfo {
  width: number;
  height: number;
  bytes: number;
}

/** 解析 JPEG 帧头（SOF0/SOF1/SOF2）取宽高；不是 JPEG 或截断时抛错，不猜尺寸 */
export function parseJpegSize(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new ScreenshotValidationError("not_jpeg", "截图不是 JPEG（缺 SOI 标记）");
  }
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) {
      throw new ScreenshotValidationError("not_jpeg", "JPEG 标记流损坏");
    }
    const marker = buf[off + 1]!;
    // 独立标记（无长度段）：SOI/EOI/RSTn/TEM
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      off += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(off + 2);
    if (segLen < 2 || off + 2 + segLen > buf.length) {
      throw new ScreenshotValidationError("truncated", "JPEG 段截断");
    }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (segLen < 7) throw new ScreenshotValidationError("truncated", "JPEG 帧头截断");
      const height = buf.readUInt16BE(off + 5);
      const width = buf.readUInt16BE(off + 7);
      return { width, height };
    }
    if (marker === 0xda) break; // SOS：扫描数据开始，还没见到帧头 = 坏图
    off += 2 + segLen;
  }
  throw new ScreenshotValidationError("not_jpeg", "JPEG 无帧头（SOF）");
}

/**
 * 结构完整性：帧头之后须有 SOS 扫描段，且文件以 EOI（FF D9）结尾、扫描数据非空。
 * 只验帧头会放行截断假图（SOI+SOF 声明尺寸、无图像数据）：落盘登记成功还会删掉旧真图。
 * 这不是完整解码校验——熵编码损坏但结构齐全的图仍可能通过，靠采集端产出真图兜底。
 */
function assertJpegComplete(buf: Buffer): void {
  let off = 2; // SOI 已由 parseJpegSize 验证
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) {
      throw new ScreenshotValidationError("truncated", "JPEG 标记流损坏（扫描段前截断）");
    }
    const marker = buf[off + 1]!;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      off += 2;
      continue;
    }
    if (marker === 0xd9) break; // 还没见到 SOS 就 EOI = 无扫描数据
    const segLen = buf.readUInt16BE(off + 2);
    if (segLen < 2 || off + 2 + segLen > buf.length) {
      throw new ScreenshotValidationError("truncated", "JPEG 段截断");
    }
    if (marker === 0xda) {
      const scanStart = off + 2 + segLen;
      const endsWithEoi = buf.length >= 2 && buf[buf.length - 2] === 0xff && buf[buf.length - 1] === 0xd9;
      if (!endsWithEoi || buf.length - 2 <= scanStart) {
        throw new ScreenshotValidationError("truncated", "JPEG 扫描数据截断（缺 EOI 或扫描数据为空）");
      }
      return;
    }
    off += 2 + segLen;
  }
  throw new ScreenshotValidationError("truncated", "JPEG 无扫描段（SOS），疑似截断");
}

/** 上传/采集共用的截图验收：格式、体积、尺寸、宽高比、结构完整性全过才算真图 */
export function validateScreenshotJpeg(buf: Buffer): ScreenshotImageInfo {
  if (buf.length === 0) {
    throw new ScreenshotValidationError("empty", "截图为空");
  }
  if (buf.length > SCREENSHOT_MAX_BYTES) {
    throw new ScreenshotValidationError(
      "too_large",
      `截图 ${Math.round(buf.length / 1024)}KB 超过单图上限 ${SCREENSHOT_MAX_BYTES / 1024}KB`,
    );
  }
  const { width, height } = parseJpegSize(buf);
  if (
    width < SCREENSHOT_MIN_WIDTH || width > SCREENSHOT_MAX_WIDTH ||
    height < SCREENSHOT_MIN_HEIGHT || height > SCREENSHOT_MAX_HEIGHT
  ) {
    throw new ScreenshotValidationError("bad_size", `截图尺寸 ${width}×${height} 不在可接受范围`);
  }
  const aspect = width / height;
  if (aspect < 1.1 || aspect > 2.2) {
    throw new ScreenshotValidationError("bad_aspect", `截图宽高比 ${aspect.toFixed(2)} 不像桌面视口`);
  }
  assertJpegComplete(buf);
  return { width, height, bytes: buf.length };
}

const SAFE_SITE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_ASSET_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.jpg$/;

/** 资产文件名：siteId + 内容哈希（同内容同名、换图必换名，缓存可长存） */
export function screenshotAssetFileName(siteId: string, buf: Buffer): string {
  if (!SAFE_SITE_ID.test(siteId)) {
    throw new ScreenshotValidationError("bad_site_id", `站点 id 不可作资产文件名：${siteId}`);
  }
  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 8);
  return `${siteId}-${hash}.jpg`;
}

export function screenshotAssetKey(fileName: string): string {
  // 浏览器侧同源路径：经 web 的 /api/hub/* 代理转发到中枢 /api/assets/screenshots/:file
  // （与图标代理 /api/hub/assets/icon 同口径；裸 /api/assets/... 在 web 源上无此路由）。
  return `/api/hub/assets/screenshots/${fileName}`;
}

/** 从 assetKey 还原文件名（删除旧图用）；不合规返回 null */
export function screenshotFileNameFromKey(assetKey: string | null): string | null {
  if (!assetKey) return null;
  const name = basename(assetKey);
  return SAFE_ASSET_FILE.test(name) ? name : null;
}

/** 落盘（tmp + rename 原子替换）；返回 assetKey。目录不存在时创建。 */
export async function storeScreenshotAsset(
  dir: string,
  siteId: string,
  buf: Buffer,
): Promise<{ assetKey: string; fileName: string }> {
  const fileName = screenshotAssetFileName(siteId, buf);
  const full = containedAssetPath(dir, fileName);
  if (!full) {
    throw new ScreenshotValidationError("bad_site_id", `站点 id 不可作资产文件名：${siteId}`);
  }
  await mkdir(dir, { recursive: true });
  // tmp 由已收容的 full 派生（同目录、同名加后缀），不直接拼 fileName——
  // 否则 tmp 路径绕过 containedAssetPath，CodeQL 184 仍判路径注入。
  const tmp = `${full}.tmp-${process.pid}`;
  await writeFile(tmp, buf);
  await rename(tmp, full);
  return { assetKey: screenshotAssetKey(fileName), fileName };
}

/**
 * 资产路径收容：文件名先过白名单正则，再解析绝对路径并断言仍在资产目录内
 * （双保险——正则防穿越字符，收容断言防符号链接/编码变体绕过）。
 * 不合规返回 null，调用方按「不存在」处理，不泄露目录外任何信息。
 */
function containedAssetPath(dir: string, fileName: string): string | null {
  if (!SAFE_ASSET_FILE.test(fileName) || fileName.includes("..")) return null;
  const root = resolve(dir);
  const full = resolve(root, fileName);
  return full.startsWith(root + sep) ? full : null;
}

export async function readScreenshotAsset(dir: string, fileName: string): Promise<Buffer | null> {
  const full = containedAssetPath(dir, fileName);
  if (!full) return null;
  try {
    return await readFile(full);
  } catch {
    return null;
  }
}

export async function deleteScreenshotAsset(dir: string, fileName: string): Promise<void> {
  const full = containedAssetPath(dir, fileName);
  if (!full) return;
  await unlink(full).catch(() => {
    // 文件已不存在即达成目的（删除是幂等的）
  });
}
