/**
 * Speculative Intent Pre-execution Engine (推测意图 0-RTT 原地预执行引擎)
 *
 * 核心设计目标：
 * 当用户在搜索框输入特定技术文本时（Base64、时间戳、RGB/HEX颜色、算术表达式、JSON、URL编码、哈希、CIDR、UUID/ULID、存储字节等），
 * 系统不再仅仅返回外链结果，而是在 0 毫秒内原地预执行并生成即时计算结果（Micro-Widget）。
 */

import { evaluateArithmeticExpression, formatArithmeticResult } from './arithmetic'

export type SpeculativeIntentType =
  | 'cron'
  | 'jwt'
  | 'curl_to_fetch'
  | 'base64_decode'
  | 'base64_encode'
  | 'timestamp'
  | 'color'
  | 'math'
  | 'json_format'
  | 'url_decode'
  | 'url_encode'
  | 'hash_detect'
  | 'ip_detect'
  | 'cidr'
  | 'uuid'
  | 'byte_size'
  | 'regex'
  | 'semver'
  | 'http_status'
  | 'date_to_ts'
  | 'hash_calc';

/** 浏览器端推测性意图解析 */
export interface SpeculativeIntentResult {
  type: SpeculativeIntentType;
  title: string;
  subtitle: string;
  previewValue: string;
  actionLabel: string;
  copyValue?: string;
  details?: Record<string, string>;
}

function safeBase64Encode(raw: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(raw, 'utf-8').toString('base64');
  }
  if (typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b !== undefined) binary += String.fromCharCode(b);
    }
    return btoa(binary);
  }
  return btoa(unescape(encodeURIComponent(raw)));
}

function safeBase64Decode(candidate: string): { decoded: string; reEncoded: string } | null {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(candidate, 'base64');
    return {
      decoded: buf.toString('utf-8'),
      reEncoded: buf.toString('base64'),
    };
  }
  try {
    const binary = atob(candidate);
    let decoded = '';
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      decoded = new TextDecoder().decode(bytes);
    } else {
      decoded = decodeURIComponent(escape(binary));
    }
    return {
      decoded,
      reEncoded: safeBase64Encode(decoded),
    };
  } catch {
    return null;
  }
}

/**
 * 尝试安全解析与解码 Base64 字符串
 */
function tryParseBase64(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicitDecode = trimmed.startsWith('b64:') || trimmed.startsWith('base64:');
  const explicitEncode = trimmed.startsWith('b64e:') || trimmed.startsWith('base64e:');

  if (explicitEncode) {
    const raw = trimmed.replace(/^(b64e:|base64e:)\s*/, '');
    if (!raw) return null;
    try {
      const encoded = safeBase64Encode(raw);
      return {
        type: 'base64_encode',
        title: 'Base64 快速编码',
        subtitle: `原始文本: ${raw.slice(0, 30)}${raw.length > 30 ? '...' : ''}`,
        previewValue: encoded,
        actionLabel: '复制编码结果',
        copyValue: encoded,
      };
    } catch {
      return null;
    }
  }

  const candidate = explicitDecode
    ? trimmed.replace(/^(b64:|base64:)\s*/, '')
    : trimmed;

  // 必须满足 Base64 字符集与最小长度（非显式指令需至少8位且非纯数字）
  if (!explicitDecode) {
    if (candidate.length < 8) return null;
    if (/^\d+$/.test(candidate)) return null; // 排除纯数字时间戳/端口
    if (!/^[A-Za-z0-9+/=_-]+$/.test(candidate)) return null;
  }

  try {
    const res = safeBase64Decode(candidate);
    if (!res) return null;
    const { decoded, reEncoded } = res;

    // 检查解码后是否包含有效可打印字符且重编码一致性或显式指令
    const isPrintable = /^[\x20-\x7E\r\n\t\u4e00-\u9fa5]+$/.test(decoded);
    const isNormalizedBase64 = candidate.replace(/=+$/, '') === reEncoded.replace(/=+$/, '');

    if ((explicitDecode || (isPrintable && isNormalizedBase64)) && decoded.length > 0) {
      return {
        type: 'base64_decode',
        title: 'Base64 即刻解码',
        subtitle: `字符长度: ${decoded.length} 字节`,
        previewValue: decoded,
        actionLabel: '复制解码内容',
        copyValue: decoded,
      };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * 时间戳意图解析（支持秒级 10 位与毫秒级 13 位）
 */

/**
 * 自然日期时间转时间戳 (yyyy-MM-dd / yyyy/MM/dd / yyyy-MM-dd HH:mm:ss 等)
 */
function tryParseDateToTimestamp(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicit = trimmed.startsWith('date:') || trimmed.startsWith('dt:');
  const body = explicit ? trimmed.replace(/^(date:|dt:)s*/, '') : trimmed;

  // 严格匹配常见的日期时间格式：YYYY-MM-DD 或 YYYY/MM/DD，可选 HH:mm 或 HH:mm:ss
  const m = body.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (!m) return null;

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  const second = m[6] !== undefined ? Number(m[6]) : 0;

  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const d = new Date(year, month - 1, day, hour, minute, second);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null; // 非法日期如 2月30日
  }

  const ms = d.getTime();
  const sec = Math.floor(ms / 1000);
  const iso = d.toISOString();
  const localStr = d.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });

  return {
    type: 'date_to_ts',
    title: '日期时间转时间戳',
    subtitle: `${localStr} ➔ ${sec}s / ${ms}ms`,
    previewValue: `${sec} (秒) / ${ms} (毫秒)`,
    actionLabel: '复制秒级时间戳',
    copyValue: sec.toString(),
    details: {
      '标准时间': localStr,
      '秒级戳 (10位)': sec.toString(),
      '毫秒级戳 (13位)': ms.toString(),
      'UTC ISO': iso,
    },
  };
}

function tryParseTimestamp(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicit = trimmed.startsWith('ts:') || trimmed.startsWith('time:');
  const numStr = explicit ? trimmed.replace(/^(ts:|time:)\s*/, '') : trimmed;

  if (!/^\d{10}(\d{3})?$/.test(numStr)) return null;

  const num = Number.parseInt(numStr, 10);
  if (Number.isNaN(num)) return null;

  const ms = numStr.length === 10 ? num * 1000 : num;
  const date = new Date(ms);

  // 合理性区间：2000 年至 2050 年之间
  if (date.getFullYear() < 2000 || date.getFullYear() > 2050) return null;

  const iso = date.toISOString();
  const local = date.toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
  const diffSec = Math.round((Date.now() - ms) / 1000);
  let relative = '';
  if (Math.abs(diffSec) < 60) relative = '刚刚';
  else if (Math.abs(diffSec) < 3600) relative = `${Math.floor(Math.abs(diffSec) / 60)} 分钟${diffSec > 0 ? '前' : '后'}`;
  else if (Math.abs(diffSec) < 86400) relative = `${Math.floor(Math.abs(diffSec) / 3600)} 小时${diffSec > 0 ? '前' : '后'}`;
  else relative = `${Math.floor(Math.abs(diffSec) / 86400)} 天${diffSec > 0 ? '前' : '后'}`;

  return {
    type: 'timestamp',
    title: 'Unix 时间戳转换',
    subtitle: `${numStr.length === 10 ? '秒级' : '毫秒级'}时间戳 · ${relative}`,
    previewValue: `${local} (${iso})`,
    actionLabel: '复制 ISO 时间',
    copyValue: iso,
    details: {
      '本地时间': local,
      'UTC 时间': iso,
      '相对时间': relative,
      'Unix 秒': Math.floor(ms / 1000).toString(),
      'Unix 毫秒': ms.toString(),
    },
  };
}

/**
 * 颜色意图解析 (HEX, RGB, HSL)
 */
