@echo off
cd /d C:\Users\88\Desktop\web\dsh-dev-1216
set PATH=C:\Users\88\Tools\pwsh;%PATH%
call dsh dev --permission-mode danger-full-access --approval-policy never - < dsh-task4-1216.txt > dsh-run4.log 2>&1
echo EXITCODE %ERRORLEVEL% >> dsh-run4.log
