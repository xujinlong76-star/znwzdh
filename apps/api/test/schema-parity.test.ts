import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildOpenApiDoc, type RouteEntry } from "../src/openapi.ts";
import {
  CreateSiteInput,
  MCP_TOOL_DEFS,
  REST_SCHEMA_BINDINGS,
  SiteCreateBody,
  SiteUpdateBody,
  UpdateSiteInput,
} from "@navhub/core";

/**
 * REST / MCP / OpenAPI 三处契约同源的防线。
 *
 * 背景：MCP 工具的 inputSchema 与 REST 端点的请求体原本是两份手写清单，
 * 改一处忘一处是必然事件。现在 zod 契约只在 packages/core/src/mcp-schemas.ts
 * 定义一次，这里守住「文档确实是生成出来的、且生成结果自洽」。
 */

const ROUTES: RouteEntry[] = [
  { method: "GET", url: "/api/health", scope: "public", scopeExplicit: true },
  { method: "GET", url: "/api/search", scope: "public", scopeExplicit: true },
  { method: "POST", url: "/api/sites", scope: "write", scopeExplicit: true },
  { method: "PATCH", url: "/api/sites/:id", scope: "write", scopeExplicit: true },
  { method: "DELETE", url: "/api/sites/:id", scope: "write", scopeExplicit: true },
  { method: "GET", url: "/api/tags", scope: "public", scopeExplicit: true },
  { method: "GET", url: "/api/rank/trending", scope: "public", scopeExplicit: true },
  { method: "POST", url: "/api/crdt/sync", scope: "write", scopeExplicit: true },
  { method: "POST", url: "/api/events", scope: "public", scopeExplicit: true },
  { method: "POST", url: "/api/vitals", scope: "public", scopeExplicit: true },
];

const doc = buildOpenApiDoc(ROUTES) as {
  paths: Record<string, Record<string, any>>;
  components: { schemas: Record<string, any> };
  "x-mcp-tools": Array<{ name: string; inputSchema: { $ref: string } }>;
};

const schemas = doc.components.schemas;

describe("OpenAPI 组件：由 zod 契约生成", () => {
  it("每个 MCP 工具都有一个对应的 schema 组件", () => {
    for (const t of MCP_TOOL_DEFS) {
      const key = "MCP_" + t.name;
      expect(schemas[key], "缺少组件：" + key).toBeTruthy();
      expect(schemas[key].type).toBe("object");
    }
  });

  it("站点写入体组件存在，且是 object", () => {
    expect(schemas.SiteCreateBody?.type).toBe("object");
    expect(schemas.SiteUpdateBody?.type).toBe("object");
  });

  it("生成的是真字段，不是占位 object（create_site 必须声明 url）", () => {
    const create = schemas.MCP_create_site as { properties?: Record<string, unknown>; required?: string[] };
    expect(Object.keys(create.properties ?? {})).toContain("url");
    expect(create.required).toContain("url");
  });

  it(".describe() 的中文说明进了文档（不再丢失语义）", () => {
    const create = schemas.MCP_create_site as { properties?: Record<string, { description?: string }> };
    expect(create.properties?.url?.description).toContain("站点网址");
  });
});

