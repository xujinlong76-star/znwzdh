# AGENTS.md

## 工作方式

- 严格读取 `docs/specs/` 下的立项规格文件开工，遵守目录写权限边界，跨边界变更必须先 @架构师 确认。
- 开发闭环：存储/契约确认 → 前后端并行编码 → 测试工程师浏览器实测出证据。
- 回报要贴命令原文、exit code 与原始统计/输出，数字只能来自本次实跑；跑不通或前提不成立就如实说明，不粉饰、不改断言凑绿。
- 所有问题自主决定执行，不必逐项请示；验证过的成果直接提交并 push 到共享仓库（仓库里同时有其他团队在同步）。
- 只提交自己验证过的文件，绝不 `git add -A` —— 收敛期工作树混着他人的在途改动和调试垃圾，全量提交会把半成品推上去、甚至回退 HEAD 已有修复。
- 改公共 loader（`apps/web-overlay/src/lib/data-loader.ts`）字段集必须同批更新守卫测试，裁剪字段还须在 `types/navigation.ts` 注释写明缺省语义与消费写法；守卫未更新视为未交付。原因：64e682eb 裁剪未配测试直接引出三条 CI 真红（W253 ③，双签）。

## 本地环境

- 读写 UTF-8 源码/文档时不要用 PowerShell 默认文本往返；用 Node fs 或字节安全的编辑方式，或用 `Get-Content -Encoding utf8`，避免 GBK 解码造成乱码、吞行或结构损坏。
- 改代码或跑实验不要用 PowerShell 的 `.Replace()`、`node -e`（引号会被吞、改动可能静默不生效），用 Node fs 字节安全地改；构建、变异等临时实验只在仓库外临时目录或 `git worktree` 副本里做，绝不碰主工作区的已跟踪文件，误改了就 `git checkout HEAD -- <file>` 逐字节还原。
- 访问远端仓库要强制 TLSv1.2（`git -c http.version=TLSv1.2 fetch/push`），否则卡在 TLS handshake；根因是握手协议协商，不是凭据。
