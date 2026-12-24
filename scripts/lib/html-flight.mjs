/**
 * RSC flight 载荷量测（首页 HTML 预算守卫用）。
 *
 * Next 把服务端组件序列化数据以 `self.__next_f.push([1,"..."])` 形式
 * 内联进 HTML；首页全量直出时这段载荷占 HTML 一半以上（2026-12-03
 * 实况量测：HTML 4,679,458 B 中 flight 约 2.67M 字符）。只盯 HTML
 * 总字节会漏掉「HTML 没涨、flight 悄悄涨」的爬升，故单独量 flight。
 *
 * 量测口径：所有 `self.__next_f.push([1,"<json-string>"])` 的字符串
 * 载荷解转义后的 UTF-8 字节数之和。扫描按 JS 字符串转义规则逐字走，
 * 不用正则贪婪匹配，避免载荷内含 `"])` 字面量时截断。
 */
export function measureFlightBytes(html) {
  const marker = 'self.__next_f.push([1,"';
  let bytes = 0;
  let chunks = 0;
  let pos = 0;
  for (;;) {
    const start = html.indexOf(marker, pos);
    if (start === -1) break;
    let i = start + marker.length;
    let decoded = "";
    let closed = false;
    while (i < html.length) {
      const ch = html[i];
      if (ch === "\\") {
        const next = html[i + 1];
        if (next === "n") decoded += "\n";
        else if (next === "t") decoded += "\t";
        else if (next === "r") decoded += "\r";
        else if (next === "u") {
          decoded += String.fromCharCode(parseInt(html.slice(i + 2, i + 6), 16) || 0);
          i += 4;
        } else decoded += next ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        break;
      }
      decoded += ch;
      i += 1;
    }
    if (!closed) break;
    bytes += Buffer.byteLength(decoded, "utf8");
    chunks += 1;
    pos = i + 1;
  }
  return { bytes, chunks };
}

/** flight 预算判定：bytes ≤ budgetKb*1024 为通过。 */
export function flightWithinBudget(html, budgetKb) {
  const { bytes, chunks } = measureFlightBytes(html);
  const budgetBytes = Math.round(budgetKb * 1024);
  return { bytes, chunks, budgetBytes, ok: bytes <= budgetBytes };
}
