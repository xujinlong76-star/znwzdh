# Scaffolding (not committed): create top-level node_modules junctions for every package in the pnpm store.
# Uses $PSScriptRoot to avoid non-ASCII path literals (PowerShell 5.1 reads this file as GBK).
$ErrorActionPreference = 'Stop'
$wtRoot = $PSScriptRoot
$wtNM = Join-Path $wtRoot 'node_modules'
$store = Join-Path $wtRoot '.vitest-tmp\node_modules\.pnpm'

if (-not (Test-Path $store)) { "store path missing: $store"; exit 1 }

$created = 0
$skipped = 0
$unresolved = New-Object System.Collections.Generic.List[string]

$storeDirs = Get-ChildItem $store -Directory -Force -ErrorAction SilentlyContinue
"store package dirs: $($storeDirs.Count)"

foreach ($d in $storeDirs) {
  $dirName = $d.Name
  if ($dirName -notmatch '@') { $unresolved.Add("$dirName (no @)"); continue }
  # scoped names start with '@' and the version follows the SECOND '@'; plain names use the first '@'
  if ($dirName.StartsWith('@')) {
    $idx = $dirName.IndexOf('@', 1)
  } else {
    $idx = $dirName.IndexOf('@')
  }
  if ($idx -le 0) { $unresolved.Add("$dirName (unparseable)"); continue }
  # pnpm store uses '+' where the package name has '/'; restore it
  $pkgName = $dirName.Substring(0, $idx).Replace('+', '\')
  $pkgDir = Join-Path (Join-Path $d.FullName 'node_modules') $pkgName
  if (-not (Test-Path $pkgDir)) { $unresolved.Add("$dirName (package dir missing)"); continue }
  $linkPath = Join-Path $wtNM $pkgName
  if (Test-Path $linkPath) { $skipped++; continue }
  $linkParent = Split-Path $linkPath -Parent
  if (-not (Test-Path $linkParent)) { New-Item -ItemType Directory -Path $linkParent -Force | Out-Null }
  New-Item -ItemType Junction -Path $linkPath -Target $pkgDir | Out-Null
  $created++
}

"created: $created; skipped: $skipped; unresolved: $($unresolved.Count)"
$unresolved | ForEach-Object { "MISSING: $_" }
