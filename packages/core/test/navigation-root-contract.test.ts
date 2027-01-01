import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NAVIGATION_ROOT_CONTRACT_VERSION,
  navigationEntryDedupeKey,
  validateNavigationRootContract,
  type NavigationEntryContract,
} from "../src/contracts/navigation-root.ts";

const repoRoot = resolve(__dirname, "..", "..", "..");
const baselinePath = join(repoRoot, "apps", "web-overlay", "src", "navsphere", "content", "navigation.json");

function entry(overrides: Partial<NavigationEntryContract> = {}): NavigationEntryContract {
  return {
    id: "nav-entry-1",
    title: "示例入口",
    href: "https://example.com/",
    ...overrides,
  };
}

function validDocument() {
  return {
    contractVersion: NAVIGATION_ROOT_CONTRACT_VERSION,
    navigationItems: [
      {
        id: "reg-ai-tools",
        title: "AI 工具",
        subCategories: [
          {
            id: "reg-agents-and-automation",
            title: "智能体与自动化",
            parentId: "reg-ai-tools",
            items: [entry()],
          },
        ],
      },
    ],
  };
}

describe("G2a 根分类/入口契约", () => {
  it("固定契约版本并接受一个规范根分类文档", () => {
    expect(NAVIGATION_ROOT_CONTRACT_VERSION).toBe(1);
    expect(validateNavigationRootContract(validDocument())).toEqual([]);
  });

  it("拒绝重复根分类 id、非注册表根 id 和错误子类父级", () => {
    const document = validDocument();
    document.navigationItems.push({
      ...document.navigationItems[0],
      id: "reg-ai-tools",
      subCategories: [{
        ...document.navigationItems[0].subCategories[0],
        id: "reg-not-a-root",
        parentId: "reg-other-root",
      }],
    });
    const codes = validateNavigationRootContract(document).map((issue) => issue.code);
    expect(codes).toEqual(expect.arrayContaining([
      "duplicate-root-id",
      "unknown-subcategory-id",
      "subcategory-parent-mismatch",
    ]));
  });

  it("拒绝同一根分类下重复的子分类 id", () => {
    const document = validDocument();
    document.navigationItems[0].subCategories.push({
      ...document.navigationItems[0].subCategories[0],
      title: "重复子分类",
    });
    const codes = validateNavigationRootContract(document).map((issue) => issue.code);
    expect(codes).toContain("duplicate-subcategory-id");
  });

  it("校验是只读的，不会改写调用方传入的导航文档", () => {
    const document = validDocument();
    const before = JSON.stringify(document);
    validateNavigationRootContract(document);
    expect(JSON.stringify(document)).toBe(before);
  });

  it("只在同一父级列表内按 id 或标题核心去重，不误杀不同父级的同名入口", () => {
    const document = validDocument();
    const root = document.navigationItems[0];
    root.subCategories[0].items = [
      entry({ id: "nav-cline-1", title: "Cline", href: "https://github.com/cline/cline" }),
      entry({ id: "nav-cline-2", title: "Cline 官网", href: "https://cline.bot/" }),
    ];
    root.subCategories.push({
      id: "reg-ai-coding-assistant",
      title: "编程助手",
      parentId: root.id,
      items: [entry({ id: "nav-cline-3", title: "Cline", href: "https://cline.bot/" })],
    });
    const duplicateKeys = validateNavigationRootContract(document)
      .filter((issue) => issue.code === "duplicate-entry-key");
    expect(duplicateKeys).toHaveLength(1);
    expect(duplicateKeys[0].path).toContain("subCategories[0].items[1]");
  });

  it("暴露与现有前端去重口径一致的确定性入口键", () => {
    expect(navigationEntryDedupeKey(entry({ title: "  Cline（官网）  " }))).toBe("t:cline");
    expect(navigationEntryDedupeKey(entry({ title: "", href: "https://Example.com/" }))).toBe("h:https://example.com");
  });

  it("对现有导航快照给出可审计的真实违规清单", () => {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as unknown;
    const issues = validateNavigationRootContract(baseline);
    expect(issues.map((issue) => issue.code)).toEqual([
      "missing-contract-version",
      "duplicate-entry-key",
      "duplicate-entry-key",
    ]);
    expect(issues.slice(1).map((issue) => issue.path)).toEqual([
      "navigationItems[0].subCategories[3].items[23]",
      "navigationItems[11].subCategories[0].items[14]",
    ]);
  });
});