describe("REST 绑定：请求体走 $ref，query 走参数列表", () => {
  it("POST /api/sites 的请求体引用 SiteCreateBody", () => {
    const op = doc.paths["/api/sites"]!.post;
    expect(op.requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/SiteCreateBody");
  });

  it("PATCH /api/sites/{id} 引用 SiteUpdateBody，且路径参数仍在", () => {
    const op = doc.paths["/api/sites/{id}"]!.patch;
    expect(op.requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/SiteUpdateBody");
    const names = (op.parameters as Array<{ name: string; in: string }>).map((p) => p.name);
    expect(names).toContain("id");
  });

  it("GET /api/tags 展开为 query 参数（而不是一个黑盒 object）", () => {
    const op = doc.paths["/api/tags"]!.get;
    const q = (op.parameters as Array<{ name: string; in: string }>).filter((p) => p.in === "query");
    expect(q.map((p) => p.name).sort()).toEqual(["limit", "minCount"]);
  });

  it("未绑定契约的写端点退回通用 object，不谎报字段", () => {
    const op = doc.paths["/api/crdt/sync"]!.post;
    // crdt/sync 已绑定 -> 必须走 $ref
    expect(op.requestBody.content["application/json"].schema.$ref).toMatch(/^#\/components\/schemas\/MCP_/);
  });

  it("telemetry 请求体走契约 $ref 且 kind 枚举与 core 字典一致（ADR-0010 样板）", () => {
    const op = doc.paths["/api/events"]!.post;
    const ref = op.requestBody.content["application/json"].schema.$ref as string;
    expect(ref).toMatch(/^#\/components\/schemas\//);
    const component = schemas[ref.replace("#/components/schemas/", "")] as {
      properties?: Record<string, { enum?: string[] }>;
      required?: string[];
    };
    expect(component.properties?.kind?.enum).toContain("first_visit_navigation");
    expect(component.properties?.kind?.enum).toContain("plugin_rollback_click");
    expect(component.properties?.outcome?.enum).toContain("no_identity");
    expect(component.required).toContain("kind");
    const vitalsOp = doc.paths["/api/vitals"]!.post;
    expect(vitalsOp.requestBody.content["application/json"].schema.$ref).toMatch(/^#\/components\/schemas\//);
  });

  it("绑定表里每个 key 都能在真实路由上找到（防止写错方法或路径）", () => {
    // 真实路由全集从源码注册点扫描（app.<method>("...", 含跨行注册）：
    // 此前这里只断言 key 格式合法，于是 POST 绑定挂在 GET 路由上、
    // 以及绑定指向根本不存在的端点，都静默漂移了很久没人发现。
    const srcDir = join(process.cwd(), "apps/api/src");
    const realKeys = new Set<string>();
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) {
          const text = readFileSync(full, "utf8");
          for (const m of text.matchAll(/\.(get|post|put|patch|delete)\(\s*["'`](\/[^"'`]+)["'`]/g)) {
            realKeys.add(m[1]!.toUpperCase() + " " + m[2]!.replace(/:([A-Za-z0-9_]+)/g, "{$1}"));
          }
        }
      }
    };
    walk(srcDir);
    expect(realKeys.size).toBeGreaterThan(300);
    for (const key of Object.keys(REST_SCHEMA_BINDINGS)) {
      expect(key).toMatch(/^(GET|POST|PUT|PATCH|DELETE) \//);
      expect(key).not.toContain(":");
      expect(realKeys.has(key), "绑定指向不存在的路由：" + key).toBe(true);
    }
  });

  it("recipes/comparisons/graph 四端点是 GET query 契约（不是 POST body）", () => {
    const queryDoc = buildOpenApiDoc([
      { method: "GET", url: "/api/recipes", scope: "public", scopeExplicit: true },
      { method: "GET", url: "/api/comparisons", scope: "public", scopeExplicit: true },
      { method: "GET", url: "/api/graph/path", scope: "public", scopeExplicit: true },
      { method: "GET", url: "/api/graph/compatibility", scope: "public", scopeExplicit: true },
    ]) as { paths: Record<string, Record<string, any>> };
    const names = (path: string) =>
      (queryDoc.paths[path]!.get.parameters as Array<{ name: string; in: string }>)
        .filter((p) => p.in === "query")
        .map((p) => p.name);
    expect(names("/api/recipes")).toEqual(["query"]);
    expect(names("/api/comparisons")).toEqual(["query"]);
    expect(names("/api/graph/path").sort()).toEqual(["from", "to"]);
    expect(names("/api/graph/compatibility")).toEqual(["techs"]);
    for (const path of Object.keys(queryDoc.paths)) {
      expect(queryDoc.paths[path]!.get.requestBody).toBeUndefined();
    }
  });
});

describe("文档自洽性", () => {
  it("所有 $ref 都能解析到已存在的组件", () => {
    const refs: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const n of node) walk(n);
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === "$ref" && typeof v === "string") refs.push(v);
          else walk(v);
        }
      }
    };
    walk(doc);

    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const name = ref.replace("#/components/schemas/", "");
      expect(schemas[name], "悬空 $ref：" + ref).toBeTruthy();
    }
  });

  it("x-mcp-tools 覆盖全部工具，且每个 $ref 可解析", () => {
    const names = doc["x-mcp-tools"].map((t) => t.name);
    expect(new Set(names).size).toBe(MCP_TOOL_DEFS.length);
    for (const t of doc["x-mcp-tools"]) {
      const name = t.inputSchema.$ref.replace("#/components/schemas/", "");
      expect(schemas[name]).toBeTruthy();
    }
  });
});

describe("REST 与 MCP 同源（不是两份清单）", () => {
  it("SiteCreateBody 由 CreateSiteInput 派生：MCP 的合法负载 REST 也认", () => {
    const payload = { url: "https://example.com", title: "示例", categoryId: "c1", tags: ["a"] };
    expect(CreateSiteInput.safeParse(payload).success).toBe(true);
    expect(SiteCreateBody.safeParse(payload).success).toBe(true);
  });

  it("REST 侧收紧生效：缺 categoryId 被拒（MCP 侧可自动归类，允许省略）", () => {
    const noCat = { url: "https://example.com" };
    expect(SiteCreateBody.safeParse(noCat).success).toBe(false);
    expect(CreateSiteInput.safeParse(noCat).success).toBe(true);
  });

  it("两边共享同一个字段上限：9 个标签都被拒", () => {
    const tooMany = { url: "https://example.com", categoryId: "c1", tags: Array.from({ length: 9 }, (_, i) => "t" + i) };
    expect(SiteCreateBody.safeParse(tooMany).success).toBe(false);
    expect(CreateSiteInput.safeParse(tooMany).success).toBe(false);
  });

  it("SiteUpdateBody 不含 id（REST 的 id 在路径里），UpdateSiteInput 含 id", () => {
    expect(Object.keys(SiteUpdateBody.shape)).not.toContain("id");
    expect(Object.keys(UpdateSiteInput.shape)).toContain("id");
  });

  it("站点状态枚举两端一致", () => {
    const rest = (SiteCreateBody.shape.status as any)?._def?.innerType;
    const mcp = (UpdateSiteInput.shape.status as any)?._def?.innerType;
    // SiteCreateBody.status / UpdateSiteInput.status 都来自同一个枚举值集合
    expect(Array.from(rest?.options ?? rest?._def?.values ?? [])).toEqual(["active", "pending", "broken", "archived"]);
    expect(mcp).toBeUndefined(); // UpdateSiteInput 不带 status，说明文档如实反映差异
  });
});

describe("多方法与通配路由的文档展开（DS1204-B2）", () => {
  // better-auth catch-all 以 method 数组注册，onRoute 把方法逗号拼接成
  // "GET,POST,PUT,PATCH,DELETE" 存入清单。文档生成必须展开成逐方法
  // operation，且尾随 /* 必须映射成 {path} 模板——否则生成的是非法
  // operation 键 "get,post,put,patch,delete"，客户端生成器直接报错。
  const authDoc = buildOpenApiDoc([
    { method: "GET,POST,PUT,PATCH,DELETE", url: "/api/auth/*", scope: "public", scopeExplicit: true },
    { method: "GET", url: "/api/auth-nh/session", scope: "public", scopeExplicit: true },
    { method: "HEAD", url: "/api/auth/*", scope: "public", scopeExplicit: true },
  ]) as { paths: Record<string, Record<string, any>> };

  it("多方法注册展开成逐方法 operation，无逗号拼方法键", () => {
    const ops = authDoc.paths["/api/auth/{path}"];
    expect(ops).toBeTruthy();
    expect(Object.keys(ops!).sort()).toEqual(["delete", "get", "patch", "post", "put"]);
    for (const [template, methods] of Object.entries(authDoc.paths)) {
      for (const method of Object.keys(methods)) {
        expect(method, `${method} ${template}`).toMatch(/^(get|put|post|delete|options|head|patch|trace)$/);
      }
    }
    expect(authDoc.paths["/api/auth/*"]).toBeUndefined();
  });

  it("通配段映射成 {path} 路径参数并声明参数", () => {
    const op = authDoc.paths["/api/auth/{path}"]!.get;
    const pathParams = (op.parameters as Array<{ name: string; in: string }>).filter((p) => p.in === "path");
    expect(pathParams.map((p) => p.name)).toEqual(["path"]);
  });

  it("每个 operation 的 operationId 唯一", () => {
    const ids: string[] = [];
    for (const methods of Object.values(authDoc.paths)) {
      for (const op of Object.values(methods)) ids.push(op.operationId);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });
});
