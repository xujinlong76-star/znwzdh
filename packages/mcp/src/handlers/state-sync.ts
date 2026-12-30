/**
 * 状态同步域工具：CRDT 操作日志合并。
 * （P2P 网格消息交换工具已于 2026-12-11 随无用功能整删 #49 删除。）
 */
import {
  compactOperationLogs,
  mergeOperationLogs,
  reduceOperationsToState,
  type CRDTOperation,
} from "@navhub/core";
import { SyncCrdtOperationsInput, requireScope, type ToolContext } from "../tools.ts";
import { ok, requireOwnerIdentity, type Handler, type HandlerDeps } from "./shared.ts";

export const stateSyncHandlers = {
// 合并客户端 CRDT 操作日志并写云端排版：按令牌归属人落库，版本冲突时重试最多 3 次，冲突不覆盖。
  async sync_crdt_operations(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    // 落库键只认令牌归属人：取自入参时，任何持 write 令牌的身份都能覆盖别人的 crdt:<userId> 行，
    // 而这张表就是云端金库用的 user_vault_sync —— 同令牌本应只能动自己的排版。
    const owner = requireOwnerIdentity(tc);
    const input = SyncCrdtOperationsInput.parse(args ?? {});
    if (input.userId && input.userId !== owner) {
      return ok({
        merged: false,
        rejected: "identity-mismatch",
        error: "只能同步令牌归属人自己的排版：入参 userId 与令牌归属身份不一致。",
        hint: "去掉 userId 参数（服务端按令牌归属人写入），或改用该用户自己的个人令牌。",
      });
    }

    const crdtKey = "crdt:" + owner;
    const expectedVersion = input.expectedVersion;
    const maxRetries = 3;
    let finalOps: CRDTOperation[] = [];
    let reduced = reduceOperationsToState([]);
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const existing = await ctx.repo.getUserVault(crdtKey);
      let serverOps: CRDTOperation[] = [];
      if (existing?.payload) {
        // 存量日志损坏（坏 JSON / operations 非数组）绝不当空日志合流覆盖：
        // 那会无声抹掉存量排版还报 merged 成功。fail-closed 原样保留待恢复。
        let stored: CRDTOperation[] | null = null;
        try {
          const parsed = JSON.parse(existing.payload) as { operations?: unknown };
          if (Array.isArray(parsed.operations)) stored = parsed.operations as CRDTOperation[];
        } catch { /* 落到下方损坏分支 */ }
        if (stored === null) {
          return ok({
            merged: false,
            rejected: "crdt-log-corrupt",
            error: "云端排版日志已损坏，本次未写入以免覆盖存量数据。",
            hint: "原始日志已原样保留；请联系支持恢复，或删除云端日志后重新同步。",
          });
        }
        serverOps = stored;
      }

      const merged = mergeOperationLogs(serverOps, input.operations as CRDTOperation[]);
      finalOps = merged.length > 100 ? compactOperationLogs(merged) : merged;
      reduced = reduceOperationsToState(finalOps);

      const payloadStr = JSON.stringify({
        version: 1,
        operations: finalOps,
        state: reduced,
        updatedAt: Date.now(),
      });

      // 与 apps/api/src/routes/crdt.ts 同口径：条件写进 UPDATE 的 WHERE，而不是先读后写
      const precondition = attempt === 0 && expectedVersion !== undefined ? expectedVersion : existing?.version ?? 0;
      const saved = await ctx.repo.saveUserVaultIfUnchanged(crdtKey, payloadStr, precondition);
      if (saved.ok) {
        await ctx.repo.audit({
          actor: tc.actor,
          actorKind: "mcp",
          action: "crdt.sync",
          target: owner,
          diff: { clientOps: input.operations.length, totalOps: finalOps.length, version: saved.version },
        });
        return ok({
          merged: true,
          owner,
          version: saved.version,
          clientCount: input.operations.length,
          totalCount: finalOps.length,
          state: reduced,
        });
      }
      // 调用方显式声明了它看到的版本：冲突就不重试、更不覆盖，把云端现状原样回给它
      if (attempt === 0 && expectedVersion !== undefined) {
        const latest = await ctx.repo.getUserVault(crdtKey);
        return ok({
          merged: false,
          conflict: true,
          owner,
          currentVersion: latest?.version ?? null,
          error: "云端排版已被其它端推进到新版本，本次未写入。",
          hint: "先读回最新一版再合流；确认以本机日志为准时省略 expectedVersion 重试。",
        });
      }
    }

    // 重试仍撞在同一竞争窗口：如实报冲突。这里绝不退回无条件覆盖 —— 那正是本次修掉的行为。
    const latest = await ctx.repo.getUserVault(crdtKey);
    return ok({
      merged: false,
      conflict: true,
      owner,
      currentVersion: latest?.version ?? null,
      error: "并发写入使版本前置条件反复失败，本次未写入云端排版。",
      hint: "稍后重试，或先从云端拉取最新一版再合流。",
    });
  },

} satisfies Record<string, Handler>;
