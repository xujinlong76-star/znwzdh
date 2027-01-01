/**
 * self-healing-agent 参数解析（fail-closed）。
 *
 * 背景：旧 parseArgs 无 else 分支，未知参数静默忽略——拼错 --dryrun
 * （或写成 --dry-run=true）会被当成 Live 模式，直接探活并 UPDATE
 * data/navhub.db；--batch=abc 静默回落 20、--batch=-5 不校验。
 * 本模块锁定：只认 --batch=N / --timeout=N（正整数）/ --dry-run，
 * 未知、重复、缺值、非法值一律抛错，调用方在打开 DB 前退出。
 */
export function parseSelfHealingArgs(args) {
  let batch = 20;
  let dryRun = false;
  let timeoutMs = 5000;
  const seen = new Set();

  for (const arg of args) {
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (name !== "--batch" && name !== "--timeout" && name !== "--dry-run") {
      throw new Error(
        `未知参数：${arg}（只支持 --batch=N、--timeout=N、--dry-run；拼错 --dryrun 不再静默落入 Live 写库模式）`,
      );
    }
    if (seen.has(name)) {
      throw new Error(`参数重复：${name} 只允许出现一次`);
    }
    seen.add(name);

    if (name === "--dry-run") {
      if (eq !== -1) {
        throw new Error(`--dry-run 不接受值：${arg}（只读试跑请写裸 --dry-run）`);
      }
      dryRun = true;
      continue;
    }

    const raw = eq === -1 ? "" : arg.slice(eq + 1);
    if (!/^[0-9]+$/.test(raw) || Number(raw) <= 0) {
      throw new Error(
        `${name} 需要正整数值：${arg}（不再静默回落默认值）`,
      );
    }
    if (name === "--batch") batch = Number(raw);
    else timeoutMs = Number(raw);
  }

  return { batch, dryRun, timeoutMs };
}
