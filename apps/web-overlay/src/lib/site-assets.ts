// Node-only upload processing. No storage/auth imports: tests never touch the hub.
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { AssetKind } from '../services/siteConfigService'

export const MAX_ASSET_INPUT_PIXELS = 16_000_000
export const MASKABLE_CONTENT_SIZE = 288
const MASKABLE_SIZE = 512
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 }

export const ASSET_MAX_BYTES: Record<AssetKind, number> = {
  logo: 512 * 1024,
  favicon: 128 * 1024,
  ogImage: 1024 * 1024,
  appleTouchIcon: 512 * 1024,
  pwaIcon192: 512 * 1024,
  pwaIcon512: 1024 * 1024,
  pwaMaskable512: 1024 * 1024,
}

const REQUIRED_SIZE: Partial<Record<AssetKind, number>> = {
  appleTouchIcon: 180,
  pwaIcon192: 192,
  pwaIcon512: 512,
  pwaMaskable512: 512,
}
const FORMATS = new Map<string, 'png' | 'jpeg' | 'webp' | 'ico'>([
  ['image/png', 'png'],
  ['image/jpeg', 'jpeg'],
  ['image/webp', 'webp'],
  ['image/x-icon', 'ico'],
  ['image/vnd.microsoft.icon', 'ico'],
])

export class SiteAssetValidationError extends Error {
  // 站点资源校验错误的构造：错误名固定，默认状态码 400
  constructor(message: string, public readonly status: 400 | 413 | 415 = 400) {
    super(message)
    this.name = 'SiteAssetValidationError'
  }
}

/** Check declared fields before reading the File into another buffer. */
export function validateSiteAssetUpload(kind: string, mime: string, bytes: number): asserts kind is AssetKind {
  if (!Object.prototype.hasOwnProperty.call(ASSET_MAX_BYTES, kind)) {
    throw new SiteAssetValidationError('未知的图片类型，允许：' + Object.keys(ASSET_MAX_BYTES).join('/'))
  }
  const assetKind = kind as AssetKind
  if (!FORMATS.has(mime)) {
    throw new SiteAssetValidationError('只接受 PNG / JPEG / WebP / ICO（不接受 SVG）', 415)
  }
  if (REQUIRED_SIZE[assetKind] && mime !== 'image/png') {
    throw new SiteAssetValidationError(`${kind} 必须上传 PNG 图片`, 415)
  }
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new SiteAssetValidationError('图片文件不能为空')
  }
  if (bytes > ASSET_MAX_BYTES[assetKind]) {
    throw new SiteAssetValidationError(`文件过大（${kind} 上限 ${ASSET_MAX_BYTES[assetKind] / 1024} KB）`, 413)
  }
}

// 按魔数识别位图格式：PNG/JPEG/WebP，认不出返回 undefined
function bitmapFormat(input: Buffer): 'png' | 'jpeg' | 'webp' | undefined {
  const format = detectImageFormat(input);
  return format === 'png' || format === 'jpeg' || format === 'webp' ? format : undefined;
}

/** magic bytes 判定实际图片格式（R59/R60 共用口径：声明 MIME 必须与它一致）。 */
export type DetectedImageFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'avif' | 'ico';

export function detectImageFormat(input: Buffer | Uint8Array): DetectedImageFormat | undefined {
  const b = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (b.length >= 6 && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a')) return 'gif';
  if (
    b.length >= 12 &&
    b.toString('ascii', 4, 8) === 'ftyp' &&
    (b.toString('ascii', 8, 12) === 'avif' || b.toString('ascii', 8, 12) === 'avis')
  ) {
    return 'avif';
  }
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'ico';
  return undefined;
}

/** 声明 MIME → 期望的实际格式（U2 data URL 头与 U1 FORMATS 的交集口径）。 */
export function formatForDeclaredMime(mime: string): DetectedImageFormat | undefined {
  switch (mime.toLowerCase()) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpeg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/avif':
      return 'avif';
    case 'image/x-icon':
    case 'image/vnd.microsoft.icon':
      return 'ico';
    default:
      return undefined;
  }
}

export interface NormalizedUploadImage {
  format: DetectedImageFormat;
  ext: string;
  /** 归一化后的字节：位图经 sharp 重编码；gif/avif/ico 为校验后的原字节（见下）。 */
  buffer: Buffer;
  width: number | null;
  height: number | null;
}

