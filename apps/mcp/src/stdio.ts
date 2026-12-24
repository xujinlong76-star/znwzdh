#!/usr/bin/env node
/**
 * MCP stdio 传输。
 *
 * 用于本地 AI 客户端（Claude Desktop、Cursor、DeepSeek 等）直接拉起，
 * 例如配置：
 *
 *   {
 *     "mcpServers": {
 *       "navhub": {
 *         "command": "node",
 *         "args": ["--experimental-strip-types", "apps/mcp/src/stdio.ts"],
 *         "env": { "NAVHUB_MODE": "lite", "NAVHUB_SQLITE_PATH": "./data/navhub.db",
 *                  "NAVHUB_MCP_SCOPES": "read" }
 *       }
 *     }
 *   }
 *
 * ⚠️ 最小权限（2026-11-06 深扫 P2-12）：stdio 虽无网络监听，但「被诱导粘贴一段
 * 恶意 mcpServers 配置」正是它的主要攻击面——客户端配置文件由用户/第三方内容
 * 决定，不等于用户本人显式授权写操作。默认只给 read；需要 create_site /
 * update_site 等写工具时由运维显式设置 NAVHUB_MCP_SCOPES=read,write。
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createContext } from "@navhub/api";
import { loadConfig } from "@navhub/api";
import { scopeSatisfies } from "@navhub/api";
import { TOOL_DEFS, type McpScope, type ToolContext } from "@navhub/mcp";
import { createMcpServer } from "@navhub/mcp/mcp-server";

// 从环境变量拼 ToolContext：scopes 默认 read，层级鉴权 admin ⊇ write ⊇ read。
function makeContext(): ToolContext {
  const names = (process.env.NAVHUB_MCP_SCOPES ?? "read").split(",").map((s) => s.trim()) as McpScope[];
  const scopes = [...new Set<McpScope>(names)];
  return {
    actor: process.env.NAVHUB_MCP_ACTOR ?? "mcp:stdio",
    scopes,
    // 层级鉴权：admin ⊇ write ⊇ read（与 apps/api/src/auth.ts 的 scopeSatisfies 同语义）
    has: (s) => scopeSatisfies(scopes, s),
  };
}

// MCP stdio 启动入口：装配上下文后接上 stdio 传输，等客户端拉起。
async function main() {
  const config = loadConfig();
  const ctx = await createContext(config);
  const server = createMcpServer(ctx, makeContext());

  await server.connect(new StdioServerTransport());

  // 优雅关闭（§6.3）：客户端发 SIGTERM 时先关 MCP 服务（传输随之关闭、
  // 在途工具调用由 SDK 等待落账），再关上下文退出，不留半截写。
  let shuttingDown = false;
  const onSignal = (signal: string) => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error("[navhub-mcp] 收到 " + signal + "，开始优雅关闭");
    void server
      .close()
      .then(() => ctx.close())
      .then(() => process.exit(0))
      .catch((err) => {
        console.error("[navhub-mcp] 优雅关闭失败：", err);
        process.exit(1);
      });
  };
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
}

main().catch((err) => {
  console.error("[navhub-mcp] 启动失败：", err);
  process.exit(1);
});
