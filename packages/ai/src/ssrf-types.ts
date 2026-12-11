/**
 * guardedFetch 的请求/响应类型（自 ssrf.ts 搬移，巨石棘轮 delta 归零）。
 *
 * 纯类型模块、无运行时代码：ssrf.ts 以 import type 消费并再导出，
 * @navhub/ai 的公开面（GuardedFetchResult / GuardedFetchRequest）不变。
 */

export interface GuardedFetchResult {
  finalUrl: string;
  status: number;
  contentType: string | null;
  /** 实际解码使用的字符集（utf-8 / gb18030），供采集诊断与元数据追溯 */
  charset?: string;
  body: string;
  /**
   * 解码前的原始响应字节（与 body 同一截断口径）。
   * body 是 UTF-8 有损解码，二进制载荷（如未带 Content-Encoding 的
   * sitemap.xml.gz 文件体）经 body 往返会被替换符污染、无法还原；
   * 需要按字节处理载荷的调用方（采集解析层）读这里。SSRF 校验与
   * 截断语义与 body 完全一致，不构成第二条抓取路径。
   */
  bodyBytes: Uint8Array;
  truncated: boolean;
  /** 真正读进内存的响应体字节数（触发截断时等于上限，不是对端声称的总大小） */
  bytes: number;
  redirects: string[];
  /**
   * 对端给的缓存校验器。调用方存起来，下次带 `If-None-Match` /
   * `If-Modified-Since` 做条件请求，回 304 就复用上次判定——
   * 这是链接检查器（lychee 等）避免重复抓取的通用做法。
   */
  etag?: string;
  lastModified?: string;
}

export interface GuardedFetchRequest {
  /** HTTP 方法，默认 GET；仅允许 GET/HEAD/POST/PUT/PATCH/DELETE。 */
  method?: string | undefined;
  /** 请求头。Host/Content-Length/Connection 等逐跳头会被丢弃。 */
  headers?: Record<string, string>;
  /** 请求体，仅支持字符串或 URLSearchParams；GET/HEAD 不得携带。 */
  body?: string | URLSearchParams | undefined;
  /** 未显式提供 Accept 时的默认值。 */
  accept?: string;
  /** 外部传入的取消信号（如任务队列超时或主动中止） */
  signal?: AbortSignal | undefined;
}
