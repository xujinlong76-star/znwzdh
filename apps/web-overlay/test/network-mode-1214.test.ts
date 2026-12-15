/**
 * 全局网络访问模式（全部站点 ⇄ 仅国内直连）与三层防误杀引擎测试（2026-12-14）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isProxyRequiredSite } from "../src/lib/network-mode";
import { DECISION_FILTER_OPTIONS } from "../src/lib/site-decision-badges";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8").replace(/\r\n/g, "\n");
}

describe("三层防误杀判定引擎 isProxyRequiredSite", () => {
  it("L1 强白名单：绝不误杀国内政企/券商/403反爬/开源代码托管站点", () => {
    const safeDomesticOrOpen = [
      { id: "1", title: "肯德基中国", href: "https://www.kfc.com.cn", description: "快餐官网" },
      { id: "2", title: "国信证券", href: "https://www.guosen.com.cn", description: "券商服务" },
      { id: "3", title: "墨墨背单词", href: "https://www.maimemo.com", description: "英语背单词" },
      { id: "4", title: "DeepSeek", href: "https://www.deepseek.com", description: "国产开源大模型" },
      { id: "5", title: "Pixabay", href: "https://pixabay.com/", description: "免费图库" },
      { id: "6", title: "Namecheap", href: "https://namecheap.com/", description: "域名注册商" },
      { id: "7", title: "OpenHands", href: "https://github.com/All-Hands-AI/OpenHands", description: "开源 AI Agent" },
    ];
    for (const s of safeDomesticOrOpen) {
      expect(isProxyRequiredSite(s), `${s.title} 不应被误判为需海外网络`).toBe(false);
    }
  });

  it("L2 精准拦截：确定需海外网络的主流站点、显式文案与本机标记准确识别", () => {
    const proxySites = [
      { id: "p1", title: "ChatGPT", href: "https://chatgpt.com", description: "OpenAI 对话" },
      { id: "p2", title: "Claude", href: "https://claude.ai", description: "Anthropic 模型" },
      { id: "p3", title: "Gemini", href: "https://gemini.google.com/app", description: "Google AI" },
      { id: "p4", title: "Midjourney", href: "https://www.midjourney.com", description: "AI 绘画" },
      { id: "p5", title: "Perplexity", href: "https://www.perplexity.ai", description: "AI 搜索" },
      { id: "p6", title: "Hugging Face", href: "https://huggingface.co", description: "模型社区" },
      { id: "p7", title: "YouTube", href: "https://www.youtube.com", description: "视频平台" },
      { id: "p8", title: "某海外工具", href: "https://example-overseas.io", description: "需海外网络访问的专业工具" },
    ];
    for (const s of proxySites) {
      expect(isProxyRequiredSite(s), `${s.title} 应识别为需海外网络`).toBe(true);
    }

    // 用户本机标记「国内打不开」立即生效
    const blocked = new Set(["custom-site-42"]);
    expect(
      isProxyRequiredSite(
        { id: "custom-site-42", title: "CustomTool", href: "https://custom.io", description: "工具" },
        blocked,
      ),
    ).toBe(true);
  });
});

describe("全局网络模式开关与全站联动守卫", () => {
  it("顶栏与移动端胶囊行统一使用极简「筛选 ▾」下拉（不占独立横条，DECISION_FILTER_OPTIONS 不重复国内直连）", () => {
    expect(DECISION_FILTER_OPTIONS.some((o) => o.key === "cnDirect")).toBe(false);
    const toolbar = overlaySource("src/components/navigation-toolbar.tsx");
    expect(toolbar).toContain("<HomeFilterDropdown");
    expect(toolbar).toContain("hidden md:inline-flex");
    const capsule = overlaySource("src/components/home-capsule-row.tsx");
    expect(capsule).toContain("<HomeFilterDropdown");
    const dropdown = overlaySource("src/components/home-filter-dropdown.tsx");
    expect(dropdown).toContain('data-testid="network-mode-toggle"');
  });

  it("分类区块、Spotlight 搜索与速览弹窗均已接入直连过滤与平替自救", () => {
    const sec = overlaySource("src/components/navigation-category-section.tsx");
    expect(sec).toContain('data-testid="category-proxy-hidden-notice"');
    expect(sec).toContain("isProxyRequiredSite");

    // main 拆分架构：壳 + 控制器 + 呈现层合并读取（断言语义不变）
    const spotlight = ["src/components/search/spotlight-modal.tsx","src/hooks/use-spotlight-controller.ts","src/components/search/spotlight-presentation.tsx"].map((rel) => overlaySource(rel)).join("\n");
    expect(spotlight).toContain('data-testid="spotlight-proxy-hidden-rescue"');
    expect(spotlight).toContain("查看国内直连平替");

    const peek = overlaySource("src/components/site-peek-dialog.tsx");
    expect(peek).toContain("markSiteUserBlocked");
    expect(peek).toContain("已按「仅国内直连」隐藏");
  });
});
