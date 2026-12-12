/**
 * 开发者工具域：意图解析。
 * 纯计算（不落库），输入来自 @navhub/core 的算法矩阵。
 * （配色和谐 / 联邦推荐 / 推测规则 / 动态工具合成四个玩具工具已于
 * 2026-12-11 随无用功能整删 #49 删除。）
 */
import {
  parseSpeculativeIntent,
} from "@navhub/core";
import {
  EvaluateDeveloperIntentInput,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { ok, type Handler, type HandlerDeps } from "./shared.ts";

export const developerToolHandlers = {
// 解析开发者意图输入（JWT/Cron/Curl/颜色/时间戳/Base64 等）；无匹配返回提示。
  async evaluate_developer_intent(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = EvaluateDeveloperIntentInput.parse(args ?? {});
    const result = parseSpeculativeIntent(input.input);
    if (!result) {
      return ok({
        matched: false,
        query: input.input,
        message: "未匹配到特定开发者意图语法模式（可尝试输入 JWT、Cron、Curl、颜色、时间戳或 Base64）",
      });
    }
    return ok({ matched: true, ...result });
  },
} satisfies Record<string, Handler>;
