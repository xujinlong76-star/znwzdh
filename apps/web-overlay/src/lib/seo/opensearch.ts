import { escapeXml } from './feed'

/**
 * OpenSearch 描述（/opensearch.xml）：让浏览器把本站添加为地址栏
 * 搜索引擎（复访入口）。此前只有 SearchAction JSON-LD、描述文件
 * 404，浏览器无从发现。搜索模板与 SearchAction 同口径
 * （/search?q=…），只是占位符按 OpenSearch 规范写 {searchTerms}。
 * origin 由调用方从配置解析后传入，本函数不读请求头。
 */
export function buildOpenSearchXml(origin: string, brand: string): string {
  const base = origin.replace(/\/+$/, '')
  const brandName = brand.trim() || '58q8'
  // OpenSearch 1.1 规范 ShortName 须 ≤16 字符；basic.title 上限
  // 120 字，完整标题作品牌会超限致浏览器拒绝注册，故超限回退
  // 短名（Description 无此限，仍保留品牌全称）。
  const name = [...brandName].length > 16 ? '58q8' : brandName
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">',
    `  <ShortName>${escapeXml(name)}</ShortName>`,
    `  <Description>${escapeXml(`${brandName} 站内搜索：AI 工具与网址导航`)}</Description>`,
    '  <InputEncoding>UTF-8</InputEncoding>',
    `  <Image width="16" height="16" type="image/x-icon">${escapeXml(`${base}/favicon.ico`)}</Image>`,
    `  <Url type="text/html" template="${escapeXml(`${base}/search?q={searchTerms}`)}"/>`,
    `  <Url type="application/opensearchdescription+xml" rel="self" template="${escapeXml(`${base}/opensearch.xml`)}"/>`,
    '</OpenSearchDescription>',
    '',
  ].join('\n')
}
