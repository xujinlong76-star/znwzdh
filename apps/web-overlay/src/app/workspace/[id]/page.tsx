import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import HomePage from "../../page";
import { pageShareMetadata } from "@/lib/seo/metadata";

const WORKSPACE_SEO: Record<
  string,
  { title: string; description: string }
> = {
  efficiency: {
    title: "效率创作工作台 · 效率办公与 AI 写作工具导航",
    description:
      "聚焦效率办公、在线协作文档、AI 写作总结、思维导图与知识库工作台，支持免费方案筛选、国内直连检测与平替对比。",
  },
  dev: {
    title: "研发全栈工作台 · 编程开发与云计算工具导航",
    description:
      "聚焦全栈开发、AI 代码助手、API 调试、后端云服务与运维工具，提供直连状态探测、开源平替选型与实操视频指引。",
  },
  design: {
    title: "UI 设计与创意工作台 · AI 绘画与灵感素材导航",
    description:
      "聚焦 UI 设计系统、AI 图像视频生成、Figma/图标素材与品牌灵感库，提供免费商用授权提示与平替方案对比。",
  },
  ai: {
    title: "AI 智能实验室工作台 · 大模型与智能体生态导航",
    description:
      "聚合国内外大模型、AI Agent 框架、MCP 技能生态与零门槛免费替代方案，支持白盒五维平替对比与国内直连筛选。",
  },
};

const STATIC_WORKSPACE_IDS = ["efficiency", "dev", "design", "ai"] as const;

async function WorkspaceGuard({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!STATIC_WORKSPACE_IDS.includes(id as (typeof STATIC_WORKSPACE_IDS)[number])) {
    notFound();
  }
  return <HomePage params={Promise.resolve({ workspace: id })} />;
}

export default function WorkspacePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={null}>
      <WorkspaceGuard params={params} />
    </Suspense>
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const meta = WORKSPACE_SEO[id];
  const title = meta?.title ?? "场景工作台 · 精选分类与效率工具导航";
  const description =
    meta?.description ??
    "按创作、研发、设计与效率场景自动置顶对应分类，支持国内直连筛选、平替对比与实战视频伴学。";
  const canonical = `/workspace/${encodeURIComponent(id)}`;
  return {
    title,
    description,
    alternates: { canonical },
    ...(!meta ? { robots: { index: false, follow: true } } : {}),
    ...(await pageShareMetadata({ title, description, url: canonical })),
  };
}

export function generateStaticParams() {
  return STATIC_WORKSPACE_IDS.map((id) => ({ id }));
}
