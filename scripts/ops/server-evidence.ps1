# P0-CD-0 生产服务器只读取证 v2（Windows，管理员 PowerShell）
# 只读：不改文件、不装软件、不重启、不连数据库、不输出 Arguments/命令行/env 值。
# v2 补漏：原方案只有 Linux 脚本成品，Windows 段要从长文里抄；本文件可直接跑。
# 另补：caddy/traefik 进程、IIS 站点绑定、SQLite 文件元数据、备份目录从部署目录反推、
# git 目录不只靠计划任务（常见根目录兜底）、node 版本。
$ErrorActionPreference = "SilentlyContinue"

Write-Output "`n=== 0. OS ==="
Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture | Format-List
Get-Date -Format "yyyy-MM-dd HH:mm:ss K"
hostname
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { Write-Output ("node=" + (& node --version)) }
Get-PSDrive -PSProvider FileSystem | Select-Object Name, @{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}} | Format-Table -AutoSize

Write-Output "`n=== 1. NAVHUB SCHEDULED TASKS ==="
$tasks = Get-ScheduledTask | Where-Object { $_.TaskName -match 'NavHub|58q8' }
foreach ($task in $tasks) {
    $info = Get-ScheduledTaskInfo -TaskName $task.TaskName -TaskPath $task.TaskPath
    [PSCustomObject]@{
        TaskName      = $task.TaskName
        TaskPath      = $task.TaskPath
        State         = $task.State
        LastRunTime   = $info.LastRunTime
        LastTaskResult= $info.LastTaskResult
        NextRunTime   = $info.NextRunTime
        Execute       = ($task.Actions | ForEach-Object { $_.Execute }) -join ';'
        WorkingDir    = ($task.Actions | ForEach-Object { $_.WorkingDirectory }) -join ';'
        # 不输出 Arguments，避免命令行凭据泄露
    } | Format-List
}

Write-Output "`n=== 2. RELATED PROCESSES (no command line) ==="
Get-CimInstance Win32_Process |
    Where-Object { $_.Name -match 'node|nginx|caddy|traefik|postgres|sqlite|docker|nssm|w3wp' } |
    Select-Object ProcessId, ParentProcessId, Name, ExecutablePath |
    Format-Table -AutoSize

Write-Output "`n=== 3. LISTENING PORTS ==="
Get-NetTCPConnection -State Listen |
    Where-Object { $_.LocalPort -in @(80,443,3000,8787,5432,6432) } |
    Select-Object LocalAddress, LocalPort, OwningProcess |
    Format-Table -AutoSize

Write-Output "`n=== 4. RELATED SERVICES (no PathName) ==="
Get-CimInstance Win32_Service |
    Where-Object { $_.Name -match 'NavHub|nginx|caddy|postgres|docker|W3SVC' } |
    Select-Object Name, State, StartMode |
    Format-Table -AutoSize

Write-Output "`n=== 5. IIS SITES (if present, bindings only) ==="
if (Get-Command Get-Website -ErrorAction SilentlyContinue) {
    Get-Website | Select-Object Name, State,
        @{n='Bindings';e={($_.Bindings.Collection | ForEach-Object { $_.protocol + ' ' + $_.bindingInformation }) -join '; '}},
        PhysicalPath | Format-List
}

Write-Output "`n=== 6. GIT DEPLOYMENT SHA ==="
$dirs = @()
foreach ($task in $tasks) {
    foreach ($action in $task.Actions) {
        if ($action.WorkingDirectory) { $dirs += $action.WorkingDirectory }
    }
}
$dirs += @("C:\NavHub","D:\NavHub","C:\navhub","D:\navhub","C:\inetpub\navhub")
$dirs = $dirs | Where-Object { $_ -and (Test-Path $_) } | Sort-Object -Unique
foreach ($dir in $dirs) {
    # 部署目录可能是子目录，向上找两级 .git
    $d = $dir
    for ($i = 0; $i -le 2 -and $d; $i++) {
        if (Test-Path (Join-Path $d ".git")) {
            $sha    = git --no-optional-locks -C $d rev-parse HEAD 2>$null
            $branch = git --no-optional-locks -C $d branch --show-current 2>$null
            $dirty  = git --no-optional-locks -C $d status --porcelain 2>$null
            [PSCustomObject]@{
                Directory        = $d
                Branch           = $branch
                HEAD             = $sha
                WorkingTreeDirty = [bool]$dirty
            } | Format-List
            break
        }
        $d = Split-Path $d -Parent
    }
}

Write-Output "`n=== 7. DATABASE CLUES (metadata only) ==="
foreach ($dir in $dirs) {
    Get-ChildItem -LiteralPath $dir -Recurse -Depth 3 -File -Include *.sqlite,*.sqlite3,*.db |
        Where-Object { $_.FullName -notmatch 'node_modules' } |
        Select-Object -First 20 FullName, Length, LastWriteTime |
        Format-Table -AutoSize
}

Write-Output "`n=== 8. RECENT BACKUP FILE METADATA ==="
$backupRoots = @("C:\NavHub\backups","C:\navhub-backups","D:\NavHub\backups","D:\backups")
foreach ($dir in $dirs) {
    $backupRoots += (Join-Path $dir "backups")
    $parent = Split-Path $dir -Parent
    if ($parent) { $backupRoots += (Join-Path $parent "backups") }
}
foreach ($root in ($backupRoots | Sort-Object -Unique)) {
    if (Test-Path $root) {
        Write-Output ("--- " + $root + " ---")
        Get-ChildItem -LiteralPath $root -File |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 10 FullName, Length, LastWriteTime |
            Format-Table -AutoSize
    }
}

Write-Output "`n=== END WINDOWS READ-ONLY EVIDENCE v2 ==="
