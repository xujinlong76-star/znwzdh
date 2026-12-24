#!/usr/bin/env node
// 部署验收分层判据（2026-12-24）：区分「版本坏」与「网络涓流」，防好版本误回滚。
//
// 背景：三次原子部署成功、health build.sha 已验证新版，却因首页 curl 60s
// 被涓流截断（63,716B / 30,986B / 80,082B < 500,000B 完整页判据）自动回滚，
// 治慢代码上不了线（鸡生蛋）。旧判据把「传输没收完」等同于「版本坏」。
//
// 三档结论：
//   VERIFIED_VERSION  版本对（health sha == 目标 sha）+ 首页 200 + 内容标记齐
//                     （标题 + 分类/站点计数徽标）→ 放行；传输截断/慢只警告。
//   VERSION_BAD       sha 不对 / 降级横幅 / 传输完整但内容缺失 / HTTP 500 等
//                     确凿证据 → 回滚。
//   INCONCLUSIVE      证据不足（health 未取到、超时、429/502/503/504、截断
//                     且标记未收到）→ 重试；重试耗尽也不回滚，人工核查。
//
// 纯函数 judgeDeployAccept 无 IO；CLI 供 deploy.yml 接线调用：
//   node scripts/deploy-accept-verdict.mjs --expected-sha <sha> \
//     --health-sha <sha> --http-code 200 --bytes 63716 \
//     --elapsed-ms 60000 --timeout-ms 60000 --body-file <首页已收正文文件>
//   输出一行 JSON；退出码 0=VERIFIED_VERSION / 2=VERSION_BAD / 3=INCONCLUSIVE。
//   --transfer-complete 显式声明正文收完（curl 退出码 0）；未声明时按
//   elapsed>=timeout 或 curl 截断推断为未收完。

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const VERDICT = {
  VERIFIED_VERSION: 'VERIFIED_VERSION',
  VERSION_BAD: 'VERSION_BAD',
  INCONCLUSIVE: 'INCONCLUSIVE',
};

// 完整页体积下限（与 deploy.yml 现行判据一致）；只在传输完整时作内容判据，
// 截断时绝不拿它判坏。
export const FULL_PAGE_MIN_BYTES = 500000;

// 过载/网关类瞬时状态：不能证明版本坏。
const TRANSIENT_HTTP = new Set([0, 408, 425, 429, 502, 503, 504]);

const DEGRADED_BANNER_RE = /下方内容可能不完整|未取回最新数据|服务未启动或网络不可达/;

