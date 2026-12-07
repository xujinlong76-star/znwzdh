/**
 * 管理端 AI 配置与单价写操作 REST 响应契约（Wave 2 P1-4）。
 */
import { z } from "zod";

export const AdminAiConfigMutationResponse = z.object({
  config: z.looseObject({
    source: z.string().optional(),
    configured: z.boolean().optional(),
  }),
});
