/**
 * 金库与 CRDT 同步写操作 REST 响应契约（Wave 2 P1-4）。
 */
import { z } from "zod";

export const VaultSyncWriteResponse = z.object({
  ok: z.literal(true),
  version: z.number().int().nonnegative(),
  updatedAt: z.number(),
});

export const VaultSyncDeleteResponse = z.object({
  ok: z.literal(true),
  deleted: z.boolean(),
});

export const CrdtSyncWriteResponse = z.looseObject({
  ok: z.literal(true),
  operations: z.array(z.unknown()),
  state: z.record(z.string(), z.unknown()),
  mergedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
});