/** 从已收到的首页正文（可能截断）提取完整页标记。 */
export function extractHomeMarkers(html) {
  const s = typeof html === 'string' ? html : '';
  return {
    title: /<title>[^<]*58q8/i.test(s),
    // 180 是完整页分类徽标（非降级判据）；容忍标签包裹与千分位写法。
    categoryBadge: /(?:^|[>\s"'])180(?:[<·\s"']|$)/.test(s),
    // 站点计数徽标 1293/1294 随收录数变化，两者都算完整页标记。
    siteCount: /(?:^|[>\s"'])1,?29[34](?:[<·\s"']|$)/.test(s),
    beian: /ICP备\d+号/.test(s),
    degradedBanner: DEGRADED_BANNER_RE.test(s),
  };
}

function result(verdict, reasons, warnings = []) {
  return {
    verdict,
    rollback: verdict === VERDICT.VERSION_BAD,
    retry: verdict === VERDICT.INCONCLUSIVE,
    reasons,
    warnings,
  };
}

/**
 * @param {object} input
 * @param {string} input.expectedSha  本次部署目标 sha
 * @param {string} [input.healthSha]  /api/health 的 build.sha（未取到传 ''/undefined）
 * @param {number} input.httpCode     首页 HTTP 码（超时/无响应传 0）
 * @param {number} input.bytesReceived 首页已收字节
 * @param {number} [input.elapsedMs]  首页请求耗时
 * @param {number} [input.timeoutMs]  首页请求超时上限
 * @param {boolean} [input.transferComplete] 正文是否收完（curl 退出码 0）
 * @param {object} input.markers      extractHomeMarkers 的结果
 */
export function judgeDeployAccept(input) {
  const {
    expectedSha,
    healthSha = '',
    httpCode,
    bytesReceived = 0,
    elapsedMs,
    timeoutMs,
    transferComplete,
    markers,
  } = input ?? {};
  const m = markers ?? {};
  const complete =
    transferComplete ??
    (elapsedMs != null && timeoutMs != null ? elapsedMs < timeoutMs : false);
  const truncated = !complete;

  // 1) 确凿坏：降级横幅已在已收正文里出现，与传输是否收完无关。
  if (m.degradedBanner) {
    return result(VERDICT.VERSION_BAD, ['首页含降级横幅文案，判为降级页']);
  }

  // 2) 版本身份：health sha 取到了且不对 = 新版没在服务（或回滚/串版），确凿坏。
  //    取不到 sha 不是坏证据（涓流下 health 也会超时），只算证据不足。
  if (!expectedSha) {
    return result(VERDICT.INCONCLUSIVE, ['未提供目标 sha，无法判定版本']);
  }
  if (!healthSha) {
    return result(VERDICT.INCONCLUSIVE, [
      'health build.sha 未取到（可能涓流超时），证据不足，重试且不回滚',
    ]);
  }
  if (healthSha !== expectedSha) {
    return result(VERDICT.VERSION_BAD, [
      `health build.sha=${healthSha} 与目标 ${expectedSha} 不一致`,
    ]);
  }

  // 3) 版本已对。首页状态：瞬时类（过载/网关/超时）不证明版本坏；
  //    500/404 等应用确凿报错判坏。
  if (TRANSIENT_HTTP.has(httpCode)) {
    return result(VERDICT.INCONCLUSIVE, [
      `首页 HTTP ${httpCode} 为过载/网关/超时类瞬时状态，版本 sha 已对，重试且不回滚`,
    ]);
  }
  if (httpCode !== 200) {
    return result(VERDICT.VERSION_BAD, [`首页 HTTP ${httpCode}，版本 sha 虽对但页面确凿报错`]);
  }

  // 4) 内容标记：标题 + 至少一个计数徽标齐 = 完整页内容已在服务。
  //    备案号在页脚尾部，截断时收不到，不作必需标记。
  const contentProven = Boolean(m.title && (m.categoryBadge || m.siteCount));
  if (contentProven) {
    const warnings = [];
    if (truncated || bytesReceived <= FULL_PAGE_MIN_BYTES) {
      warnings.push(
        `首页传输涓流/截断（已收 ${bytesReceived}B，耗时 ${elapsedMs ?? '?'}ms），` +
          '但版本 sha 与内容标记已验证，只警告不回滚',
      );
    } else if (timeoutMs != null && elapsedMs != null && elapsedMs > timeoutMs / 2) {
      warnings.push(`首页传输慢（耗时 ${elapsedMs}ms），只警告不回滚`);
    }
    if (!m.beian && truncated) {
      warnings.push('页脚备案号未在截断前缀内收到，属传输截断，不判坏');
    }
    return result(
      VERDICT.VERIFIED_VERSION,
      ['health build.sha 与目标一致，首页 200 且标题/计数徽标标记齐'],
      warnings,
    );
  }

  // 5) 标记不齐：传输完整 = 内容确凿缺失（小页/空壳）判坏；
  //    截断 = 标记可能还没传到，证据不足，只重试。
  if (complete) {
    return result(VERDICT.VERSION_BAD, [
      `首页传输完整但内容标记缺失（已收 ${bytesReceived}B，title=${Boolean(m.title)} ` +
        `categoryBadge=${Boolean(m.categoryBadge)} siteCount=${Boolean(m.siteCount)}）`,
    ]);
  }
  return result(VERDICT.INCONCLUSIVE, [
    `首页截断（已收 ${bytesReceived}B）且内容标记未收齐，证据不足，重试且不回滚`,
  ]);
}

// ---- CLI（deploy.yml 接线用）----
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--transfer-complete') args.transferComplete = true;
    else if (a === '--transfer-incomplete') args.transferComplete = false;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i];
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv);
  let body = '';
  if (args['body-file']) {
    try {
      body = readFileSync(args['body-file'], 'utf8');
    } catch {
      body = '';
    }
  }
  const num = (v) => (v == null || v === '' ? undefined : Number(v));
  const verdict = judgeDeployAccept({
    expectedSha: args['expected-sha'] ?? '',
    healthSha: args['health-sha'] ?? '',
    httpCode: num(args['http-code']) ?? 0,
    bytesReceived: num(args.bytes) ?? Buffer.byteLength(body),
    elapsedMs: num(args['elapsed-ms']),
    timeoutMs: num(args['timeout-ms']),
    transferComplete: args.transferComplete,
    markers: extractHomeMarkers(body),
  });
  console.log(JSON.stringify(verdict));
  process.exitCode =
    verdict.verdict === VERDICT.VERIFIED_VERSION
      ? 0
      : verdict.verdict === VERDICT.VERSION_BAD
        ? 2
        : 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
