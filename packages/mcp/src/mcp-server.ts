/**
 * MCP Server 工厂（stdio 与 Streamable HTTP 传输共用）。
 *
 * 把「工具清单 + 工具调用」的协议层装配收敛到一处：
 *  - ListTools：按 toolCtx 的 scope 过滤（只读 token 看不到写工具，
 *    避免 AI 客户端列出一堆必然 403 的工具）；inputSchema 由 core 的
 *    zodSchemaToJsonSchema 从 zod 契约生成（与 OpenAPI 文档同源）。
 *  - CallTool：查工具定义 -> 查处理器 -> 调用；异常统一转 isError 结果，
 *    不让单次调用失败炸掉传输连接。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { zodSchemaToJsonSchema } from "@navhub/core";
import type { McpHostContext } from "./host-context.ts";
import { TOOL_DEFS, INSTANCE_WRITE_TOOL_NAMES, type ToolContext } from "./tools.ts";
import { createHandlers } from "./handlers.ts";

/**
 * 创建 MCP Server：按 scope 过滤工具清单，调用时查定义、查处理器、异常转 isError 结果。
 * @param ctx 宿主上下文
 * @param toolCtx 调用身份（决定可见工具集）
 * @returns MCP Server 实例
 */
export function createMcpServer(ctx: McpHostContext, toolCtx: ToolContext): Server {
  const handlers = createHandlers(ctx) as Record<string, (a: unknown, t: ToolContext) => Promise<unknown>>;

  const server = new Server(
    { name: "navhub", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFS.filter((t) => toolCtx.has(t.scope))
      // 个人令牌看不到实例级写工具（P0-4）：列出来只会让 AI 客户端反复撞 403
      .filter((t) => !(toolCtx.ownerIdentity && INSTANCE_WRITE_TOOL_NAMES.has(t.name)))
      .map((t) => ({
      name: t.name,
      description: t.description + (t.mutating ? "（写操作，会修改数据）" : ""),
      inputSchema: zodSchemaToJsonSchema(t.inputSchema),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const def = TOOL_DEFS.find((t) => t.name === req.params.name);
    if (!def) {
      return { content: [{ type: "text", text: "未知工具：" + req.params.name }], isError: true };
    }
    const handler = handlers[def.name];
    if (!handler) {
      return { content: [{ type: "text", text: "工具未实现：" + def.name }], isError: true };
    }
    // P0-4 纵深防御：即使某个处理器漏了 requireInstanceScope，这里也拦住个人令牌
    if (toolCtx.ownerIdentity && INSTANCE_WRITE_TOOL_NAMES.has(def.name)) {
      return {
        content: [{ type: "text", text: "调用失败：个人令牌不能执行实例级写工具（" + def.name + "）" }],
        isError: true,
      };
    }
    try {
      return await handler(req.params.arguments ?? {}, toolCtx) as never;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: "调用失败：" + message }], isError: true };
    }
  });

  return server;
}
