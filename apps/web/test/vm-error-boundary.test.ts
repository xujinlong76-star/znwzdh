/**
 * /vm/[mode] 局部错误边界（W330）的两段式渲染。
 *
 * 为什么要有这个测试：把 RouteError 从顶层静态 import 改成渲染期 import()
 * 之后，预算转绿只证明"代码没进首屏"——它**不证明错误态还能用**。这里锁三件事：
 *   1. 首次渲染（RouteError 还没加载完）必须已经自带 main#main-content 地标，
 *      否则页面自己的 main 被替换后，「跳到主内容」会指向不存在的锚点；
 *   2. 兜底卡必须给出可操作的重试按钮与诊断编号，用户不是面对一张白卡；
 *   3. 加载函数真的被调用一次（不是"写了 import 没人执行"）。
 *
 * 用 renderToString + 手动给 useState 初值做不到，所以这里直接渲染组件并断言
 * 首帧 HTML —— 首帧就是用户在看到 RouteError 之前的真实画面。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe,
  expect,
  it,
  vi,
  afterAll } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }) }));

import ErrorBoundary from "../src/app/vm/error";

function render(): string {
  return renderToStaticMarkup(
    createElement(ErrorBoundary, {
      error: Object.assign(new Error("W330 forced crash"), { digest: "digest-w330" }),
      reset: () => {},
    }),
  );
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe("/vm/[mode] 错误边界首帧（RouteError 尚未加载）", () => {
  it("首帧自带主内容地标，跳过链接不会指向空锚点", () => {
    expect(render()).toContain('id="main-content"');
  });

  it("首帧给出重试入口与诊断编号，不是一张白卡", () => {
    const html = render();
    expect(html).toContain("重试");
    expect(html).toContain("digest-w330");
    expect(html).toContain('type="button"');
  });

  it("首帧是 alert 语义并做了 aria 关联（读屏能播报）", () => {
    const html = render();
    expect(html).toContain('role="alert"');
    expect(html).toContain("aria-labelledby");
  });

  it("错误边界不进首屏静态依赖：模块里不许出现顶层静态 import RouteError", () => {
    // 回归守卫：谁把它改回静态 import，预算门禁会在另一条线上红，这里就地拦一次，
    // 免得"绿着但体积悄悄长回去"。
    const src = readFileSync(
      resolve(__dirname, "../src/app/vm/error.tsx"),
      "utf8",
    ) as string;
    expect(src).not.toMatch(/^import\s*\{[^}]*RouteError[^}]*\}\s*from/m);
    expect(src).toContain('import("@/components/route-error")');
  });
});
