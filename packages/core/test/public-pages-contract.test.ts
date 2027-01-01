import { describe, expect, it } from "vitest";
import { RESPONSE_SCHEMA_BINDINGS } from "../src/rest-responses.ts";

describe("公开导航页写回执", () => {
  const page = {
    id: "page-id", slug: "tools", title: "常用工具", description: "工具集", folderId: "folder-id",
    status: "published", createdAt: 100, updatedAt: 200,
  };

  it("创建要求独立的 /pub/ 链接，公开投影不能包含仓储的 owner 身份", () => {
    const schema = RESPONSE_SCHEMA_BINDINGS["POST /api/public-pages"]!.schema!;
    const receipt = { page, url: "/pub/tools" };
    expect(schema.safeParse(receipt).success).toBe(true);
    expect(schema.safeParse({ page }).success).toBe(false);
    expect(schema.safeParse({ page, url: "https://other.test/" }).success).toBe(false);
    expect(schema.safeParse({ ...receipt, page: { ...page, ownerIdentity: "private" } }).success).toBe(false);
  });

  it("改状态只允许已发布或已下线，两个可空字段仍必须出现", () => {
    const schema = RESPONSE_SCHEMA_BINDINGS["PATCH /api/public-pages/{slug}"]!.schema!;
    expect(schema.safeParse({ page }).success).toBe(true);
    expect(schema.safeParse({ page: { ...page, status: "unpublished", description: null, folderId: null } }).success).toBe(true);
    expect(schema.safeParse({ page: { ...page, status: "draft" } }).success).toBe(false);
    expect(schema.safeParse({ page: { ...page, description: undefined } }).success).toBe(false);
    expect(schema.safeParse({ page: { ...page, folderId: undefined } }).success).toBe(false);
  });

  it("删除成功必须是字面量 true", () => {
    const schema = RESPONSE_SCHEMA_BINDINGS["DELETE /api/public-pages/{slug}"]!.schema!;
    expect(schema.safeParse({ ok: true }).success).toBe(true);
    expect(schema.safeParse({ ok: false }).success).toBe(false);
  });
});
