@echo off
cd /d C:\Users\88\Desktop\web\dsh-dev-1216
call dsh dev --permission-mode danger-full-access --approval-policy never - < dsh-task3-1216.txt > dsh-run3.log 2>&1
echo EXITCODE %ERRORLEVEL% >> dsh-run3.log
