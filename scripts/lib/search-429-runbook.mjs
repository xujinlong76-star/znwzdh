/** Pure, offline assertions shared by the runbook tests and isolated mutation checks. */
export function checkSearchRunbook(text) {
  const failures = [];
  const lines = text.split(/\r?\n/);
  const rows = lines.filter(line => line.trim().startsWith("|")).map(line =>
    line.split("|").slice(1, -1).map(cell => cell.trim()));
  const hasRow = (name, limit, seconds) => {
    const matches = rows.filter(([label]) => label === name);
    return matches.length === 1 && matches[0][1] === String(limit) && matches[0][2] === String(seconds);
  };
  if (!hasRow("GET /api/search", 600, 60) || !hasRow("POST /api/search", 120, 60) ||
      !hasRow("NAVHUB_RATE_LIMIT_MAX", 300, 60)) failures.push("limits");

  const setting = name => {
    const values = lines.map(l => l.trim()).filter(l => l.startsWith(name + "="));
    return values.length === 1 ? values[0].slice(name.length + 1) : "";
  };
  if (setting("NAVHUB_TRUST_PROXY") !== "<TRUSTED_PROXY_CIDRS>" ||
      !/覆盖[^。\n]*X-Forwarded-For/i.test(text)) failures.push("proxy");
  const domains = ["www.58q8.com", "www.shanyanghu.com"];
  const origins = setting("NAVHUB_TRUSTED_ORIGINS").split(",").map(s => s.trim());
  if (origins.length !== domains.length || !domains.every(host => origins.includes("https://" + host))) {
    failures.push("origins");
  }
  if (!domains.every(host => hasRow(host, 200, 200))) failures.push("verification");

  // Tie each requirement to its own procedure. A passing mention in the introduction is not evidence.
  const section = heading => text.split(/^##\s+/m).slice(1).find(s => s.split(/\r?\n/, 1)[0].includes(heading)) || "";
  const requireAll = (id, heading, checks) => {
    const body = section(heading);
    if (!checks.every(re => re.test(body))) failures.push(id);
  };
  requireAll("attribution", "拒绝点", [/162\s*B.*线索/, /不能.*定因/, /\$upstream_status/, /limit_req/, /请求 ID/]);
  requireAll("topology", "可信代理", [/loopback/i, /直连对端.*回环/, /代理链.*核实/, /容器桥接.*不能照抄/]);
  requireAll("backoff", "退避", [/Retry-After/i, /HTTP-date/i, /秒/, /抖动/, /最多\s*2\s*次/, /停止/]);
  requireAll("crawler", "抓取", [/HostRateLimiter/, /NAVHUB_CRAWL_HOST_INTERVAL_MS/, /2000\s*ms/i, /Crawl-delay/i, /不.*搜索/]);
  requireAll("monitoring", "监控", [/429/, /5xx/i, /P95/i, /5\s*分钟/, /样本/, /1%/]);
  requireAll("rollback", "回滚", [/<PREVIOUS_REVISION>/, /恢复/, /复验/, /双域/]);
  return failures;
}