function tryParseColor(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();

  // HEX 匹配：裸 3 位 hex（如 abc/add/bed）误触发太多短查询，要求 # 前缀或长度>=6
  const hexMatch = trimmed.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
  if (hexMatch && hexMatch[1]) {
    const rawHex = hexMatch[1];
    if (!trimmed.startsWith('#') && rawHex.length === 3) return null;
    let hex = rawHex;
    if (hex.length === 3) {
      hex = hex.split('').map((c) => c + c).join('');
    }
    const alpha = hex.length === 8 ? hex.slice(6, 8) : null;
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const fullHex = `#${hex.toUpperCase()}`;
    const rgbStr = `rgb(${r}, ${g}, ${b})`;

    return {
      type: 'color',
      title: '颜色即刻速览',
      subtitle: `${fullHex} · ${rgbStr}${alpha ? ` · alpha ${alpha}` : ''}`,
      previewValue: fullHex,
      actionLabel: '复制 HEX 色值',
      copyValue: fullHex,
      details: {
        HEX: fullHex,
        RGB: rgbStr,
        ...(alpha ? { Alpha: alpha } : {}),
      },
    };
  }

  // RGB 匹配
  const rgbMatch = trimmed.match(/^rgba?\((\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})(?:,\s*([\d.]+))?\)$/i);
  if (rgbMatch && rgbMatch[1] && rgbMatch[2] && rgbMatch[3]) {
    const r = Math.min(255, Number.parseInt(rgbMatch[1], 10));
    const g = Math.min(255, Number.parseInt(rgbMatch[2], 10));
    const b = Math.min(255, Number.parseInt(rgbMatch[3], 10));
    const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`;
    return {
      type: 'color',
      title: 'RGB 颜色速览',
      subtitle: `${hex} · rgb(${r}, ${g}, ${b})`,
      previewValue: hex,
      actionLabel: '复制 HEX 色值',
      copyValue: hex,
      details: {
        HEX: hex,
        RGB: `rgb(${r}, ${g}, ${b})`,
      },
    };
  }

  return null;
}

/**
 * 纯算术表达式求值（安全计算，杜绝 unsafe eval）
 */
function tryParseMath(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  // 排除形如 YYYY-MM-DD 或 YYYY/MM/DD 的日期格式，防止 2026-02-30 被误算为 2026 - 2 - 30
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(trimmed)) return null;
  // 表达式长度上限：防止长串每击键解析一次阻塞主线程（DoS 面）
  if (trimmed.length > 256) return null;
  // 必须包含至少一个算术运算符，且仅包含数字、小数点、括号、运算符与空白
  if (!/[+\-*/%^]/.test(trimmed)) return null;
  if (!/^[\d\s+\-*/%^().]+$/.test(trimmed)) return null;

  // 避免将类似版本号或单一负数判断为算式
  if (/^\d+(\.\d+)+$/.test(trimmed)) return null;

  const result = evaluateArithmeticExpression(trimmed);
  if (result === null) return null;

  const formatted = formatArithmeticResult(result);
  return {
    type: 'math',
    title: '算术即刻计算',
    subtitle: `${trimmed} =`,
    previewValue: formatted,
    actionLabel: '复制计算结果',
    copyValue: formatted,
  };
}

/**
 * JSON 快速校验与美化
 */
function tryParseJson(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}')) && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return null;
  }
  if (trimmed.length < 5) return null;

  try {
    const parsed = JSON.parse(trimmed);
    const pretty = JSON.stringify(parsed, null, 2);
    const isArray = Array.isArray(parsed);
    const count = isArray ? parsed.length : Object.keys(parsed).length;

    return {
      type: 'json_format',
      title: 'JSON 格式验证与美化',
      subtitle: `有效 JSON · ${isArray ? `${count} 项数组` : `${count} 个属性键`}`,
      previewValue: pretty.length > 120 ? pretty.slice(0, 120) + '...' : pretty,
      actionLabel: '复制美化 JSON',
      copyValue: pretty,
    };
  } catch {
    return null;
  }
}

/**
 * URL 编码/解码
 */
function tryParseUrlEncoding(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (trimmed.startsWith('urle:')) {
    const raw = trimmed.slice(5).trim();
    if (!raw) return null;
    const encoded = encodeURIComponent(raw);
    return {
      type: 'url_encode',
      title: 'URL 快速编码',
      subtitle: `原始字符: ${raw.slice(0, 30)}`,
      previewValue: encoded,
      actionLabel: '复制编码结果',
      copyValue: encoded,
    };
  }

  if (trimmed.includes('%') && /%[0-9a-fA-F]{2}/.test(trimmed)) {
    try {
      const decoded = decodeURIComponent(trimmed);
      if (decoded !== trimmed) {
        return {
          type: 'url_decode',
          title: 'URL 字符即刻解码',
          subtitle: '检测到 URL 百分比编码',
          previewValue: decoded,
          actionLabel: '复制解码内容',
          copyValue: decoded,
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 哈希计算意图：从输入文本计算 MD5 / SHA-1 / SHA-256 / SHA-512。
 *
 * 纯 JS 实现，与 packages/core/src/speculative-intent/hash-calc.ts 同源
 * （浏览器端不能 runtime 依赖 core，故此处为一份手工同步的副本；改动算法时
 * 请两边同步并以 Node crypto 为准回归）。
 * 四种算法均为同步纯 JS，不依赖 Web Crypto API（无异步占位符），也不依赖
 * Node.js crypto；MD5/SHA-1 与 SHA-256/512 一样即时返回真实十六进制摘要。
 * 支持显式前缀：md5: / sha1: / sha256: / sha512:；无前缀时不自动猜测
 * （避免把普通文本误判为哈希计算）。
 */
function tryCalculateHash(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let hashType = '';
  let body = trimmed;
  const prefixMatch = trimmed.match(/^(md5|sha1|sha256|sha512):\s*/i);
  if (prefixMatch) {
    hashType = prefixMatch[1]!.toLowerCase();
    body = trimmed.slice(prefixMatch[0].length);
  } else {
    return null;
  }

  if (!body) return null;

  let result: { hex: string; label: string };
  try {
    switch (hashType) {
      case 'sha256': result = { hex: sha256Hex(body), label: 'SHA-256 (256-bit)' }; break;
      case 'sha512': result = { hex: sha512Hex(body), label: 'SHA-512 (512-bit)' }; break;
      case 'md5': result = { hex: md5Hex(body), label: 'MD5 (128-bit)' }; break;
      case 'sha1': result = { hex: sha1Hex(body), label: 'SHA-1 (160-bit)' }; break;
      default: return null;
    }
  } catch {
    return null;
  }

  return {
    type: 'hash_calc',
    title: result.label + ' 哈希计算',
    subtitle: body.length > 40 ? body.slice(0, 40) + '...' : body,
    previewValue: result.hex,
    actionLabel: '复制哈希值',
    copyValue: result.hex,
    details: {
      '算法': result.label,
      '输入长度': body.length + ' 字符',
      '哈希值': result.hex,
    },
  };
}

// ---- 纯 JS 哈希实现（浏览器可用，不依赖 Node crypto）----

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function strToBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

/** MD5 纯 JS 实现（RFC 1321） */
function md5Hex(msg: string): string {
  const message = strToBytes(msg);
  const len = message.length;
  const bitLen = len * 8;

  // Padding
  const padded = new Uint8Array(Math.ceil((len + 1 + 8) / 64) * 64);
  padded.set(message);
  padded[len] = 0x80;

  // Length in bits (little-endian)
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bitLen & 0xffffffff, true);
  view.setUint32(padded.length - 4, Math.floor(bitLen / 0x100000000), true);

  // MD5 rounds
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
             5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
             4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
             6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
  ];

  function rotl(x: number, c: number): number { return (x << c) | (x >>> (32 - c)); }

  for (let i = 0; i < padded.length; i += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(i + j * 4, true);
    }

    let A = a0, B = b0, C = c0, D = d0;

    for (let round = 0; round < 64; round++) {
      let F, g;
      if (round < 16) { F = (B & C) | (~B & D); g = round; }
      else if (round < 32) { F = (D & B) | (~D & C); g = (5 * round + 1) % 16; }
      else if (round < 48) { F = B ^ C ^ D; g = (3 * round + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * round) % 16; }

      const temp = D;
      D = C;
      C = B;
      B = B + rotl(A + F + K[round]! + M[g]!, S[round]!);
      A = temp;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const result = new Uint8Array(16);
  const resultView = new DataView(result.buffer);
  resultView.setUint32(0, a0, true);
  resultView.setUint32(4, b0, true);
  resultView.setUint32(8, c0, true);
  resultView.setUint32(12, d0, true);
  return bytesToHex(result);
}

/** SHA-1 纯 JS 实现（FIPS 180-1） */
function sha1Hex(msg: string): string {
  const message = strToBytes(msg);
  const len = message.length;
  const bitLen = len * 8;

  const padded = new Uint8Array(Math.ceil((len + 1 + 8) / 64) * 64);
  padded.set(message);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  // 64 位大端长度：高 32 位在前（len-8），低 32 位在后（len-4）。
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;

  function rol(x: number, n: number): number { return (x << n) | (x >>> (32 - n)); }

  for (let i = 0; i < padded.length; i += 64) {
    const w = new Uint32Array(80);
    for (let j = 0; j < 16; j++) {
      w[j] = view.getUint32(i + j * 4, false);
    }
    for (let j = 16; j < 80; j++) {
      w[j] = rol(w[j-3]! ^ w[j-8]! ^ w[j-14]! ^ w[j-16]!, 1);
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, g;
      if (j < 20) { f = (b & c) | (~b & d); g = 0x5a827999; }
      else if (j < 40) { f = b ^ c ^ d; g = 0x6ed9eba1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); g = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; g = 0xca62c1d6; }

      const temp = (rol(a, 5) + f + e + g + w[j]!) | 0;
      e = d; d = c; c = rol(b, 30); b = a; a = temp;
    }

    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }

  const result = new Uint8Array(20);
  const resultView = new DataView(result.buffer);
  resultView.setUint32(0, h0, false);
  resultView.setUint32(4, h1, false);
  resultView.setUint32(8, h2, false);
  resultView.setUint32(12, h3, false);
  resultView.setUint32(16, h4, false);
  return bytesToHex(result);
}

/** SHA-256 纯 JS 实现（FIPS 180-4） */
function sha256Hex(msg: string): string {
  const message = strToBytes(msg);
  const len = message.length;
  const bitLen = len * 8;

  const padded = new Uint8Array(Math.ceil((len + 1 + 8) / 64) * 64);
  padded.set(message);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  // 64 位大端长度：高 32 位在前（len-8），低 32 位在后（len-4）。
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  function rotr(x: number, n: number): number { return (x >>> n) | (x << (32 - n)); }

  for (let i = 0; i < padded.length; i += 64) {
    const w = new Uint32Array(64);
    for (let j = 0; j < 16; j++) {
      w[j] = view.getUint32(i + j * 4, false);
    }
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j-15]!, 7) ^ rotr(w[j-15]!, 18) ^ (w[j-15]! >>> 3);
      const s1 = rotr(w[j-2]!, 17) ^ rotr(w[j-2]!, 19) ^ (w[j-2]! >>> 10);
      w[j] = (w[j-16]! + s0 + w[j-7]! + s1) | 0;
    }

    let a = H[0]!, b = H[1]!, c = H[2]!, d = H[3]!, e = H[4]!, f = H[5]!, g = H[6]!, h = H[7]!;

    for (let j = 0; j < 64; j++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[j]! + w[j]!) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }

    H[0] = (H[0]! + a) >>> 0; H[1] = (H[1]! + b) >>> 0; H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0; H[4] = (H[4]! + e) >>> 0; H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0; H[7] = (H[7]! + h) >>> 0;
  }

  const result = new Uint8Array(32);
  const resultView = new DataView(result.buffer);
  for (let i = 0; i < 8; i++) {
    resultView.setUint32(i * 4, H[i]!, false);
  }
  return bytesToHex(result);
}

/** SHA-512 纯 JS 实现（FIPS 180-4） */
function sha512Hex(msg: string): string {
  const message = strToBytes(msg);
  const len = message.length;
  const bitLen = len * 8;

  const padded = new Uint8Array(Math.ceil((len + 1 + 16) / 128) * 128);
  padded.set(message);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(bitLen), false);

  const K = new BigUint64Array([
    0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
    0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
    0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
    0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
    0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
    0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
    0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
    0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
    0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
    0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
    0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
    0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
    0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
    0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
    0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
    0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
    0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
    0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
    0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
    0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
  ]);

  const H = new BigUint64Array([
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
  ]);

  // BigInt 没有固定位宽：左移不会自动截断到 64 位，轮函数与消息扩展
  // 的每一步都必须显式掩码回 64 位，否则摘要与标准 SHA-512 不一致。
  const MASK64 = (1n << 64n) - 1n;

  function rotr(x: bigint, n: bigint): bigint { return ((x >> n) | (x << (64n - n))) & MASK64; }

  for (let i = 0; i < padded.length; i += 128) {
    const w = new BigUint64Array(80);
    for (let j = 0; j < 16; j++) {
      w[j] = view.getBigUint64(i + j * 8, false);
    }
    for (let j = 16; j < 80; j++) {
      const s0 = rotr(w[j-15]!, 1n) ^ rotr(w[j-15]!, 8n) ^ (w[j-15]! >> 7n);
      const s1 = rotr(w[j-2]!, 19n) ^ rotr(w[j-2]!, 61n) ^ (w[j-2]! >> 6n);
      w[j] = (w[j-16]! + s0 + w[j-7]! + s1) & MASK64;
    }

    let a = H[0]!, b = H[1]!, c = H[2]!, d = H[3]!, e = H[4]!, f = H[5]!, g = H[6]!, h = H[7]!;

    for (let j = 0; j < 80; j++) {
      const S1 = rotr(e, 14n) ^ rotr(e, 18n) ^ rotr(e, 41n);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[j]! + w[j]!) & MASK64;
      const S0 = rotr(a, 28n) ^ rotr(a, 34n) ^ rotr(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) & MASK64;
      h = g; g = f; f = e; e = (d + t1) & MASK64; d = c; c = b; b = a; a = (t1 + t2) & MASK64;
    }

    H[0] = (H[0]! + a) & MASK64; H[1] = (H[1]! + b) & MASK64; H[2] = (H[2]! + c) & MASK64; H[3] = (H[3]! + d) & MASK64;
    H[4] = (H[4]! + e) & MASK64; H[5] = (H[5]! + f) & MASK64; H[6] = (H[6]! + g) & MASK64; H[7] = (H[7]! + h) & MASK64;
  }

  const result = new Uint8Array(64);
  const resultView = new DataView(result.buffer);
  for (let i = 0; i < 8; i++) {
    resultView.setBigUint64(i * 8, H[i]!, false);
  }
  return bytesToHex(result);
}

function tryDetectHash(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (!/^[0-9a-fA-F]+$/.test(trimmed)) return null;

  let hashType = '';
  if (trimmed.length === 32) hashType = 'MD5 (128-bit)';
  else if (trimmed.length === 40) hashType = 'SHA-1 (160-bit)';
  else if (trimmed.length === 64) hashType = 'SHA-256 (256-bit)';
  else if (trimmed.length === 128) hashType = 'SHA-512 (512-bit)';
  else return null;

  return {
    type: 'hash_detect',
    title: `${hashType} 哈希指纹识别`,
    subtitle: `字符长度: ${trimmed.length} 位十六进制`,
    previewValue: trimmed.toLowerCase(),
    actionLabel: '复制标准哈希',
    copyValue: trimmed.toLowerCase(),
  };
}

function intToIpv4(num: number): string {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255,
  ].join('.');
}

/**
 * IPv4 CIDR 子网划分与地址段即时计算
 */
function tryParseCidr(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicit = trimmed.replace(/^cidr:\s*/i, '');
  const m = explicit.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/);
  if (!m) return null;

  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const prefix = Number(m[5]);
  if (octets.some((o) => o < 0 || o > 255) || prefix < 0 || prefix > 32) return null;

  const ipInt = (((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0);
  const maskInt = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
  const wildcardInt = (~maskInt) >>> 0;
  const netInt = (ipInt & maskInt) >>> 0;
  const bcastInt = (netInt | wildcardInt) >>> 0;

  const networkAddr = intToIpv4(netInt);
  const broadcastAddr = intToIpv4(bcastInt);
  const netmask = intToIpv4(maskInt);
  const wildcard = intToIpv4(wildcardInt);

  const totalAddresses = Math.pow(2, 32 - prefix);
  let usableCount = totalAddresses;
  let firstHost = networkAddr;
  let lastHost = broadcastAddr;
  if (prefix <= 30) {
    usableCount = Math.max(0, totalAddresses - 2);
    firstHost = intToIpv4((netInt + 1) >>> 0);
    lastHost = intToIpv4((bcastInt - 1) >>> 0);
  }

  const normalizedCidr = `${networkAddr}/${prefix}`;
  const preview = `网络地址: ${networkAddr}/${prefix}\n子网掩码: ${netmask} (反掩码: ${wildcard})\n广播地址: ${broadcastAddr}\n可用主机: ${firstHost} ~ ${lastHost} (${usableCount.toLocaleString()} 台)`;

  return {
    type: 'cidr',
    title: `CIDR 子网计算: ${normalizedCidr}`,
    subtitle: `掩码 ${netmask} · 可用主机 ${usableCount.toLocaleString()} 台`,
    previewValue: preview,
    actionLabel: '复制子网范围',
    copyValue: `${firstHost}-${lastHost}`,
    details: {
      '标准 CIDR': normalizedCidr,
      '子网掩码': netmask,
      '广播地址': broadcastAddr,
      '可用主机范围': `${firstHost} - ${lastHost}`,
      '可用主机数': usableCount.toLocaleString(),
    },
  };
}

/**
 * UUID (v1/v3/v4/v5/v7) 与 ULID 结构识别及内嵌时间戳提取
 */
function tryParseUuidOrUlid(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();

  const uuidMatch = trimmed.match(/^([0-9a-f]{8})-([0-9a-f]{4})-([1-8][0-9a-f]{3})-([89ab][0-9a-f]{3})-([0-9a-f]{12})$/i);
  if (uuidMatch) {
    const normalized = trimmed.toLowerCase();
    const versionHex = uuidMatch[3]![0]!;
    const version = Number.parseInt(versionHex, 16);
    const details: Record<string, string> = {
      '标准格式': normalized,
      '无连字符': normalized.replace(/-/g, ''),
      'UUID 版本': `v${version}`,
      '变体 (Variant)': 'RFC 4122 / RFC 9562 (DCE 1.1)',
    };

    let subtitle = `UUID v${version} · 标准 128-bit 唯一标识符`;
    let preview = `UUID: ${normalized}\n版本: UUID v${version}`;

    if (version === 7) {
      const hexTs = uuidMatch[1]! + uuidMatch[2]!;
      const tsMs = Number.parseInt(hexTs, 16);
      if (Number.isFinite(tsMs) && tsMs > 0) {
        const iso = new Date(tsMs).toISOString();
        details['内嵌时间戳'] = `${iso} (${tsMs} ms)`;
        subtitle = `UUID v7 (时序索引) · 签发于 ${iso}`;
        preview += `\n内嵌时间: ${iso}`;
      }
    }

    return {
      type: 'uuid',
      title: `UUID v${version} 唯一标识解析`,
      subtitle,
      previewValue: preview,
      actionLabel: '复制规范 UUID',
      copyValue: normalized,
      details,
    };
  }

  const ulidMatch = trimmed.match(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i);
  if (ulidMatch) {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const upper = trimmed.toUpperCase();
    let timeMs = 0;
    for (let i = 0; i < 10; i++) {
      const idx = alphabet.indexOf(upper[i]!);
      if (idx < 0) return null;
      timeMs = timeMs * 32 + idx;
    }
    const date = new Date(timeMs);
    if (date.getFullYear() < 1990 || date.getFullYear() > 2100) return null;
    const iso = date.toISOString();
    return {
      type: 'uuid',
      title: 'ULID 字典序唯一标识解析',
      subtitle: `128-bit ULID · 签发时间 ${iso}`,
      previewValue: `ULID: ${upper}\n签发时间 (UTC): ${iso}\nUnix 毫秒: ${timeMs}`,
      actionLabel: '复制标准 ULID',
      copyValue: upper,
      details: {
        ULID: upper,
        '内嵌时间 (UTC)': iso,
        'Unix 毫秒': String(timeMs),
      },
    };
  }

  return null;
}

/**
 * 存储容量 / 字节单位即时换算
 */
function tryParseByteSize(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const m = trimmed.match(/^(\d+(?:\.\d+)?)\s*(b|byte|bytes|kb|kib|mb|mib|gb|gib|tb|tib)$/i);
  if (!m) return null;

  const val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = m[2]!.toLowerCase();

  const unitMultipliers: Record<string, number> = {
    b: 1,
    byte: 1,
    bytes: 1,
    kb: 1000,
    kib: 1024,
    mb: 1000 ** 2,
    mib: 1024 ** 2,
    gb: 1000 ** 3,
    gib: 1024 ** 3,
    tb: 1000 ** 4,
    tib: 1024 ** 4,
  };

  const bytes = val * (unitMultipliers[unit] ?? 1);
  const kib = bytes / 1024;
  const mib = bytes / (1024 ** 2);
  const gib = bytes / (1024 ** 3);
  const tib = bytes / (1024 ** 4);

  const fmt = (n: number) => (n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4).replace(/\.?0+$/, '') : n.toPrecision(3));
  const preview = `${Math.round(bytes).toLocaleString()} Bytes\n= ${fmt(kib)} KiB | ${fmt(mib)} MiB | ${fmt(gib)} GiB`;

  return {
    type: 'byte_size',
    title: '存储容量与字节单位换算',
    subtitle: `${trimmed} = ${Math.round(bytes).toLocaleString()} Bytes`,
    previewValue: preview,
    actionLabel: '复制字节数 (Bytes)',
    copyValue: String(Math.round(bytes)),
    details: {
      Bytes: `${Math.round(bytes).toLocaleString()} B`,
      'KiB (1024)': `${fmt(kib)} KiB`,
      'MiB (1024²)': `${fmt(mib)} MiB`,
      'GiB (1024³)': `${fmt(gib)} GiB`,
      'TiB (1024⁴)': `${fmt(tib)} TiB`,
    },
  };
}

/**
 * IP 地址识别
 */
function tryDetectIp(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const match = trimmed.match(ipv4);
  if (match && match[1] && match[2] && match[3] && match[4]) {
    const p0 = Number(match[1]);
    const p1 = Number(match[2]);
    const p2 = Number(match[3]);
    const p3 = Number(match[4]);
    const parts = [p0, p1, p2, p3];
    if (parts.every((p) => p >= 0 && p <= 255)) {
      const isPrivate =
        p0 === 10 ||
        (p0 === 172 && p1 >= 16 && p1 <= 31) ||
        (p0 === 192 && p1 === 168) ||
        p0 === 127 ||
        (p0 === 100 && p1 >= 64 && p1 <= 127) ||
        (p0 === 169 && p1 === 254) ||
        (p0 === 192 && p1 === 0 && (p2 === 0 || p2 === 2)) ||
        p0 === 0;
      return {
        type: 'ip_detect',
        title: 'IPv4 地址识别',
        subtitle: isPrivate ? '私有网络 / 本地保留地址 (LAN/Loopback)' : '公网 IP 目标地址',
        previewValue: trimmed,
        actionLabel: '复制 IP 地址',
        copyValue: trimmed,
      };
    }
  }
  return null;
}

/**
 * Cron 表达式解析与自然语言解释
 */
function tryParseCron(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5 && parts.length !== 6) return null;

  // 基础 Cron 字符集校验
  const validChars = /^[0-9\*\/\,\-]+$/;
  if (!parts.every(p => validChars.test(p))) return null;

  const [min, hour, dom, mon, dow] = parts;
  let explanation = '定时执行任务: ';
  if (min === '*' && hour === '*') {
    explanation = '每分钟执行一次';
  } else if (min?.startsWith('*/')) {
    const step = min.slice(2);
    explanation = `每隔 ${step} 分钟执行一次`;
  } else if (hour?.startsWith('*/')) {
    const step = hour.slice(2);
    explanation = min === '0' ? `每隔 ${step} 小时执行一次` : `每隔 ${step} 小时的第 ${min} 分执行一次`;
  } else if (/^\d+$/.test(min ?? '') && /^\d+$/.test(hour ?? '') && dom === '*' && mon === '*' && dow === '*') {
    const h = String(Number(hour)).padStart(2, '0');
    const m = String(Number(min)).padStart(2, '0');
    explanation = h === '00' && m === '00' ? '每天午夜 00:00 执行一次' : `每天 ${h}:${m} 执行一次`;
  } else if (dow !== '*' && dom === '*') {
    explanation = `每周特定工作日/周末执行 (星期: ${dow})`;
  } else {
    explanation = `计划表达式: [分:${min} 时:${hour} 日:${dom} 月:${mon} 周:${dow}]`;
  }

  return {
    type: 'cron',
    title: 'Cron 定时任务表达式',
    subtitle: explanation,
    previewValue: trimmed,
    actionLabel: '复制 Cron 语法',
    copyValue: trimmed,
    details: {
      '标准格式': trimmed,
      '语义释义': explanation,
      '分/时/日/月/周': parts.slice(0, 5).join(' | '),
    },
  };
}

/**
 * JWT 离线解码与过期时间分析
 */
function tryParseJwt(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('eyJ') || !trimmed.includes('.')) return null;

  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;

  try {
    const decodeB64Url = (str: string) => {
      let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4 !== 0) b64 += '=';
      if (typeof Buffer !== 'undefined') {
        return Buffer.from(b64, 'base64').toString('utf-8');
      }
      return decodeURIComponent(escape(atob(b64)));
    };

    const header = JSON.parse(decodeB64Url(parts[0] || ''));
    const payload = JSON.parse(decodeB64Url(parts[1] || ''));

    let status = '有效';
    let expireInfo = '未设置过期时间';
    if (payload.exp && typeof payload.exp === 'number') {
      const expDate = new Date(payload.exp * 1000);
      const now = Date.now();
      if (expDate.getTime() < now) {
        status = '⚠️ 已过期';
        expireInfo = `于 ${expDate.toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })} 过期`;
      } else {
        const diffMins = Math.round((expDate.getTime() - now) / 60000);
        status = '✅ 有效期内';
        expireInfo = `将于 ${expDate.toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })} 过期 (约 ${diffMins} 分钟后)`;
      }
    }

    return {
      type: 'jwt',
      title: `JWT 结构反序列化 (${status})`,
      subtitle: `算法: ${header.alg || '未知'} | 签发者/主题: ${payload.iss || payload.sub || '缺省'}`,
      previewValue: JSON.stringify(payload, null, 2),
      actionLabel: '复制 Payload 详情',
      copyValue: JSON.stringify(payload, null, 2),
      details: {
        '算法': String(header.alg || 'none'),
        '状态': status,
        '到期时间': expireInfo,
      },
    };
  } catch {
    return null;
  }
}

/**
 * Curl 语句转 Fetch 脚本生成器
 */
function tryParseCurl(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('curl ') && !trimmed.startsWith('curl.exe ')) return null;

  const urlMatch = trimmed.match(/https?:\/\/[^\s"']+/);
  if (!urlMatch) return null;
  const targetUrl = urlMatch[0];

  const methodMatch = trimmed.match(/-X\s+([A-Z]+)/i);
  const method = methodMatch ? (methodMatch[1] || 'GET').toUpperCase() : (trimmed.includes('-d ') || trimmed.includes('--data') ? 'POST' : 'GET');
  const headerMatches = [...trimmed.matchAll(/(?:-H|--header)\s+["']([^"']+)["']/g)].map((m) => m[1]);
  const dataMatch = trimmed.match(/(?:-d|--data(?:-raw)?)\s+["']([^"']*)["']/);
  const headerLines = headerMatches.length
    ? "\n  headers: { " + headerMatches.map((h) => `"${(h ?? "").split(":")[0]?.trim()}": "${(h ?? "").split(":").slice(1).join(":").trim()}"`).join(", ") + " }"
    : '\n  headers: { "Content-Type": "application/json" }';
  const bodyLine = dataMatch?.[1] ? `,\n  body: ${JSON.stringify(dataMatch[1])}` : "";

  const generatedFetch = `fetch("${targetUrl}", {\n  method: "${method}",${headerLines}${bodyLine}\n})`;

  return {
    type: 'curl_to_fetch',
    title: 'Curl 转 Fetch 代码生成',
    subtitle: `目标: ${method} ${targetUrl}`,
    previewValue: generatedFetch,
    actionLabel: '复制代码',
    copyValue: generatedFetch,
    details: {
      '请求方法': method,
      '目标地址': targetUrl,
    },
  };
}

/** 检测是否存在易引发灾难性回溯（ReDoS）的嵌套量词模式，如 (a+)+ 或 ([a-z]*)* */
function hasNestedQuantifierRisk(pattern: string): boolean {
  return regexHasReDoSRisk(parseRegexPattern(pattern));
}

/**
 * R90：正则 AST 结构解析守卫（2026-12-05，取代旧的启发式正则）。
 *
 * 旧守卫 `/\([^()]*[+*\}][^()]*\)\s*(?:[+*?]|\{\d+)/` 只认单层无嵌套括号，
 * `((a+)+)`、`((a|b)+)+`（嵌套分组）、`(a|a?)+`、`(a|aa)+`（交替 + 可选量词）
 * 全部漏检，且只在测试文本 > 24 字符时生效。
 *
 * 本守卫改为手写迷你正则解析器（无新依赖——树内无 regexp-tree /
 * safe-regex 可用），产出 seq/alt/group/look/quant/atom 五类节点后做结构判定：
 * - 重复量词（max > 1 或无界）的子节点可空 → 危险，如 (a?)+、(a*)*；
 * - 子节点内含任何量词（嵌套量词）→ 危险，如 (a+)+、((a|b)+)+；
 * - 子节点内含交替，且分支首字符集重叠或任一分支可空（歧义交替）→ 危险，
 *   如 (a|aa)+、(a|a?)+；(a|b)+ 分支不交叠、均不可空，判定安全；
 * - 风险判定递归进所有子节点（含零宽断言内部），fail-closed。
 *
 * 字符类 / `.` / `\d` 等首字符集记为通配（wild），与任何分支重叠——宁可
 * 误拦，不可漏放。解析器对非法结构保持宽容（落到字面量节点），永不抛错；
 * 调用点已先经 `new RegExp` 校验，非法模式到不了这里。
 */
type RegexFirstSet = { lits: Set<string>; wild: boolean };

type RegexNode =
  | { kind: "seq"; children: RegexNode[] }
  | { kind: "alt"; branches: RegexNode[] }
  | { kind: "group"; child: RegexNode }
  | { kind: "look"; child: RegexNode }
  | { kind: "quant"; child: RegexNode; min: number; max: number }
  | { kind: "atom"; first: RegexFirstSet; nullable: boolean };

function parseRegexPattern(pattern: string): RegexNode {
  let i = 0;
  const n = pattern.length;
  const literal = (ch: string): RegexNode => ({ kind: "atom", first: { lits: new Set([ch]), wild: false }, nullable: false });
  const zeroWidth = (): RegexNode => ({ kind: "atom", first: { lits: new Set(), wild: false }, nullable: true });
  const wild = (): RegexNode => ({ kind: "atom", first: { lits: new Set(), wild: true }, nullable: false });

  function parseAlt(): RegexNode {
    const branches: RegexNode[] = [parseSeq()];
    while (i < n && pattern[i] === "|") {
      i++;
      branches.push(parseSeq());
    }
    return branches.length === 1 ? branches[0]! : { kind: "alt", branches };
  }

  function parseSeq(): RegexNode {
    const children: RegexNode[] = [];
    while (i < n && pattern[i] !== "|" && pattern[i] !== ")") {
      const atom = parseAtomWithQuantifier();
      if (atom) children.push(atom);
    }
    return { kind: "seq", children };
  }

  function parseAtomWithQuantifier(): RegexNode | null {
    let atom = parseAtom();
    if (!atom) return null;
    // 量词：* + ? {n} {n,} {n,m}，后跟 ?（懒惰）或 +（占有）修饰
    while (i < n) {
      const ch = pattern[i]!;
      let min = -1;
      let max = -1;
      if (ch === "*") { min = 0; max = Infinity; i++; }
      else if (ch === "+") { min = 1; max = Infinity; i++; }
      else if (ch === "?") { min = 0; max = 1; i++; }
      else if (ch === "{") {
        const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(i));
        if (!m) break;
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[2] === "" ? Infinity : Number(m[2]);
        i += m[0].length;
      } else break;
      // 懒惰 ? / 占有 + 修饰不改变回溯风险判定，直接跳过
      if (i < n && (pattern[i] === "?" || pattern[i] === "+")) i++;
      atom = { kind: "quant", child: atom, min, max };
    }
    return atom;
  }

  function parseAtom(): RegexNode | null {
    if (i >= n) return null;
    const ch = pattern[i]!;
    if (ch === "(") {
      i++;
      let look = false;
      if (pattern[i] === "?") {
        const next = pattern[i + 1];
        if (next === ":") { i += 2; }
        else if (next === "=" || next === "!") { look = true; i += 2; }
        else if (next === "<") {
          const nn = pattern[i + 2];
          if (nn === "=" || nn === "!") { look = true; i += 3; }
          else {
            // (?<name>...)：跳过名字直至 '>'
            i += 2;
            while (i < n && pattern[i] !== ">") i++;
            if (i < n) i++;
          }
        }
        else if (next === ">") { i += 2; } // (?>...) 原子组，按普通分组处理
        else {
          // (?flags:...) 或 (?flags)：跳过标志段
          i += 1;
          while (i < n && pattern[i] !== ":" && pattern[i] !== ")") i++;
          if (i < n && pattern[i] === ":") { i++; }
          else if (i < n && pattern[i] === ")") { i++; return zeroWidth(); }
        }
      }
      const inner = parseAlt();
      if (i < n && pattern[i] === ")") i++;
      return look ? { kind: "look", child: inner } : { kind: "group", child: inner };
    }
    if (ch === "[") {
      i++;
      if (i < n && pattern[i] === "^") i++;
      if (i < n && pattern[i] === "]") i++; // 首字符 ] 按字面量
      while (i < n) {
        if (pattern[i] === "\\") i += 2;
        else if (pattern[i] === "]") { i++; break; }
        else i++;
      }
      return wild();
    }
    if (ch === "\\") {
      i++;
      if (i >= n) return literal("\\");
      const e = pattern[i]!;
      i++;
      if (e === "b" || e === "B") return zeroWidth(); // 词边界（类外）
      if (e === "d" || e === "D" || e === "w" || e === "W" || e === "s" || e === "S") return wild();
      if (e === "p" || e === "P" || e === "x" || e === "u") {
        // \p{...} / \x41 / \u{...}：匹配字符未知，按通配处理
        if (i < n && pattern[i] === "{") { while (i < n && pattern[i] !== "}") i++; if (i < n) i++; }
        else { while (i < n && /[0-9a-fA-F]/.test(pattern[i]!)) i++; }
        return wild();
      }
      if (e >= "1" && e <= "9") return wild(); // 反向引用：匹配内容未知，按通配处理
      if (e === "k") {
        while (i < n && pattern[i] !== ">") i++;
        if (i < n) i++;
        return wild();
      }
      if (e === "0" || e === "c") {
        if (i < n) i++;
        return wild();
      }
      return literal(e); // \n \t \. \\ \/ 等：按单字符字面量
    }
    if (ch === ".") { i++; return wild(); }
    if (ch === "^" || ch === "$") { i++; return zeroWidth(); }
    i++;
    return literal(ch);
  }

  return parseAlt();
}

function regexFirstSet(node: RegexNode): RegexFirstSet {
  switch (node.kind) {
    case "atom": return node.first;
    case "seq": {
      const out: RegexFirstSet = { lits: new Set(), wild: false };
      for (const c of node.children) {
        const f = regexFirstSet(c);
        for (const l of f.lits) out.lits.add(l);
        if (f.wild) out.wild = true;
        if (!regexNullable(c)) break;
      }
      return out;
    }
    case "alt": {
      const out: RegexFirstSet = { lits: new Set(), wild: false };
      for (const b of node.branches) {
        const f = regexFirstSet(b);
        for (const l of f.lits) out.lits.add(l);
        if (f.wild) out.wild = true;
      }
      return out;
    }
    case "group": return regexFirstSet(node.child);
    case "look": return { lits: new Set(), wild: false };
    case "quant": return regexFirstSet(node.child);
  }
}

function regexNullable(node: RegexNode): boolean {
  switch (node.kind) {
    case "atom": return node.nullable;
    case "seq": return node.children.every(regexNullable);
    case "alt": return node.branches.some(regexNullable);
    case "group": return regexNullable(node.child);
    case "look": return true;
    case "quant": return node.min === 0 || regexNullable(node.child);
  }
}

function regexContainsQuantifier(node: RegexNode): boolean {
  switch (node.kind) {
    case "atom": return false;
    case "seq": return node.children.some(regexContainsQuantifier);
    case "alt": return node.branches.some(regexContainsQuantifier);
    case "group": case "look": return regexContainsQuantifier(node.child);
    case "quant": return true;
  }
}

function regexFirstSetsOverlap(a: RegexFirstSet, b: RegexFirstSet): boolean {
  if (a.wild || b.wild) return true;
  for (const l of a.lits) if (b.lits.has(l)) return true;
  return false;
}

function regexHasAmbiguousAlternation(node: RegexNode): boolean {
  switch (node.kind) {
    case "alt": {
      const branches = node.branches;
      for (let x = 0; x < branches.length; x++) {
        for (let y = x + 1; y < branches.length; y++) {
          if (regexFirstSetsOverlap(regexFirstSet(branches[x]!), regexFirstSet(branches[y]!))) return true;
          if (regexNullable(branches[x]!) && regexNullable(branches[y]!)) return true;
        }
        if (regexHasAmbiguousAlternation(branches[x]!)) return true;
      }
      return false;
    }
    case "seq": return node.children.some(regexHasAmbiguousAlternation);
    case "group": case "look": return regexHasAmbiguousAlternation(node.child);
    case "quant": return regexHasAmbiguousAlternation(node.child);
    case "atom": return false;
  }
}

function regexIsRiskyQuantifier(node: Extract<RegexNode, { kind: "quant" }>): boolean {
  // 只重复 ≥2 次才有回溯放大：? / {0,1} / {1} 不重复，无灾难性回溯
  if (node.max <= 1) return false;
  const child = node.child;
  if (regexNullable(child)) return true;
  if (regexContainsQuantifier(child)) return true;
  if (regexHasAmbiguousAlternation(child)) return true;
  return false;
}

function regexHasReDoSRisk(node: RegexNode): boolean {
  switch (node.kind) {
    case "quant": return regexIsRiskyQuantifier(node) || regexHasReDoSRisk(node.child);
    case "seq": return node.children.some(regexHasReDoSRisk);
    case "alt": return node.branches.some(regexHasReDoSRisk);
    case "group": case "look": return regexHasReDoSRisk(node.child);
    case "atom": return false;
  }
}

/** 模式是否含量词（长文本同步求值门限用）。 */
function hasAnyQuantifier(pattern: string): boolean {
  return regexContainsQuantifier(parseRegexPattern(pattern));
}

/**
 * 1. 正则表达式即时匹配与捕获组速览 (Regex Sandbox)
 */
function tryParseRegex(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  if (trimmed.length > 512) return null;
  let pattern = '';
  let flags = '';
  let testText = '';

  const explicit = trimmed.match(/^(?:regex|regexp):\s*(.+)$/i);
  if (explicit) {
    const rest = explicit[1]!.trim();
    const slashMatch = rest.match(/^\/((?:\\\/|[^\/])+)\/([gimsuy]*)(?:\s+(.*))?$/);
    if (slashMatch) {
      pattern = slashMatch[1]!;
      flags = slashMatch[2] || '';
      testText = slashMatch[3] || '';
    } else {
      const quoteMatch = rest.match(/^"([^"]+)"(?:\s+(.*))?$/) || rest.match(/^'([^']+)'(?:\s+(.*))?$/);
      if (quoteMatch) {
        pattern = quoteMatch[1]!;
        testText = quoteMatch[2] || '';
      } else {
        const spaceIdx = rest.indexOf(' ');
        if (spaceIdx > 0) {
          pattern = rest.slice(0, spaceIdx);
          testText = rest.slice(spaceIdx + 1).trim();
        } else {
          pattern = rest;
        }
      }
    }
  } else {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('//')) {
      return null;
    }
    const slashMatch = trimmed.match(/^\/((?:\\\/|[^\/])+)\/([gimsuy]*)(?:\s+(.*))?$/);
    if (!slashMatch) return null;
    pattern = slashMatch[1]!;
    flags = slashMatch[2] || '';
    testText = slashMatch[3] || '';
  }

  if (!pattern || pattern.length > 256) return null;

  try {
    const rx = new RegExp(pattern, flags);
    let captureCount = 0;
    try {
      const emptyExec = new RegExp(pattern + '|', flags).exec('');
      captureCount = emptyExec ? emptyExec.length - 1 : 0;
    } catch {
      // 容错降级
    }

    if (testText) {
      // R90：守卫对所有长度生效（旧 `testText.length > 24` 门槛已去掉，短文本
      // 同样拦截）；测试文本 > 64 字符且模式含量词时一律拒绝同步求值。
      const risky = hasNestedQuantifierRisk(pattern);
      const longTextWithQuantifier = testText.length > 64 && hasAnyQuantifier(pattern);
      if (risky || longTextWithQuantifier) {
        return {
          type: 'regex',
          title: 'RegExp 回溯风险保护已触发',
          subtitle: `模式: /${pattern}/${flags}`,
          previewValue: risky
            ? '⚠️ 检测到可能引发灾难性回溯的正则结构（嵌套量词/歧义交替），已阻断同步求值以防止主线程卡死 (ReDoS)。'
            : '⚠️ 测试文本较长且模式含量词，已阻断同步求值以防止主线程卡死 (ReDoS)；请缩短测试文本后重试。',
          actionLabel: '复制正则模式',
          copyValue: `/${pattern}/${flags}`,
        };
      }
      const match = rx.exec(testText);
      const isMatch = match !== null;
      const matchedStr = isMatch ? match[0] : '';
      const groups = isMatch ? match.slice(1) : [];
      const namedGroups = (isMatch && match.groups) ? match.groups : null;

      let preview = '';
      if (isMatch) {
        preview = `✅ 匹配成功: "${matchedStr}"`;
        if (groups.length > 0) {
          preview += '\n捕获组:\n' + groups.map((g, i) => `  Group ${i + 1}: "${g ?? ''}"`).join('\n');
        }
        if (namedGroups && Object.keys(namedGroups).length > 0) {
          preview += '\n命名组:\n' + Object.entries(namedGroups).map(([k, v]) => `  ${k}: "${v ?? ''}"`).join('\n');
        }
      } else {
        preview = `❌ 未匹配到任何内容\n模式: /${pattern}/${flags}\n目标文本: "${testText}"`;
      }

      return {
        type: 'regex',
        title: isMatch ? `RegExp 匹配成功 (${groups.length} 捕获组)` : 'RegExp 未命中目标文本',
        subtitle: `模式: /${pattern}/${flags} | 目标: "${testText.slice(0, 30)}${testText.length > 30 ? '...' : ''}"`,
        previewValue: preview,
        actionLabel: '复制匹配结果',
        copyValue: isMatch ? matchedStr : preview,
        details: {
          '模式': `/${pattern}/${flags}`,
          '测试文本': testText,
          '判定': isMatch ? '✅ 匹配成功' : '❌ 未命中',
          '捕获组数': String(captureCount),
        },
      };
    } else {
      const preview = `模式: /${pattern}/${flags}\n语法检查: 合法\n捕获组数量: ${captureCount}\n提示: 在正则后输入空格和测试字符串即可原地测试匹配`;
      return {
        type: 'regex',
        title: 'RegExp 正则表达式语法有效',
        subtitle: `模式: /${pattern}/${flags} (${captureCount} 捕获组)`,
        previewValue: preview,
        actionLabel: '复制正则模式',
        copyValue: `/${pattern}/${flags}`,
        details: {
          '模式': `/${pattern}/${flags}`,
          '修饰符': flags || '(无)',
          '语法状态': '合法',
          '捕获组数': String(captureCount),
        },
      };
    }
  } catch (err) {
    if (explicit) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        type: 'regex',
        title: 'RegExp 正则表达式语法错误',
        subtitle: `模式: ${pattern}`,
        previewValue: `语法错误: ${msg}`,
        actionLabel: '复制错误详情',
        copyValue: msg,
        details: {
          '模式': pattern,
          '语法状态': '❌ 语法错误',
        },
      };
    }
    return null;
  }
}

/**
 * 2. 语义化版本解析与兼容性对比 (Semver Comparator)
 */
interface SemverParsed {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
  build?: string;
}

function parseSemver(v: string): SemverParsed | null {
  const m = v.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    raw: v.trim(),
    major: parseInt(m[1]!, 10),
    minor: parseInt(m[2]!, 10),
    patch: parseInt(m[3]!, 10),
    prerelease: m[4],
    build: m[5],
  };
}

function compareSemver(a: SemverParsed, b: SemverParsed): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  if (a.prerelease && b.prerelease) {
    return a.prerelease.localeCompare(b.prerelease);
  }
  return 0;
}

function satisfiesCaret(range: SemverParsed, target: SemverParsed): boolean {
  if (range.major === 0) {
    if (range.minor === 0) {
      return target.major === 0 && target.minor === 0 && target.patch === range.patch;
    }
    return target.major === 0 && target.minor === range.minor && target.patch >= range.patch;
  }
  return target.major === range.major && (target.minor > range.minor || (target.minor === range.minor && target.patch >= range.patch));
}

function satisfiesTilde(range: SemverParsed, target: SemverParsed): boolean {
  return target.major === range.major && target.minor === range.minor && target.patch >= range.patch;
}

function tryParseSemver(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  const explicit = trimmed.match(/^(?:semver|version|ver):\s*(.+)$/i);
  const content = explicit ? explicit[1]!.trim() : trimmed;

  const vsMatch = content.match(/^([\^~>=<]*\s*v?\d+\.\d+\.\d+(?:-[^\s]+)?)\s+(?:vs|与|对比|to)\s+(v?\d+\.\d+\.\d+(?:-[^\s]+)?)$/i);
  if (vsMatch) {
    const leftRaw = vsMatch[1]!.trim();
    const rightRaw = vsMatch[2]!.trim();
    const targetParsed = parseSemver(rightRaw);
    if (!targetParsed) return null;

    if (leftRaw.startsWith('^')) {
      const baseParsed = parseSemver(leftRaw.slice(1));
      if (!baseParsed) return null;
      const satisfies = satisfiesCaret(baseParsed, targetParsed);
      const preview = `范围: ${leftRaw} (兼容 ${baseParsed.major}.x)\n目标版本: ${rightRaw}\n判定: ${satisfies ? '✅ 满足兼容范围 (Satisfies)' : '❌ 不兼容 (Out of Range)'}`;
      return {
        type: 'semver',
        title: `Semver 范围兼容判定: ${satisfies ? '✅ 满足' : '❌ 不兼容'}`,
        subtitle: `${leftRaw} vs ${rightRaw}`,
        previewValue: preview,
        actionLabel: '复制兼容结果',
        copyValue: satisfies ? 'true' : 'false',
        details: {
          '范围': leftRaw,
          '目标版本': rightRaw,
          '兼容结论': satisfies ? '兼容 (Satisfies)' : '超出范围',
        },
      };
    }

    if (leftRaw.startsWith('~')) {
      const baseParsed = parseSemver(leftRaw.slice(1));
      if (!baseParsed) return null;
      const satisfies = satisfiesTilde(baseParsed, targetParsed);
      const preview = `范围: ${leftRaw} (补丁兼容 ${baseParsed.major}.${baseParsed.minor}.x)\n目标版本: ${rightRaw}\n判定: ${satisfies ? '✅ 满足兼容范围' : '❌ 不兼容'}`;
      return {
        type: 'semver',
        title: `Semver 范围兼容判定: ${satisfies ? '✅ 满足' : '❌ 不兼容'}`,
        subtitle: `${leftRaw} vs ${rightRaw}`,
        previewValue: preview,
        actionLabel: '复制兼容结果',
        copyValue: satisfies ? 'true' : 'false',
        details: {
          '范围': leftRaw,
          '目标版本': rightRaw,
          '兼容结论': satisfies ? '兼容' : '超出范围',
        },
      };
    }

    const baseParsed = parseSemver(leftRaw);
    if (!baseParsed) return null;
    const cmp = compareSemver(baseParsed, targetParsed);
    let bumpKind = '相同版本 (Identical)';
    if (baseParsed.major !== targetParsed.major) bumpKind = '破坏性大版本变更 (Major)';
    else if (baseParsed.minor !== targetParsed.minor) bumpKind = '向后兼容功能增强 (Minor)';
    else if (baseParsed.patch !== targetParsed.patch) bumpKind = '向后兼容缺陷修复 (Patch)';
    else if (baseParsed.prerelease !== targetParsed.prerelease) bumpKind = '预发布标识变更 (Prerelease)';

    const relation = cmp < 0 ? '< (低到高升级)' : cmp > 0 ? '> (版本回退降级)' : '= (完全一致)';
    const preview = `${baseParsed.raw} ${relation} ${targetParsed.raw}\n差异级别: ${bumpKind}`;

    return {
      type: 'semver',
      title: `Semver 版本对比: ${bumpKind}`,
      subtitle: `${baseParsed.raw} 对比 ${targetParsed.raw}`,
      previewValue: preview,
      actionLabel: '复制对比摘要',
      copyValue: `${baseParsed.raw} ${cmp < 0 ? '<' : cmp > 0 ? '>' : '='} ${targetParsed.raw} (${bumpKind})`,
      details: {
        '基准版本': baseParsed.raw,
        '对比版本': targetParsed.raw,
        '对比关系': relation,
        '变更级别': bumpKind,
      },
    };
  }

  const single = parseSemver(content);
  if (!single && !explicit) return null;
  if (!single) return null;

  const preview = `主版本 (Major): ${single.major}\n次版本 (Minor): ${single.minor}\n补丁版本 (Patch): ${single.patch}${single.prerelease ? `\n预发布 (Prerelease): ${single.prerelease}` : ''}${single.build ? `\n构建元数据 (Build): ${single.build}` : ''}`;

  return {
    type: 'semver',
    title: `Semver 语义化版本: v${single.major}.${single.minor}.${single.patch}`,
    subtitle: `版本结构规范: Major=${single.major}, Minor=${single.minor}, Patch=${single.patch}`,
    previewValue: preview,
    actionLabel: '复制标准化版本',
    copyValue: `v${single.major}.${single.minor}.${single.patch}${single.prerelease ? `-${single.prerelease}` : ''}`,
    details: {
      'Major (重大破坏)': String(single.major),
      'Minor (特性增强)': String(single.minor),
      'Patch (补丁修复)': String(single.patch),
      'Prerelease': single.prerelease || '无 (正式发布版)',
    },
  };
}

/**
 * 3. HTTP 状态码标准字典与故障排查速查 (HTTP Status Encyclopedia)
 */
interface HttpStatusDef {
  code: number;
  phrase: string;
  nameCn: string;
  meaning: string;
  resolution: string;
}

const HTTP_STATUS_DICT: Record<number, HttpStatusDef> = {
  100: { code: 100, phrase: "Continue", nameCn: "继续", meaning: "客户端应继续其请求，服务器已收到第一部分", resolution: "通常在 Expect: 100-continue 握手由 HTTP 客户端自动处理" },
  101: { code: 101, phrase: "Switching Protocols", nameCn: "协议切换", meaning: "服务器同意按照 Upgrade 请求头切换协议（如 WebSocket）", resolution: "检查 WebSocket 握手或 HTTP/2 升级配置" },
  200: { code: 200, phrase: "OK", nameCn: "成功", meaning: "请求已成功处理，通常返回所请求的资源", resolution: "正常响应，无需干预" },
  201: { code: 201, phrase: "Created", nameCn: "已创建", meaning: "请求成功且服务器已创建了新资源（常见于 POST）", resolution: "通过 Location 头或响应体验证新资源 ID" },
  202: { code: 202, phrase: "Accepted", nameCn: "已接受", meaning: "服务器已接受请求但尚未处理完毕（异步任务）", resolution: "轮询任务 ID 或监听 webhook 异步通知" },
  204: { code: 204, phrase: "No Content", nameCn: "无内容", meaning: "请求成功，但响应报文不包含实体主体（常见于 DELETE/PUT）", resolution: "客户端不应尝试解析 JSON 响应体" },
  301: { code: 301, phrase: "Moved Permanently", nameCn: "永久重定向", meaning: "目标资源已被永久分配了新的 URI", resolution: "更新客户端/书签指向新地址；SEO 权重会传递至新地址" },
  302: { code: 302, phrase: "Found", nameCn: "临时重定向", meaning: "目标资源临时位于不同的 URI", resolution: "客户端应继续使用原有 URI 发起未来请求" },
  304: { code: 304, phrase: "Not Modified", nameCn: "未修改", meaning: "资源未改变，可直接使用客户端本地缓存（协商缓存）", resolution: "结合 If-None-Match (ETag) / If-Modified-Since 使用" },
  307: { code: 307, phrase: "Temporary Redirect", nameCn: "临时重定向（严格）", meaning: "临时重定向，且不允许客户端改变 HTTP 请求方法", resolution: "POST 请求重定向后必须继续保持 POST 方法" },
  308: { code: 308, phrase: "Permanent Redirect", nameCn: "永久重定向（严格）", meaning: "永久重定向，且不允许改变请求方法", resolution: "更新原地址；客户端需保持原始 HTTP 方法" },
  400: { code: 400, phrase: "Bad Request", nameCn: "错误请求", meaning: "服务器无法理解请求（语法无效、参数校验失败、请求体畸形）", resolution: "检查请求 JSON 格式、必填字段与类型校验错误详情" },
  401: { code: 401, phrase: "Unauthorized", nameCn: "未授权", meaning: "请求需要身份验证（缺 Token、Token 过期或格式无效）", resolution: "提供有效的 Authorization: Bearer <token> 或重新登录" },
  403: { code: 403, phrase: "Forbidden", nameCn: "拒绝访问", meaning: "服务器理解请求但拒绝执行（无对应 scope/角色/权限）", resolution: "检查凭据的 scopes 权限范围（read/write/admin）或 IP 白名单" },
  404: { code: 404, phrase: "Not Found", nameCn: "未找到", meaning: "服务器找不到请求的资源或对应路由端点不存在", resolution: "核对请求 URL 拼写、路由前缀；必要时尝试 Wayback 时间机器快照" },
  405: { code: 405, phrase: "Method Not Allowed", nameCn: "方法不被允许", meaning: "该资源不支持当前 HTTP 请求动词（如 GET 访问了 POST 端点）", resolution: "查看响应头 Allow，核对 API 文档规定的请求方法" },
  408: { code: 408, phrase: "Request Timeout", nameCn: "请求超时", meaning: "服务器在等待客户端发送完整请求时发生超时", resolution: "排查客户端网络链路延迟或上传大文件体连接过慢问题" },
  409: { code: 409, phrase: "Conflict", nameCn: "冲突", meaning: "请求与服务器当前状态冲突（如主键唯一约束冲突、状态并发冲突）", resolution: "检查是否重复提交已有唯一键（如同一 URL 或重名项）" },
  410: { code: 410, phrase: "Gone", nameCn: "资源已永久删除", meaning: "资源已被永久移除且不再有重定向地址", resolution: "从客户端移除该链接；搜索引擎会立即移除收录" },
  413: { code: 413, phrase: "Payload Too Large", nameCn: "请求体过大", meaning: "请求体体积超出服务器配置的处理上限", resolution: "调大反向代理 client_max_body_size 或分片分批上传" },
  415: { code: 415, phrase: "Unsupported Media Type", nameCn: "不支持的媒体类型", meaning: "服务器不支持请求实体的内容编码或 Content-Type", resolution: "设置规范的 Content-Type: application/json 或对应 MIME" },
  418: { code: 418, phrase: "I'm a teapot", nameCn: "我是一个茶壶", meaning: "RFC 2324 愚人节彩蛋：任何尝试用茶壶冲泡咖啡的请求都会被拒绝", resolution: "极客经典彩蛋；不可用于实际生产错误处理" },
  422: { code: 422, phrase: "Unprocessable Entity", nameCn: "无法处理的实体", meaning: "请求语法正确但语义有误（如字段类型或业务规则校验未通过）", resolution: "根据响应体的 detail.issues 逐项修正业务参数约束" },
  429: { code: 429, phrase: "Too Many Requests", nameCn: "请求过多 (限流)", meaning: "客户端在短时间内发送了过多请求，已触发限流策略", resolution: "读取 Retry-After 头延时重试；降低调用频率或申请提升配额" },
  451: { code: 451, phrase: "Unavailable For Legal Reasons", nameCn: "因法律原因不可用", meaning: "由于政府法令或版权审查要求导致资源无法访问", resolution: "致敬科幻小说《华氏451度》；涉及合规阻断" },
  500: { code: 500, phrase: "Internal Server Error", nameCn: "服务器内部错误", meaning: "服务器遇到了未预料的情况，导致无法完成请求", resolution: "检查服务端运行时错误日志与未捕获异常堆栈" },
  501: { code: 501, phrase: "Not Implemented", nameCn: "未实现", meaning: "服务器不支持当前请求所要求的功能（如未支持的 HTTP 动词）", resolution: "核对服务功能规范，改用已被支持的特性" },
  502: { code: 502, phrase: "Bad Gateway", nameCn: "错误网关", meaning: "反向代理（如 Nginx）向上游服务尝试发起请求时收到无效响应", resolution: "检查上游应用进程是否存活、监听端口是否正确、连接池是否耗尽" },
  503: { code: 503, phrase: "Service Unavailable", nameCn: "服务不可用", meaning: "服务器当前无法处理请求（因临时超载或正在停机维护）", resolution: "通常为临时状态，关注 Retry-After 头稍后重试；排查系统负载" },
  504: { code: 504, phrase: "Gateway Timeout", nameCn: "网关超时", meaning: "反向代理在规定时间内未能从上游服务器接收到响应", resolution: "排查上游慢查询、密集计算或调大 proxy_read_timeout" },
  505: { code: 505, phrase: "HTTP Version Not Supported", nameCn: "HTTP 版本不受支持", meaning: "服务器不支持请求中使用的 HTTP 协议主要版本", resolution: "切换客户端 HTTP/1.1 或 HTTP/2 协议协商" },
  521: { code: 521, phrase: "Web Server Is Down", nameCn: "源服务器停机 (Cloudflare)", meaning: "Cloudflare 边缘节点无法与源站建立 TCP 连接", resolution: "检查源站服务器防火墙、Web 守护进程 (Nginx/Node) 状态" },
  522: { code: 522, phrase: "Connection Timed Out", nameCn: "源站连接超时 (Cloudflare)", meaning: "Cloudflare 与源站的 TCP 握手发生超时", resolution: "排查源站网络丢包、防火墙拦截 Cloudflare IP 段或主机宕机" },
  524: { code: 524, phrase: "A Timeout Occurred", nameCn: "源站处理超时 (Cloudflare)", meaning: "TCP 已连接但源站 100 秒内未返回 HTTP 响应数据", resolution: "将长时间耗时操作改为后台异步任务，或调高响应超时配额" },
};

function tryParseHttpStatus(input: string): SpeculativeIntentResult | null {
  const trimmed = input.trim();
  let codeNum: number | null = null;

  const explicitMatch = trimmed.match(/^(?:http|status|code|httpstatus|httpcode|状态码)\s*:?\s*(\d{3})$/i)
    || trimmed.match(/^(\d{3})\s*(?:status|http|状态码)$/i);

  if (explicitMatch) {
    codeNum = parseInt(explicitMatch[1]!, 10);
  } else if (/^\d{3}$/.test(trimmed)) {
    const candidate = parseInt(trimmed, 10);
    if (candidate in HTTP_STATUS_DICT) {
      codeNum = candidate;
    }
  }

  if (codeNum === null || !(codeNum in HTTP_STATUS_DICT)) return null;

  const def = HTTP_STATUS_DICT[codeNum]!;
  let category = '';
  if (codeNum >= 100 && codeNum < 200) category = '1xx 信息响应 (Informational)';
  else if (codeNum >= 200 && codeNum < 300) category = '2xx 成功 (Successful)';
  else if (codeNum >= 300 && codeNum < 400) category = '3xx 重定向 (Redirection)';
  else if (codeNum >= 400 && codeNum < 500) category = '4xx 客户端错误 (Client Error)';
  else if (codeNum >= 500 && codeNum < 600) category = '5xx 服务端错误 (Server Error)';

  const preview = `HTTP ${def.code} ${def.phrase} (${def.nameCn})\n\n分类: ${category}\n含义: ${def.meaning}\n\n常见排查与处理建议:\n${def.resolution}`;

  return {
    type: 'http_status',
    title: `HTTP ${def.code} ${def.phrase} (${def.nameCn})`,
    subtitle: `${category} | ${def.meaning}`,
    previewValue: preview,
    actionLabel: '复制状态说明',
    copyValue: `HTTP ${def.code} ${def.phrase} (${def.nameCn}): ${def.meaning}`,
    details: {
      '状态码': String(def.code),
      '标准短语': def.phrase,
      '中文名': def.nameCn,
      '分类': category,
    },
  };
}

export function parseSpeculativeIntent(input: string): SpeculativeIntentResult | null {
  if (!input || input.trim().length === 0) return null;
  let q = input.trim();
  if (q.length > 5000) q = q.slice(0, 5000);

  // 优先级逐层匹配
  return (
    tryParseCron(q) ||
    tryParseJwt(q) ||
    tryParseCurl(q) ||
    tryParseCidr(q) ||
    tryParseUuidOrUlid(q) ||
    tryParseByteSize(q) ||
    tryParseHttpStatus(q) ||
    tryParseSemver(q) ||
    tryParseRegex(q) ||
    tryParseColor(q) ||
    tryCalculateHash(q) ||
    tryParseDateToTimestamp(q) ||
    tryParseMath(q) ||
    tryParseTimestamp(q) ||
    tryParseJson(q) ||
    tryDetectHash(q) ||
    tryParseBase64(q) ||
    tryParseUrlEncoding(q) ||
    tryDetectIp(q)
  );
}
