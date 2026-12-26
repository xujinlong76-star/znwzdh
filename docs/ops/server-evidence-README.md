# P0-CD-0 取证包 v2（一次跑完，不用跑第二趟）

中午那版复核后发现三处会漏采、跑完还得再补一趟，所以补成 v2：

1. **部署目录只猜固定路径**（/opt/navhub 等）：真部署在别的目录时，Git SHA 和备份全空。v2 从 systemd WorkingDirectory、node 进程 cwd、nginx root 反推真实目录，再向上找 .git。
2. **数据库类型证据缺一半**：原版只有 postgres 进程/端口，没有 SQLite 文件元数据。v2 补 .sqlite/.db 文件名、大小、修改时间（不打开、不读内容）。
3. **Windows 没有成品文件**：原方案 Windows 段要从长文里抄，还漏 caddy/traefik/IIS。v2 给可直接跑的 .ps1，补 IIS 站点绑定、备份目录反推。

另：git 全程 `--no-optional-locks`，`status` 不会刷新 index 写文件，严格只读；Docker 容器按 name/image 宽匹配，不只认 navhub 这个名字；env 仍然只出变量名。

## 怎么跑（二选一）

- Linux：`bash p0-cd-0-evidence-v2.sh`
- Windows（管理员 PowerShell）：`powershell -ExecutionPolicy Bypass -File .\p0-cd-0-evidence-v2.ps1`

输出整段发回即可，不用自己分析。意外出现密码/Token/连接串先打码——脚本本身不输出这些。

## 已跑过中午那版？

直接发旧输出，不用重跑。我判读时缺哪项再点名补哪一项，不让你整趟重来。

## 判读表（我来填）

| 问题 | 结论 | 证据等级 |
|---|---|---|
| 跑在哪台/什么系统 | 待证据 | — |
| 部署方式（systemd/计划任务/Docker/IIS） | 待证据 | — |
| 运行版本 SHA vs 当前 main（取证时实测填） | 待证据 | — |
| 数据库（SQLite/PostgreSQL） | 待证据 | — |
| 备份是否存在/最近一次/大小 | 待证据 | — |
| 反向代理与端口映射 | 待证据 | — |

证据等级：有直接运行证据 / 只有配置线索 / 缺证据 / 该形态不存在。
