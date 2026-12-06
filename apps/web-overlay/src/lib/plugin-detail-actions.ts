/** Browser-only actions shared by the plugin detail view. */
export function downloadPluginManifestJson(manifest: unknown, slug: string, suffix: string): void {
  const blob = new Blob([JSON.stringify(manifest, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${slug}${suffix}`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function copyPluginManifestJson<Result>(
  manifest: unknown,
  copyText: (text: string) => Promise<Result>,
): Promise<Result> {
  return copyText(JSON.stringify(manifest, null, 2))
}
