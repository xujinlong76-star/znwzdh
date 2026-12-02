/**
 * 收藏引擎单一懒加载入口（2026-12-03 收藏引擎按需加载拆分，设计 C）。
 *
 * 红线：星标占位点击与工作台 pin 两处都必须经这里拿引擎，绝不能各自
 * `import('@/hooks/useFavorites')`——Turbopack 会按模块标识去重、理论上
 * 不会打两份，但单例（模块级 sharedFavorites）绝不能赌打包器行为：
 * 唯一的动态 import 点 + 构建后验 chunk 清单（useFavorites 只出现在
 * 一个异步 chunk 内）才是可验证的保证。
 *
 * 调用方拿到的是完整的引擎模块（toggleFavoriteSite / addFavoritesLocal /
 * getFavoritesStorageBlocked 等），与静态 import 的是同一模块实例。
 */
export type FavoritesEngine = typeof import('@/hooks/useFavorites')

let enginePromise: Promise<FavoritesEngine> | null = null

export function loadFavoritesEngine(): Promise<FavoritesEngine> {
  if (!enginePromise) {
    enginePromise = import('@/hooks/useFavorites')
  }
  return enginePromise
}

/** 仅供测试隔离：让下一轮测试重新走 import（生产代码不要调用）。 */
export function __resetFavoritesEngineLoaderForTests(): void {
  enginePromise = null
}
