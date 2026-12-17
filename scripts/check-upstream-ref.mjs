/**
 * 上游底座 ref 一致性校验（升级建议：构建可复现）。
 *
 * 校验三处"上游 commit"声明同源且彼此相等：
 *   1. scripts/vendor-web.mjs 的 DEFAULT_REF（本地 / CI / Docker 唯一默认来源）
 *   2. apps/web-overlay/UPSTREAM.md 记录的 Upstream commit（人工事实源）
 *   3. docker/docker-compose.yml 里 web 服务的 build arg 默认值
 * Dockerfile.web / .web.slim 只调用 vendor 脚本，不再复制 ref 默认值。
 * 若 apps/web/UPSTREAM.md 已生成（vendor 之后），再额外校验它记录的 commit 未漂移。
 *
 * 第 4 处是后加的：compose 曾经写 `${NAVSPHERE_REF:-main}`，默认值直接覆盖掉镜像里的
 * pin，于是"按 --profile web 构建"这条最常用的路径拉的是**会动的 main 分支**，
 * 前三处一致也没用（同一个标签的镜像每次构建内容不同）。
 *
 * 升级底座的正确顺序：显式传 ref 跑 vendor → 回归通过 → 把新 sha 同时写回上面 1/2/3。
 * 只改一处会让本脚本失败，正是它存在的意义：防止"本地和镜像拉的不是同一份上游"。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const SHA_RE = /\b[0-9a-f]{40}\b/;

// 取文件里第一个 40 位 commit sha；指定 pick 时只认该处声明，写成分支名返回 null
function firstSha(file, pick) {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  if (pick) {
    // 只认这一处声明，且必须是 sha —— 写成 main/分支名时返回 null，
    // 让下面"未找到 40 位 commit"那条硬失败把它拦下
    const m = text.match(pick);
    return m && m[1] && SHA_RE.test(m[1]) ? m[1] : null;
  }
  const m = text.match(SHA_RE);
  return m ? m[0] : null;
}

const sources = [
  { name: "scripts/vendor-web.mjs (DEFAULT_REF)", file: join(ROOT, "scripts", "vendor-web.mjs"), sha: null },
  { name: "apps/web-overlay/UPSTREAM.md", file: join(ROOT, "apps", "web-overlay", "UPSTREAM.md"), sha: null },
  {
    name: "docker/docker-compose.yml (web build arg NAVSPHERE_REF)",
    file: join(ROOT, "docker", "docker-compose.yml"),
    pick: /NAVSPHERE_REF:\s*\$\{NAVSPHERE_REF:-([^}]*)\}/,
    sha: null,
  },
];
for (const s of sources) s.sha = firstSha(s.file, s.pick);

let bad = false;
for (const s of sources) {
  if (!s.sha) {
    console.error("[upstream-ref] 未找到 40 位 commit: " + s.name);
    bad = true;
  }
}
if (!bad) {
  const uniq = new Set(sources.map((s) => s.sha));
  if (uniq.size !== 1) {
    console.error("[upstream-ref] 上游 commit 声明不一致：");
    for (const s of sources) console.error("  - " + s.sha + "  " + s.name);
    console.error("修复：把新 sha 同时写回 scripts/vendor-web.mjs、apps/web-overlay/UPSTREAM.md、docker/docker-compose.yml");
    bad = true;
  } else {
    console.log("[upstream-ref] " + sources.length + " 处声明一致：" + sources[0].sha);
  }
}

// 生成物确定性守卫：apps/web/UPSTREAM.md 是入库产物（git ls-files 有它），由 vendor-web.mjs
// 每次 vendor 全量重写。同一 REF 重 vendor 必须逐字节相同（构建可复现红线）——写入内容
// 不得含运行时钟/随机数。vendor 脚本顶层即执行（download/tar/write 全在顶层），无法安全
// import 出内容构造函数，故静态核其源码的 UPSTREAM.md 写入块内表达式：
const vendorFile = join(ROOT, "scripts", "vendor-web.mjs");
const vendorSrc = existsSync(vendorFile) ? readFileSync(vendorFile, "utf8") : "";
const upstreamBlock = vendorSrc.match(/writeFileSync\(\s*join\(\s*TARGET\s*,\s*"UPSTREAM\.md"\s*\)\s*,\s*\[([\s\S]*?)\]\s*\.join/);
if (!upstreamBlock) {
  console.error("[upstream-ref] vendor-web.mjs 里找不到 apps/web/UPSTREAM.md 的写入块（结构变了？）");
  bad = true;
} else {
  const block = upstreamBlock[1];
  const NON_DETERMINISTIC = /new Date\(|Date\.now\(|Math\.random\(|performance\.now\(/;
  const hit = NON_DETERMINISTIC.exec(block);
  if (hit) {
    console.error("[upstream-ref] UPSTREAM.md 写入块含非确定源（" + hit[0] + "）：同一 REF 重 vendor 产物会漂移，构建不可复现");
    bad = true;
  }
  if (!/^\s*"- (Vendored at|Upstream commit date): /m.test(block)) {
    console.error("[upstream-ref] UPSTREAM.md 写入块缺日期行（整块删掉会绕过确定性守卫）");
    bad = true;
  }
}
// 已 vendor 的情况下校验实际产物未漂移（apps/web 是 gitignore 的生成物，可不存在）
const vendored = join(ROOT, "apps", "web", "UPSTREAM.md");
if (existsSync(vendored)) {
  const sha = firstSha(vendored);
  const want = sources[0]?.sha;
  if (!sha) {
    // 原先走 else 分支打印「产物未漂移：null」并放行：vendored 记录一旦被删或改写走样，
    // 这道门禁就自动变绿——正是它该拦的那种情况
    console.error("[upstream-ref] apps/web/UPSTREAM.md 存在但没有 40 位 commit 记录（需重新 vendor）");
    bad = true;
  } else if (want && sha !== want) {
    console.error("[upstream-ref] apps/web/UPSTREAM.md 记录的 commit 与声明不一致：" + sha + " != " + want + "（需重新 vendor）");
    bad = true;
  } else {
    console.log("[upstream-ref] 已 vendored 产物未漂移：" + sha);
  }
} else {
  console.log("[upstream-ref] apps/web 未 vendor，跳过产物比对");
}

if (bad) {
  console.error("❌ [upstream-ref] 校验失败");
  process.exit(1);
}
console.log("✅ [upstream-ref] 上游 ref 一致性校验通过");
