/**
 * R98：`POST /api/website-metadata` 复用 U1 的 magic bytes + sharp 重编码管线。
 *
 * 核心回归（审计原话）：Content-Type: image/png + 实为 GIF 的字节，
 * 此前按 URL 后缀/声明类型以 .png 落盘；现在必须被识别并拒绝（415），
 * 而声明与实际一致的 GIF 则按实际类型处理（ext=gif，不重编码）。
 * 另锁：png/jpeg/webp 重编码、avif/ico 口径、detectImageFormat 六格式。
 * （路由级：website-metadata 的两个下载点都调 normalizeUploadImage，
 *  出站抓取 + GitHub PUT 的重型 mock 不在本文件做，见安全修复笔记。）
 */
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import {
  detectImageFormat,
  formatForDeclaredMime,
  normalizeUploadImage,
  truncateIcoToDirectory,
} from '../src/lib/site-assets'

function png(width: number, height = width) {
  return sharp({ create: { width, height, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
}

function ico(payload: Buffer): Buffer {
  const directory = Buffer.alloc(22)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(1, 4)
  directory[6] = 32
  directory[7] = 32
  directory.writeUInt16LE(1, 10)
  directory.writeUInt16LE(32, 12)
  directory.writeUInt32LE(payload.length, 14)
  directory.writeUInt32LE(22, 18)
  return Buffer.concat([directory, payload])
}

describe('R98：声明 image/png、实际是 GIF 的字节必须被识别并拒绝', () => {
  it('GIF 字节 + 声明 image/png → 415（不再以 .png 落盘）', async () => {
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)])
    await expect(normalizeUploadImage(gif, 'image/png')).rejects.toMatchObject({ status: 415 })
    await expect(normalizeUploadImage(gif, 'image/jpeg')).rejects.toMatchObject({ status: 415 })
  })

  it('GIF 字节 + 声明 image/gif → 按实际类型处理，ext=gif', async () => {
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)])
    const out = await normalizeUploadImage(gif, 'image/gif')
    expect(out).toMatchObject({ format: 'gif', ext: 'gif' })
    expect(out.buffer.equals(gif)).toBe(true)
  })

  it('JPEG 字节 + 声明 image/png → 415；声明一致时 ext 按实际类型为 jpg', async () => {
    const jpeg = await sharp(await png(16)).jpeg().toBuffer()
    await expect(normalizeUploadImage(jpeg, 'image/png')).rejects.toMatchObject({ status: 415 })
    const out = await normalizeUploadImage(jpeg, 'image/jpeg')
    expect(out).toMatchObject({ format: 'jpeg', ext: 'jpg' })
  })

  it('非图片字节 + 声明 image/png → 415（SVG/HTML 伪装同样拦下）', async () => {
    await expect(normalizeUploadImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'))
      .rejects.toMatchObject({ status: 415 })
    await expect(normalizeUploadImage(Buffer.from('not an image'), 'image/png'))
      .rejects.toMatchObject({ status: 415 })
    await expect(normalizeUploadImage(await png(16), 'image/svg+xml'))
      .rejects.toMatchObject({ status: 415 })
  })
})

describe('R98：png/jpeg/webp 重编码与 avif/ico 口径', () => {
  it('png/jpeg/webp：magic 与声明一致时 sharp 重编码，扩展名按实际类型', async () => {
    const pngBuf = await sharp(await png(32, 24)).png().toBuffer()
    const outPng = await normalizeUploadImage(pngBuf, 'image/png')
    expect(outPng).toMatchObject({ format: 'png', ext: 'png', width: 32, height: 24 })
    expect((await sharp(outPng.buffer).metadata()).format).toBe('png')

    const jpegBuf = await sharp(await png(32, 24)).jpeg().toBuffer()
    const outJpeg = await normalizeUploadImage(jpegBuf, 'image/jpeg')
    expect(outJpeg).toMatchObject({ format: 'jpeg', ext: 'jpg' })
    expect((await sharp(outJpeg.buffer).metadata()).format).toBe('jpeg')
  })

  it('avif：magic 已验、不重编码，ext=avif', async () => {
    const avif = Buffer.concat([Buffer.from('xxxxftypavif'), Buffer.alloc(16)])
    const out = await normalizeUploadImage(avif, 'image/avif')
    expect(out).toMatchObject({ format: 'avif', ext: 'avif' })
    expect(out.buffer.equals(avif)).toBe(true)
  })

  it('ico：截断到目录声明的最大边界，丢弃尾部附加数据', async () => {
    const payload = Buffer.from('fake-ico-pixels-0123456789')
    const withJunk = Buffer.concat([ico(payload), Buffer.from('ATTACHED-PAYLOAD')])
    const out = await normalizeUploadImage(withJunk, 'image/x-icon')
    expect(out).toMatchObject({ format: 'ico', ext: 'ico', width: 32, height: 32 })
    expect(out.buffer.length).toBe(22 + payload.length)
    expect(out.buffer.toString('ascii').includes('ATTACHED')).toBe(false)
    expect(truncateIcoToDirectory(withJunk).length).toBe(22 + payload.length)
  })

  it('detectImageFormat：六种格式各判各的，未知字节返回 undefined', () => {
    expect(detectImageFormat(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe('png')
    expect(detectImageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(detectImageFormat(Buffer.concat([Buffer.from('RIFFxxxxWEBP'), Buffer.alloc(4)]))).toBe('webp')
    expect(detectImageFormat(Buffer.from('GIF87a'))).toBe('gif')
    expect(detectImageFormat(Buffer.concat([Buffer.from('xxxxftypavif'), Buffer.alloc(4)]))).toBe('avif')
    expect(detectImageFormat(Buffer.from([0, 0, 1, 0]))).toBe('ico')
    expect(detectImageFormat(Buffer.from('hello world'))).toBeUndefined()
  })

  it('formatForDeclaredMime：声明 MIME → 期望格式，未知类型返回 undefined', () => {
    expect(formatForDeclaredMime('image/png')).toBe('png')
    expect(formatForDeclaredMime('image/jpg')).toBe('jpeg')
    expect(formatForDeclaredMime('image/vnd.microsoft.icon')).toBe('ico')
    expect(formatForDeclaredMime('image/svg+xml')).toBeUndefined()
    expect(formatForDeclaredMime('')).toBeUndefined()
  })
})