/**
 * 通用位图校验 + 归一化（R59：U2 复用 U1 管线；R60 的 api 侧用同款 magic 口径，见 assets.ts）。
 *
 * - magic bytes 必须与声明 MIME 一致，否则抛错（调用方回 415）；
 * - png/jpeg/webp 经 sharp 全解码重编码（剥离元数据与尾部附加数据），与 U1 同款；
 * - gif/avif/ico 不重编码：sharp 无 ICO 解码器、GIF 动图重编码会丢帧、
 *   AVIF 重编码成本高——但 magic bytes 已验，且调用方的 isSafeImageBytes
 *   文本扫描仍保留作第二道防线；ico 另做目录边界截断（R63）。
 */
export async function normalizeUploadImage(
  input: Buffer,
  declaredMime: string,
): Promise<NormalizedUploadImage> {
  const expected = formatForDeclaredMime(declaredMime);
  if (!expected) throw new SiteAssetValidationError('只接受 PNG / JPEG / GIF / WebP / ICO / AVIF 位图格式（不接受 SVG）', 415);
  const actual = detectImageFormat(input);
  if (actual !== expected) {
    throw new SiteAssetValidationError('图片实际格式与声明的 MIME 不符', 415);
  }
  const format = actual;
  const ext = format === 'jpeg' ? 'jpg' : format;
  if (format === 'ico') {
    const { width, height } = validateIco(input);
    return { format, ext, buffer: truncateIcoToDirectory(input), width, height };
  }
  if (format === 'gif' || format === 'avif') {
    // 不重编码（见上），但仍要求非空且 magic bytes 已验；尺寸未知不阻塞上传。
    if (input.length === 0) throw new SiteAssetValidationError('图片文件不能为空');
    return { format, ext, buffer: input, width: null, height: null };
  }
  try {
    const image = sharp(input, { limitInputPixels: MAX_ASSET_INPUT_PIXELS, failOn: 'warning' });
    const metadata = await image.metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height) {
      throw new SiteAssetValidationError('无法识别图片的实际格式或尺寸');
    }
    if ((metadata.pages ?? 1) !== 1) throw new SiteAssetValidationError('请上传单帧静态图片');
    if (metadata.width * metadata.height > MAX_ASSET_INPUT_PIXELS) {
      throw new SiteAssetValidationError(`图片不能超过 ${MAX_ASSET_INPUT_PIXELS} 像素`);
    }
    const output = await image.rotate().toFormat(format).toBuffer({ resolveWithObject: true });
    return { format, ext, buffer: output.data, width: output.info.width, height: output.info.height };
  } catch (error) {
    if (error instanceof SiteAssetValidationError) throw error;
    throw new SiteAssetValidationError(`图片无法完整解码，文件可能损坏或超过 ${MAX_ASSET_INPUT_PIXELS} 输入像素上限`);
  }
}

/** sharp has no ICO decoder. Preserve existing ICO support with container validation. */
function validateIco(input: Buffer): { width: number; height: number } {
  // ICO 解析失败时抛出的校验错误构造器（ICO 头或图像目录无效/越界）
  const invalid = () => new SiteAssetValidationError('ICO 头或图像目录无效/越界')
  if (input.length < 6 || input.readUInt16LE(0) !== 0 || input.readUInt16LE(2) !== 1) throw invalid()
  const count = input.readUInt16LE(4)
  const directoryEnd = 6 + count * 16
  if (!count || directoryEnd > input.length) throw invalid()
  let width = 0
  let height = 0
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16
    const bytes = input.readUInt32LE(entry + 8)
    const offset = input.readUInt32LE(entry + 12)
    if (input[entry + 3] !== 0 || !bytes || offset < directoryEnd || offset + bytes > input.length) throw invalid()
    const w = input[entry] || 256
    const h = input[entry + 1] || 256
    if (w * h > width * height) { width = w; height = h }
  }
  return { width, height }
}

/**
 * R63：ICO 截断到目录声明的最大边界，丢弃尾部附加数据。
 * validateIco 已校验每个目录项的 offset + bytes 不越界；尾部附加数据
 * （目录未声明的字节）原样存入等于留着未校验的载荷，截掉它。
 * 调用前必须先过 validateIco（本函数自身不重复校验，非法输入直接抛错）。
 */
