# W270 · 截图链无人值守化（一条命令从零出三张图）

## 交付
- 新增 `deliverables/evidence/search-card-screenshot-runner.mjs`（自包含入口）
- 改 `deliverables/evidence/search-card-screenshot-2026-12-01.mjs` 一处：`BASE = process.env.BASE || 'http://localhost:3000'`（W235 的 :75 注释 bug 已不存在，当前脚本 body 正确；无需再改）
- 三张 PNG（产出目录 `deliverables/evidence/`）：
  - `search-card-favorite-btn.png` 965 bytes / 84×84
  - `search-palette-full.png` 231588 bytes / 1280×800
  - `search-card-touch.png` 185135 bytes / 1024×768

## runner 设计（关键安全点）
- 高位端口从 3847 起扫，避开 3000/3005/8787/3200/3100/8900；本次实测选中 3847。
- 用已有生产构建 `apps/web/.next` 起 `node apps/web/node_modules/next/dist/bin/next start -p 3847 -H 127.0.0.1`，HTTP 轮询等 ready（90s 上限）。
- 以 `BASE=http://localhost:3847` spawn W235 截图脚本。
- 收尾在 `finally` 里 **只杀自己 spawn 的 PID**：Windows `taskkill /PID <pid> /T /F`，POSIX `child.kill('SIGTERM')`；绝不扫描/匹配/杀系统既有服务进程（今天自匹配误杀教训）。
- 实测收尾后 3847=FREE；既有 3005/8787 仍 IN_USE（未被误杀）；3000 保持 FREE。

## 验收证据（命令原文 + exit code + 原始输出）
```
cd C:\Users\88\Desktop\web\源码镜像
node deliverables/evidence/search-card-screenshot-runner.mjs
RUN1_EXIT=0
[runner] 端口 3847 (避开 3000/3005/8787)，base=http://localhost:3847
[runner] server ready
[1] 首页已加载 … [9] 触屏截图已保存
44px 触达判定： PASS      （实测 width=44 height=44 minH=44px minW=44px，aria-label="收藏 GitHub"）
触屏可见判定： PASS      （width=44 height=44 opacity=1 pointerEvents=auto）
[runner] search-card-favorite-btn.png  965 bytes
[runner] search-palette-full.png  231588 bytes
[runner] search-card-touch.png  185135 bytes
[runner] OK 三张图已产出
[runner] 已终止自起 server pid=10712
```
连跑第二次（`RUN2_EXIT=0`）：选中同端口 3847、同样 44px PASS / 触屏 PASS、三张 PNG 体积与 PNG 头尺寸**逐字节一致**（965/84×84、231588/1280×800、185135/1024×768），收尾 pid=33424 同样只杀自起进程 → 幂等。

```
node scripts/check-pseudo-guards.mjs
[pseudo-guard] 扫描 510 个文件：C1 候选 34（高危 18 / DOM顺序 10 / 待判 6），C2 0，C3 0
[pseudo-guard] OK 伪守卫棘轮未恶化   EXIT=0
```

## 边界
只改 deliverables/evidence/ 下两个脚本 + 产出三张图；未动测试/门禁/源码；未 commit/push。
注意：截图脚本不能读取图像本身（当前模型无图像输入），视觉复核仍由设计师/总管打开 PNG；本单只保证链可无人值守产出 + 尺寸/可见性的机器判定。
