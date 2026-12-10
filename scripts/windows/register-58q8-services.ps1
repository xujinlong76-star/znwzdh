# 58q8 服务持久化注册（Windows 计划任务）
# 背景：API(:8787)/Web(:3000) 此前挂在 SSH 前台会话上，会话断开即全站 504。
# 本脚本把两个服务注册为「登录时启动 + 失败自动重启」的计划任务，
# 使其脱离 SSH 会话生命周期。须以管理员 PowerShell 运行一次。
# 仓库根默认 C:\Users\88\Desktop\web\源码镜像，可用 -RepoRoot 覆盖。
param([string]$RepoRoot = "C:\Users\88\Desktop\web\源码镜像")

$ErrorActionPreference = "Stop"

function Register-ServiceTask {
  param([string]$Name, [string]$ScriptBody)
  $scriptPath = Join-Path $env:USERPROFILE "$Name.ps1"
  Set-Content -Path $scriptPath -Value $ScriptBody -Encoding UTF8
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Hours 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $Name
  Write-Host "registered+started: $Name -> $scriptPath"
}

$apiBody = @"
Set-Location "$RepoRoot"
`$env:PORT = "8787"
while (`$true) {
  node apps/api/src/main.ts
  Start-Sleep -Seconds 5
}
"@

$webBody = @"
Set-Location "$RepoRoot\apps\web"
`$env:NAVHUB_STORAGE_BASE_URL = "http://127.0.0.1:8787"
while (`$true) {
  node ..\..\node_modules\next\dist\bin\next start -p 3000
  Start-Sleep -Seconds 5
}
"@

Register-ServiceTask -Name "NavHub-API-8787" -ScriptBody $apiBody
Register-ServiceTask -Name "NavHub-Web-3000" -ScriptBody $webBody
Write-Host "done. verify: curl http://127.0.0.1:8787/api/health ; curl http://127.0.0.1:3000/"
