/**
 * 推测意图编排入口：按优先级串联各域检测器。
 *
 * 优先级逐层匹配：高置信度特定语法优先，防短串误判。
 * 检测器实现按域拆分在同目录下（encoding/time/network/compute/regex/
 * semver/http-status），类型定义见 ./types.ts。
 */
import type { SpeculativeIntentResult } from './types.ts'
import { tryParseBase64, tryParseUrlEncoding, tryParseJson, tryDetectHash } from './encoding.ts'
import { tryParseTimestamp, tryParseCron, tryParseDateToTimestamp } from './time.ts'
import { tryDetectIp, tryParseCidr, tryParseCurl, tryParseJwt } from './network.ts'
import { tryParseMath, tryParseColor, tryParseUuidOrUlid, tryParseByteSize } from './compute.ts'
import { tryParseRegex } from './regex.ts'
import { tryParseSemver } from './semver.ts'
import { tryParseHttpStatus } from './http-status.ts'
import { tryCalculateHash } from './hash-calc.ts'

/**
 * 推测意图编排入口：按优先级串联各域检测器，首个命中即返回。
 * @param input 用户输入（超 5000 字符截断）
 * @returns 首个检测器的结果；无任何命中返回 null
 */
export function parseSpeculativeIntent(input: string): SpeculativeIntentResult | null {
  if (!input || input.trim().length === 0) return null;
  let q = input.trim();
  if (q.length > 5000) q = q.slice(0, 5000);

  // 优先级逐层匹配：高置信度特定语法优先，防短串误判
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
    tryCalculateHash(q) ||
    tryParseDateToTimestamp(q) ||
    tryParseMath(q) ||
    tryParseTimestamp(q) ||
    tryParseColor(q) ||
    tryParseJson(q) ||
    tryDetectHash(q) ||
    tryParseBase64(q) ||
    tryParseUrlEncoding(q) ||
    tryDetectIp(q)
  );
}
