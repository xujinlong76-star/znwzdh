@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

:: ============================================================
::  山羊胡网 znwzdh 一键同步脚本（Windows）
::  用法：把 sync.bat 放到你电脑上的 znwzdh 仓库根目录，双击运行。
::  作用：git pull 最新 main + pnpm install + 显示本次新提交。
::  如需指定仓库目录，改下面 REPO_DIR 的值（默认 = 脚本所在目录）。
:: ============================================================

set "REPO_DIR=%~dp0"

echo ==============================================
echo  山羊胡网 znwzdh 一键同步
echo  仓库目录：%REPO_DIR%
echo ==============================================
echo.

cd /d "%REPO_DIR%" || (echo [错误] 进不去仓库目录。& pause & exit /b 1)

where git >nul 2>nul || (echo [错误] 没找到 git，请先安装 Git 或用 GitHub Desktop。& pause & exit /b 1)
if not exist ".git" (echo [错误] 这个目录不是 git 仓库：%REPO_DIR%& echo 请把 sync.bat 放到 znwzdh 仓库根目录再双击。& pause & exit /b 1)

for /f "delims=" %%i in ('git remote get-url origin 2^>nul') do set "ORIGIN=%%i"
echo 远端：%ORIGIN%
for /f "delims=" %%i in ('git rev-parse --short HEAD 2^>nul') do set "OLD_HEAD=%%i"
echo 同步前 HEAD：%OLD_HEAD%
echo.

:: 工作区有未提交改动时先问一句，避免 pull 失败或丢改动
git status --porcelain > "%TEMP%\znwzdh-sync-status.txt" 2>nul
set "DIRTY_SIZE=0"
for %%A in ("%TEMP%\znwzdh-sync-status.txt") do set "DIRTY_SIZE=%%~zA"
if %DIRTY_SIZE% gtr 0 (
  echo [提醒] 本地有未提交的改动：
  type "%TEMP%\znwzdh-sync-status.txt"
  echo.
  choice /C YN /M "是否先 stash 这些改动再同步（Y=stash 后同步，N=取消）"
  if errorlevel 2 (echo 已取消，未做任何改动。& pause & exit /b 0)
  git stash push -m "sync.bat auto-stash" || (echo [错误] stash 失败，已取消。& pause & exit /b 1)
  set "STASHED=1"
  echo 已暂存本地改动，同步完成后自动恢复。
  echo.
)

echo 正在拉取最新代码 ...
git fetch origin || (echo [错误] fetch 失败，请检查网络。& pause & exit /b 1)
git pull --ff-only origin main || (
  echo [错误] pull 失败：本地与远端分叉或有冲突，上面有具体原因。
  echo 如需强制跟远端一致，先备份本地改动再跑：git reset --hard origin/main
  pause & exit /b 1
)

for /f "delims=" %%i in ('git rev-parse --short HEAD 2^>nul') do set "NEW_HEAD=%%i"
echo.
echo 同步后 HEAD：%NEW_HEAD%
if "%OLD_HEAD%"=="%NEW_HEAD%" (
  echo 本地已经是最新，无新提交。
) else (
  echo 本次同步的新提交：
  git log --oneline %OLD_HEAD%..%NEW_HEAD%
)

if defined STASHED (
  echo.
  echo 正在恢复之前暂存的本地改动 ...
  git stash pop || echo [提醒] stash 恢复遇到冲突，请手动处理：git stash list
)

:: 依赖：没变化时 pnpm install 几秒就结束；找不到 pnpm 就跳过
where pnpm >nul 2>nul && (
  echo.
  echo 正在同步依赖（pnpm install）...
  pnpm install --frozen-lockfile || echo [提醒] pnpm install 失败，代码已是最新，依赖请手动检查。
) || echo [提醒] 没找到 pnpm，跳过依赖同步（代码已是最新）。

echo.
echo ==============================================
echo  同步完成：%OLD_HEAD% -^> %NEW_HEAD%
echo  如果 dev 正在跑，页面改动一般会自动热更新；
echo  改了依赖或配置的话，重启 pnpm dev:all。
echo ==============================================
echo.
choice /C YN /T 10 /D N /M "是否现在启动开发服务器 pnpm dev:all（10 秒后默认不启动）"
if errorlevel 2 (echo 已跳过启动。& goto :end)
echo 正在启动 pnpm dev:all（API 8787 / Web 3000）...
call pnpm dev:all
:end
pause