export function truncateIcoToDirectory(input: Buffer): Buffer {
  if (input.length < 6 || input.readUInt16LE(0) !== 0 || input.readUInt16LE(2) !== 1) {
    throw new SiteAssetValidationError('ICO 头或图像目录无效/越界');
  }
  const count = input.readUInt16LE(4);
  const directoryEnd = 6 + count * 16;
  let maxEnd = directoryEnd;
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const bytes = input.readUInt32LE(entry + 8);
    const offset = input.readUInt32LE(entry + 12);
    if (!bytes || offset < directoryEnd || offset + bytes > input.length) {
      throw new SiteAssetValidationError('ICO 头或图像目录无效/越界');
    }
    maxEnd = Math.max(maxEnd, offset + bytes);
  }
  return Buffer.from(input.subarray(0, maxEnd));
}

interface PreparedSiteAsset {
  buffer: Buffer
  kind: AssetKind
  mime: string
  ext: string
  bytes: number
  sha256: string
  width: number
  height: number
}

/** Validate actual pixels (metadata alone is insufficient), then hash the final output. */
export async function prepareSiteAsset(kind: string, mime: string, input: Buffer): Promise<PreparedSiteAsset> {
  validateSiteAssetUpload(kind, mime, input.length)
  const format = FORMATS.get(mime)!
  let buffer: Buffer
  let width: number
  let height: number

  if (format === 'ico') {
    ;({ width, height } = validateIco(input))
    // R63：截断到目录声明的最大边界，丢弃尾部附加数据（不再原样存入）
    buffer = truncateIcoToDirectory(input)
  } else {
    if (bitmapFormat(input) !== format) {
      throw new SiteAssetValidationError('图片实际格式与声明的 MIME 不符', 415)
    }
    try {
      const image = sharp(input, { limitInputPixels: MAX_ASSET_INPUT_PIXELS, failOn: 'warning' })
      const metadata = await image.metadata()
      if (metadata.format !== format || !metadata.width || !metadata.height) {
        throw new SiteAssetValidationError('无法识别图片的实际格式或尺寸')
      }
      if ((metadata.pages ?? 1) !== 1) throw new SiteAssetValidationError('请上传单帧静态图片')
      if (metadata.width * metadata.height > MAX_ASSET_INPUT_PIXELS) {
        throw new SiteAssetValidationError(`图片不能超过 ${MAX_ASSET_INPUT_PIXELS} 像素`)
      }
      const size = REQUIRED_SIZE[kind]
      if (size && (metadata.width !== size || metadata.height !== size)) {
        throw new SiteAssetValidationError(`${kind} 必须是 ${size}×${size} PNG，当前为 ${metadata.width}×${metadata.height}`)
      }

      // Re-encoding forces a full decode and strips untrusted trailing data/metadata.
      if (kind === 'pwaMaskable512') {
        // 正方形角点也必须落在半径 204.8 的安全圆内：144 * sqrt(2) < 204.8。
        const inset = await image.rotate().resize(MASKABLE_CONTENT_SIZE, MASKABLE_CONTENT_SIZE, {
          fit: 'contain', position: 'centre', background: { ...WHITE, alpha: 0 },
        }).png().toBuffer()
        const padding = (MASKABLE_SIZE - MASKABLE_CONTENT_SIZE) / 2
        const output = await sharp({ create: { width: MASKABLE_SIZE, height: MASKABLE_SIZE, channels: 3, background: WHITE } })
          .composite([{ input: inset, left: padding, top: padding }])
          .removeAlpha().png().toBuffer({ resolveWithObject: true })
        buffer = output.data
        width = output.info.width
        height = output.info.height
      } else {
        const output = await image.rotate().toFormat(format).toBuffer({ resolveWithObject: true })
        buffer = output.data
        width = output.info.width
        height = output.info.height
      }
    } catch (error) {
      if (error instanceof SiteAssetValidationError) throw error
      throw new SiteAssetValidationError(`图片无法完整解码，文件可能损坏或超过 ${MAX_ASSET_INPUT_PIXELS} 输入像素上限`)
    }
  }

  if (buffer.length > ASSET_MAX_BYTES[kind]) {
    throw new SiteAssetValidationError(`处理后的图片过大（${kind} 上限 ${ASSET_MAX_BYTES[kind] / 1024} KB）`, 413)
  }
  return {
    buffer, kind, mime, ext: format === 'jpeg' ? 'jpg' : format,
    bytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    width, height,
  }
}
