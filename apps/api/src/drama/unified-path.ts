/**
 * 短剧统一快照（dramas.unified.json）的路径解析（读写共用）。
 *
 * 写入侧（drama_unified_refresh 任务）与读取侧（GET /api/drama/unified）
 * 必须指向同一文件，否则任务写了新快照、页面还读旧文件。解析口径：
 *  1. NAVHUB_DRAMA_UNIFIED_PATH 显式指定（运维/测试覆盖）；
 *  2. 数据卷路径：SQLite 库文件同目录下的 dist/dramas.unified.json
 *     （本地 ./data/navhub.db → ./data/dist/…，与仓库提交文件同址；
 *     Docker NAVHUB_SQLITE_PATH=/data/navhub.db → /data/dist/…，
 *     随数据卷持久化，不依赖镜像内仓库文件）；
 *  3. 仓库候选（读取回退）：NAVHUB_REPO_ROOT、工作目录向上 6 层、
 *     本模块相对位置下的 data/dist/dramas.unified.json——任务尚未
 *     首跑时，页面仍可读仓库提交的基线快照。
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const UNIFIED_REL_PATH = "data/dist/dramas.unified.json";
const UNIFIED_FILE_NAME = "dramas.unified.json";

/** 数据卷上的统一快照路径（任务写入目标）。 */
export function dramaUnifiedDataPath(sqlitePath: string): string {
  if (sqlitePath && sqlitePath !== ":memory:") {
    return join(dirname(resolve(sqlitePath)), "dist", UNIFIED_FILE_NAME);
  }
  return join(resolve(process.cwd()), UNIFIED_REL_PATH);
}

/** 统一快照写入路径：显式 env 优先，否则数据卷路径。 */
export function resolveDramaUnifiedOutputPath(sqlitePath: string): string {
  const envPath = process.env.NAVHUB_DRAMA_UNIFIED_PATH;
  if (envPath) return resolve(envPath);
  return dramaUnifiedDataPath(sqlitePath);
}

function repoCandidates(): string[] {
  const candidates: string[] = [];
  const envRoot = process.env.NAVHUB_REPO_ROOT;
  if (envRoot) candidates.push(join(envRoot, UNIFIED_REL_PATH));
  let dir = resolve(process.cwd());
  for (let i = 0; i < 6; i++) {
    candidates.push(join(dir, UNIFIED_REL_PATH));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidates.push(
    join(dirname(fileURLToPath(import.meta.url)), "../../../", UNIFIED_REL_PATH),
  );
  return candidates;
}

/**
 * 统一快照读取路径：env 指定 → 数据卷文件 → 仓库基线文件，
 * 返回第一个存在的候选；都不存在返回 null。
 */
export function resolveDramaUnifiedReadPath(sqlitePath: string): string | null {
  for (const candidate of resolveDramaUnifiedReadPaths(sqlitePath)) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 统一快照读取候选（按优先序、已去重）：读侧应逐候选尝试解析，
 * 数据卷文件损坏时回退仓库基线，不被坏文件永久遮蔽（F8）。
 */
export function resolveDramaUnifiedReadPaths(sqlitePath: string): string[] {
  return [...new Set([resolveDramaUnifiedOutputPath(sqlitePath), ...repoCandidates()])];
}
