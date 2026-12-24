/**
 * 升级验真（D3#11）：服务端落库版本与目标版本不一致不报成功——此前
 * 忽略安装响应，装回旧版/幂等无操作也宣称「已升级至最新」。
 * 落库版本或目标版本缺失时不判定（响应形状不全不误杀成功路径）。
 */
export function assertUpgradeLanded(
  landedVersion: string | null | undefined,
  targetVersion: string | null | undefined,
): void {
  if (landedVersion && targetVersion && landedVersion !== targetVersion) {
    throw new Error(`服务端落库版本为 v${landedVersion}，未升到 v${targetVersion}`)
  }
}
