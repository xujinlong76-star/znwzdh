cd C:/Users/88/Desktop/web/wt-hreflang-1223
git -c http.version=HTTP/1.1 fetch github main 2>&1 | Select-Object -Last 3
"FETCH_EXIT:$LASTEXITCODE"
"LOCAL_HEAD:$(git rev-parse HEAD)"
"REMOTE_MAIN:$(git rev-parse github/main)"
git log --oneline -8 github/main
"--- grep languages: ---"
Get-ChildItem -Path apps/web-overlay/src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "languages" | ForEach-Object { $_.Path.Replace((Get-Location).Path + "\","") + ":" + $_.LineNumber + ": " + $_.Line.Trim() }