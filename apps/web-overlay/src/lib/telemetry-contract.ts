/**
 * 遥测事件字典的客户端镜像（ADR-0010 阶段 A 的 vendored 适配）。
 *
 * 为什么不直接 import @navhub/core：overlay 是 vendored 底座的源真相，
 * 生产镜像只拷贝 overlay、不带 packages/*（check-import-boundaries 的
 * vendored-no-workspace-pkg 规则，2026-10-27 TS2307 事故后立的门禁）。
 * 类型导入同样会在镜像的干净检出里解析失败，所以客户端词表只能住在这里。
 *
 * 单源不靠编译期导入、靠守卫测试机械对齐：core 契约
 * （packages/core/src/contracts/telemetry.ts）仍是唯一真相源，本文件的
 * EVENT_KINDS / EVENT_OUTCOMES 必须与它逐字相等，由
 * apps/web/test/home-diy-vault-telemetry-guard.test.ts 的 parity 断言钉死
 * （谁多谁少都红）。改词表时两处一起改，漏改一处测试立刻报。
 */

/** 事件 kind 白名单：与 core 契约 EVENT_KINDS 逐字一致（parity 守卫钉死） */
export const EVENT_KINDS = [
  "click", "favorite", "unfavorite", "impression", "dismiss",
  // 插件市场漏斗（浏览 → 安装点击 → 安装成功/卸载在服务端路由补记）
  "plugin_view", "plugin_install_click", "plugin_uninstall_click", "plugin_rollback_click", "plugin_share",
  // 云端金库漏斗：对表（分母）/ 推送 / 拉取解密 / 永久删除
  "vault_status", "vault_sync", "vault_pull", "vault_delete",
  // DIY 入口漏斗（U-155）：外观点击=分母、开启=分子、Ctrl+E=快捷键使用占比
  "diy_appearance_click", "diy_open_click", "diy_shortcut_e",
  // 登录后「本机偏好 → 云端」交接：只在交接被尝试时上报
  "settings_handoff",
  // 点击投递的失败/修复面：只记入队/补送成功/按同意删除
  "click_delivery",
  // 首访成功导航率（北极星）：一会话一条基线 + 成功后一条
  "first_visit_navigation",
  // 场景工作流漏斗（2026-12-16 战略落地）：启动=分母、步骤完成/出站/收藏=分子，
  // 有效工具发现次数 ETD = scene_outbound + scene_favorite（7 天按身份去重，见 sceneEventSummary）
  "scene_start", "scene_step_done", "scene_outbound", "scene_favorite",
  // 场景完成漏斗四步（2026-12-21）：选工具 / 看对比或平替，口径见 core 契约同段注释
  "scene_tool_select", "scene_compare_view",
  // AI 找站漏斗（2026-12-16 战略轮次9）：ai_find_query=分母，分子 click+source=ai_find
  "ai_find_query",
] as const;

/** outcome 词表（有界）：与 core 契约 EVENT_OUTCOMES 逐字一致（parity 守卫钉死） */
export const EVENT_OUTCOMES = [
  "success", "failed", "conflict", "empty", "deleted", "absent", "no_identity",
] as const;

export type TelemetryEventKind = (typeof EVENT_KINDS)[number];
export type TelemetryEventOutcome = (typeof EVENT_OUTCOMES)[number];
