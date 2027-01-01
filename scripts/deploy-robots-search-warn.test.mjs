import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 2026-12-29 服务器 P1 两项仓库侧防复发：宝塔旧静态 robots.txt 遮蔽
// robots.ts 三组规则、nginx limit_req 曾把 /search 整桶 429。处置主体在
// 宝塔，仓库侧只做部署时可见信号：verify_local 经 nginx 本机回环
// （--resolve www.58q8.com:443:127.0.0.1，走公网同款 vhost/静态文件/
// limit_req 路径；直连 :3000 会绕过遮蔽永远假绿）回读 robots 三组与
// /search 单发，不满足只打印 WARN 不 fail——宝塔未处置前不挡部署，
// 处置闭环后另行升 fail。本守卫锁住：WARN 出现、且 verify 仍 exit 0。
const script = readFileSync(new URL("./ops/deploy-atomic.sh", import.meta.url), "utf8");

const ROBOTS_THREE_GROUPS = [
  "User-Agent: *",
  "Allow: /",
  "Disallow: /search",
  "",
  "User-Agent: Googlebot",
  "User-Agent: Baiduspider",
  "Allow: /",
  "",
  "User-Agent: GPTBot",
  "Allow: /",
  "Crawl-delay: 10",
].join("\n");

// 现网遮蔽版形态：只有 * 一组（2026-12-29 公网回读 200B 单组）。
const ROBOTS_SHADOWED = "User-Agent: *\nAllow: /\nDisallow: /search\n";

function runVerifyLocal({ robotsBody, robotsCode = 200, searchCode = 200 }) {
  const start = script.indexOf("verify_local() {");
  const end = script.indexOf("\ncheck_baseline() {");
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const harness = `
set -uo pipefail
TARGET="web"
BUILD_SHA=""
APP_VERSION=""
DEPLOY_LOCAL_MIN_BYTES=10
ROBOTS_BODY=$(printf '%b' ${JSON.stringify(robotsBody)})
ROBOTS_CODE=${robotsCode}
SEARCH_CODE=${searchCode}
curl() {
  local out="" fmt="" url="" prev="" code=200 body="ok" redirect=""
  for a in "$@"; do
    if [[ "$prev" == "-o" ]]; then out="$a"; fi
    if [[ "$prev" == "-w" ]]; then fmt="$a"; fi
    prev="$a"; url="$a"
  done
  case "$url" in
    *"/api/health") body='{"status":"ok"}' ;;
    "http://127.0.0.1:3000/") body='<title>58q8</title> 180 ' ;;
    *"/robots.txt") body="$ROBOTS_BODY"; code="$ROBOTS_CODE" ;;
    *"/search?q="*) code="$SEARCH_CODE"; body="search" ;;
    *"/site/nav-13c7322f7903") code=301; redirect="http://127.0.0.1:3000/site/baidu" ;;
  esac
  if [[ -n "$out" && "$out" != "/dev/null" ]]; then
    printf '%s' "$body" > "$out"
  elif [[ -z "$fmt" ]]; then
    printf '%s' "$body"
  fi
  if [[ -n "$fmt" ]]; then
    printf '%s' "$fmt" | sed "s/%{http_code}/$code/; s|%{redirect_url}|$redirect|"
  fi
  return 0
}
docker() { echo "stub-docker $*"; }
write_deploy_meta() { :; }
sleep() { :; }
${script.slice(start, end)}
verify_local web
echo "verify_local exit=$?"
`;
  const res = spawnSync("bash", ["-c", harness], { encoding: "utf8", timeout: 30_000 });
  expect(res.error).toBeUndefined();
  return `${res.stdout ?? ""}${res.stderr ?? ""}`;
}

describe("deploy-atomic robots/search 回读 WARN（不挡部署）", () => {
  it("接线：verify_local 经 nginx 回环回读 robots 与 /search", () => {
    expect(script).toContain("warn_robots_search");
    // 两处 curl（robots + /search）都必须带完整 --resolve 回环参数；
    // 只查 "--resolve" 字样会被注释满足、删参数不红（2026-12-29 复核缺口）。
    const resolveCount = script.split('--resolve "www.58q8.com:443:127.0.0.1"').length - 1;
    expect(resolveCount).toBeGreaterThanOrEqual(2);
    expect(script).toContain("https://www.58q8.com/robots.txt");
    expect(script).toContain("https://www.58q8.com/search?q=");
  });

  it("遮蔽版 robots + /search 429：双 WARN 且 verify 仍通过", () => {
    const out = runVerifyLocal({ robotsBody: ROBOTS_SHADOWED, searchCode: 429 });
    expect(out).toContain("WARN: robots.txt");
    expect(out).toContain("WARN: /search");
    expect(out).toContain("LOCAL_VERIFY_RESULT=FULL_OK");
    expect(out).toContain("verify_local exit=0");
  });

  it("三组 robots + /search 200：回读 OK 且无 WARN", () => {
    const out = runVerifyLocal({ robotsBody: ROBOTS_THREE_GROUPS, searchCode: 200 });
    expect(out).toContain("robots.txt 三组规则回读 OK");
    expect(out).toContain("/search 回读 OK");
    expect(out).not.toContain("WARN: robots.txt");
    expect(out).not.toContain("WARN: /search");
    expect(out).toContain("verify_local exit=0");
  });
});
