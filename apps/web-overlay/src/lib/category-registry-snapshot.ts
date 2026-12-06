/**
 * 类目权威树快照（生成文件，勿手改）。
 *
 * 生成：node scripts/generate-category-registry-snapshot.mjs
 * 来源：@navhub/core 的 CATEGORY_REGISTRY（扁平表，根 + 叶）。
 * 只含 web 运行时需要的字段（slug/titleEn/icon/sort/legacyTitles）。
 *
 * 为什么快照而不是直接 import @navhub/core：web 生产镜像只含 overlay、
 * 不含 packages/core（Dockerfile.web 只拷 packages/core/package.json，
 * 其 exports 指向的 ./src/index.ts 在镜像里不存在）。运行时 import
 * @navhub/core 会让 docker build 在 Turbopack 阶段报
 * "Module not found: Can't resolve '@navhub/core'"（2026-11-30 实测）。
 * 本仓既有口径：ssrf-guard 的"数值副本"、category-url 的"重复一份"。
 * 漂移守卫：test/category-registry-snapshot.test.ts 逐项核对快照与 core 一致。
 */
export interface RegistrySnapshotEntry {
  slug: string;
  titleEn: string;
  icon: string | null;
  sort: number;
  legacyTitles: string[];
}

/** 扁平表（根 + 叶，与 CATEGORY_REGISTRY 同序）。 */
export const CATEGORY_REGISTRY_SNAPSHOT: readonly RegistrySnapshotEntry[] = [
  {
    "slug": "ai-tools",
    "titleEn": "AI Tools",
    "icon": "sparkles",
    "sort": 1,
    "legacyTitles": []
  },
  {
    "slug": "agents-and-automation",
    "titleEn": "Agents & Automation",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "智能体与自动化"
    ]
  },
  {
    "slug": "mcp-ecosystem",
    "titleEn": "MCP Ecosystem",
    "icon": null,
    "sort": 2,
    "legacyTitles": []
  },
  {
    "slug": "ai-writing-office",
    "titleEn": "AI Writing & Office",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "AI 写作与办公",
      "AI 创作与智能工具",
      "AI 营销与内容生成"
    ]
  },
  {
    "slug": "ai-ppt",
    "titleEn": "AI PPT",
    "icon": null,
    "sort": 4,
    "legacyTitles": []
  },
  {
    "slug": "ai-video-generation",
    "titleEn": "AI Video Generation",
    "icon": null,
    "sort": 5,
    "legacyTitles": []
  },
  {
    "slug": "ai-coding-assistant",
    "titleEn": "AI Coding Assistant",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "AI 编程助手",
      "AI 编码助手与 Prompt 工具"
    ]
  },
  {
    "slug": "ai-image-editing",
    "titleEn": "AI Image Editing",
    "icon": null,
    "sort": 7,
    "legacyTitles": []
  },
  {
    "slug": "ai-image-generation",
    "titleEn": "AI Image Generation",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "AI 图像与视频",
      "AI 设计工具"
    ]
  },
  {
    "slug": "models-and-datasets",
    "titleEn": "Models & Datasets",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "模型与数据集社区",
      "AI 数据标注与数据集服务"
    ]
  },
  {
    "slug": "chat-assistants",
    "titleEn": "Chat Assistants",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "大模型对话助手"
    ]
  },
  {
    "slug": "ai-audio-voice",
    "titleEn": "AI Audio & Voice",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "AI 音频与语音",
      "语音克隆与变声"
    ]
  },
  {
    "slug": "ai-search-knowledge",
    "titleEn": "AI Search & Knowledge",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "AI 搜索与知识"
    ]
  },
  {
    "slug": "ai-eval-and-learning",
    "titleEn": "AI Evals & Learning",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "评测与基准榜单",
      "论文资讯与学习",
      "AI 教育与企业落地",
      "AI 产品评测与导航站"
    ]
  },
  {
    "slug": "ai-video-editing",
    "titleEn": "AI Video Editing",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "AI 视频剪辑与编辑"
    ]
  },
  {
    "slug": "ai-music-generation",
    "titleEn": "AI Music Generation",
    "icon": null,
    "sort": 15,
    "legacyTitles": []
  },
  {
    "slug": "prompt-engineering",
    "titleEn": "Prompt Engineering",
    "icon": null,
    "sort": 16,
    "legacyTitles": [
      "提示词工程",
      "提示词与资源"
    ]
  },
  {
    "slug": "model-training-and-finetuning",
    "titleEn": "Model Training & Finetuning",
    "icon": null,
    "sort": 17,
    "legacyTitles": [
      "模型微调与训练平台"
    ]
  },
  {
    "slug": "ai-drama-creation",
    "titleEn": "AI Drama Creation",
    "icon": null,
    "sort": 18,
    "legacyTitles": [
      "AI 短剧与漫剧创作"
    ]
  },
  {
    "slug": "vector-db-and-rag",
    "titleEn": "Vector DB & RAG",
    "icon": null,
    "sort": 19,
    "legacyTitles": [
      "向量库与 RAG 应用"
    ]
  },
  {
    "slug": "ai-hardware-and-embodied",
    "titleEn": "AI Hardware & Embodied AI",
    "icon": null,
    "sort": 20,
    "legacyTitles": [
      "具身智能与硬件",
      "具身智能与机器人",
      "embodied-ai-and-robotics"
    ]
  },
  {
    "slug": "backend-and-cloud",
    "titleEn": "Backend & Cloud",
    "icon": "cloud",
    "sort": 2,
    "legacyTitles": []
  },
  {
    "slug": "cloud-and-iac",
    "titleEn": "Cloud Platforms & Deployment",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "IaC 与云厂商"
    ]
  },
  {
    "slug": "containers-and-orchestration",
    "titleEn": "Containers & Orchestration",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "容器与编排"
    ]
  },
  {
    "slug": "backend-frameworks",
    "titleEn": "Backend Frameworks",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "后端框架"
    ]
  },
  {
    "slug": "databases-and-storage",
    "titleEn": "Databases & Storage",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "数据库与存储"
    ]
  },
  {
    "slug": "languages-and-runtimes",
    "titleEn": "Languages & Runtimes",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "语言与运行时"
    ]
  },
  {
    "slug": "inference-and-deployment",
    "titleEn": "Inference & Edge Frameworks",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "推理部署与端侧框架",
      "AI 硬件与本地推理"
    ]
  },
  {
    "slug": "messaging-and-streaming",
    "titleEn": "Messaging & Streaming",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "消息队列与流处理"
    ]
  },
  {
    "slug": "api-design-and-governance",
    "titleEn": "API Design & Governance",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "API 设计与治理"
    ]
  },
  {
    "slug": "serverless-and-events",
    "titleEn": "Serverless & Events",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "事件驱动与 Serverless"
    ]
  },
  {
    "slug": "database-operations",
    "titleEn": "Database Operations",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "数据库运维与迁移工具"
    ]
  },
  {
    "slug": "caching-and-search",
    "titleEn": "Caching & Search",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "缓存与搜索中间件"
    ]
  },
  {
    "slug": "distributed-and-ratelimit",
    "titleEn": "Distributed & Rate Limiting",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "分布式协调与限流",
      "架构学习与社区"
    ]
  },
  {
    "slug": "xinchuang-and-private-cloud",
    "titleEn": "Domestic Stack & Private Cloud",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "国产化信创与私有云"
    ]
  },
  {
    "slug": "developer-resources",
    "titleEn": "Developer Resources",
    "icon": "laptop",
    "sort": 3,
    "legacyTitles": []
  },
  {
    "slug": "code-hosting",
    "titleEn": "Code Hosting",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "代码托管与协作",
      "开源社区与代码搜索"
    ]
  },
  {
    "slug": "algorithm-interviews",
    "titleEn": "Algorithms & Contests",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "算法与面试",
      "算法面试"
    ]
  },
  {
    "slug": "official-docs",
    "titleEn": "Official Docs",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "官方文档与手册",
      "规范文档与标准"
    ]
  },
  {
    "slug": "qa-communities",
    "titleEn": "Q&A Communities",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "问答与知识社区",
      "社区资讯与学习",
      "学习社区与问答",
      "知识问答与百科"
    ]
  },
  {
    "slug": "learning-paths",
    "titleEn": "Learning Paths",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "学习路线与课程"
    ]
  },
  {
    "slug": "code-review",
    "titleEn": "Code Review",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "代码评审与静态分析"
    ]
  },
  {
    "slug": "playgrounds",
    "titleEn": "Online Playgrounds",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "在线 IDE 与演练",
      "调试与开发工具"
    ]
  },
  {
    "slug": "coding-utilities",
    "titleEn": "Coding Utilities",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "编码小工具",
      "程序员工具与 IDE",
      "开源自托管与替代方案",
      "工具查询"
    ]
  },
  {
    "slug": "api-inspection",
    "titleEn": "API Inspection",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "接口与网络调试"
    ]
  },
  {
    "slug": "cheatsheets",
    "titleEn": "Cheatsheets",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "命令行与速查表"
    ]
  },
  {
    "slug": "frontend-development",
    "titleEn": "Frontend Development",
    "icon": "code",
    "sort": 4,
    "legacyTitles": []
  },
  {
    "slug": "build-and-tooling",
    "titleEn": "Build & Tooling",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "构建工具与工程化"
    ]
  },
  {
    "slug": "components-and-ui",
    "titleEn": "Components & UI Kits",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "组件库与 UI 体系"
    ]
  },
  {
    "slug": "core-frameworks",
    "titleEn": "Core Frameworks",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "核心框架与元框架"
    ]
  },
  {
    "slug": "css-and-styling",
    "titleEn": "CSS & Styling",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "CSS 与样式方案"
    ]
  },
  {
    "slug": "frontend-testing",
    "titleEn": "Frontend Testing",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "测试与质量保障"
    ]
  },
  {
    "slug": "state-and-data-flow",
    "titleEn": "State & Data Flow",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "状态管理与数据流"
    ]
  },
  {
    "slug": "performance-tuning",
    "titleEn": "Performance Tuning",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "性能与体验优化"
    ]
  },
  {
    "slug": "motion-and-interaction",
    "titleEn": "Motion & Interaction",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "动效与交互",
      "动效与交互设计规范"
    ]
  },
  {
    "slug": "fullstack-and-server",
    "titleEn": "Fullstack & Server",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "Node 全栈与服务端方案"
    ]
  },
  {
    "slug": "wasm-and-rust",
    "titleEn": "WASM & Rust",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "WebAssembly 与 Rust 前端"
    ]
  },
  {
    "slug": "low-code-builder",
    "titleEn": "Low-Code Builder",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "低代码与可视化搭建"
    ]
  },
  {
    "slug": "cross-platform-desktop",
    "titleEn": "Cross-Platform & Desktop",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "跨端与桌面端框架"
    ]
  },
  {
    "slug": "browser-and-pwa",
    "titleEn": "Browser & PWA",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "浏览器扩展与 PWA"
    ]
  },
  {
    "slug": "i18n-and-a11y",
    "titleEn": "I18n & Accessibility",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "国际化与无障碍"
    ]
  },
  {
    "slug": "design-and-creative",
    "titleEn": "Design & Creative",
    "icon": "palette",
    "sort": 5,
    "legacyTitles": []
  },
  {
    "slug": "online-design-tools",
    "titleEn": "Online Design Tools",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "在线设计与图片工具"
    ]
  },
  {
    "slug": "icons-and-typefaces",
    "titleEn": "Icons & Typefaces",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "图标与插画素材",
      "图标字体与素材",
      "字体与排版"
    ]
  },
  {
    "slug": "prototyping-and-collab",
    "titleEn": "Prototyping & Collab",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "原型与协作工具",
      "设计交付与联调"
    ]
  },
  {
    "slug": "color-palettes",
    "titleEn": "Color Palettes",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "配色与色板工具"
    ]
  },
  {
    "slug": "inspiration-and-showcase",
    "titleEn": "Inspiration & Showcase",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "灵感社区与作品集",
      "设计求职与作品集平台",
      "在线设计",
      "在线工具合集"
    ]
  },
  {
    "slug": "ui-assets",
    "titleEn": "UI Assets",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "UI 资源与组件素材"
    ]
  },
  {
    "slug": "stock-media",
    "titleEn": "Stock Media",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "图片与视频素材库"
    ]
  },
  {
    "slug": "three-d-and-ar",
    "titleEn": "3D & AR Design",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "3D 与动效设计",
      "3D 与 AR/VR 设计"
    ]
  },
  {
    "slug": "professional-design-software",
    "titleEn": "Professional Design Software",
    "icon": null,
    "sort": 9,
    "legacyTitles": []
  },
  {
    "slug": "design-systems",
    "titleEn": "Design Systems",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "设计系统与规范",
      "开源设计系统与组件库",
      "印刷与排版规范"
    ]
  },
  {
    "slug": "brand-and-identity",
    "titleEn": "Brand & Identity",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "品牌与 VI 规范",
      "品牌与设计素材"
    ]
  },
  {
    "slug": "design-blogs",
    "titleEn": "Design Blogs & Cases",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "网页与交互评审",
      "设计资讯与学习",
      "设计团队博客与案例库"
    ]
  },
  {
    "slug": "user-research",
    "titleEn": "User Research & Usability",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "用户体验调研方法"
    ]
  },
  {
    "slug": "devops-and-security",
    "titleEn": "DevOps & Security",
    "icon": "shield",
    "sort": 6,
    "legacyTitles": []
  },
  {
    "slug": "gateway-and-traffic",
    "titleEn": "Gateway & Traffic",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "网关与流量治理"
    ]
  },
  {
    "slug": "observability-and-monitoring",
    "titleEn": "Observability & Monitoring",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "可观测性与监控"
    ]
  },
  {
    "slug": "ci-cd-and-releases",
    "titleEn": "CI/CD & Releases",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "CI/CD 与发布"
    ]
  },
  {
    "slug": "app-and-key-security",
    "titleEn": "App & Secret Security",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "安全与密钥管理",
      "供应链与安全合规",
      "安全与合规"
    ]
  },
  {
    "slug": "ai-safety-and-alignment",
    "titleEn": "AI Safety & Alignment",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "AI 安全与对齐研究"
    ]
  },
  {
    "slug": "testing-and-load",
    "titleEn": "Testing & Load",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "测试与性能压测"
    ]
  },
  {
    "slug": "network-and-speedtest",
    "titleEn": "Network & Speedtest",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "网络诊断与测速"
    ]
  },
  {
    "slug": "backup-and-recovery",
    "titleEn": "Backup & Recovery",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "备份与数据恢复"
    ]
  },
  {
    "slug": "passwords-and-privacy",
    "titleEn": "Passwords & Privacy",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "密码与隐私安全"
    ]
  },
  {
    "slug": "sre-and-postmortem",
    "titleEn": "SRE & Postmortem",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "SRE 手册与故障复盘库"
    ]
  },
  {
    "slug": "office-productivity",
    "titleEn": "Office Productivity",
    "icon": "briefcase",
    "sort": 7,
    "legacyTitles": []
  },
  {
    "slug": "online-docs",
    "titleEn": "Online Docs",
    "icon": null,
    "sort": 1,
    "legacyTitles": []
  },
  {
    "slug": "whiteboards-and-diagrams",
    "titleEn": "Whiteboards & Diagrams",
    "icon": null,
    "sort": 2,
    "legacyTitles": []
  },
  {
    "slug": "video-conferencing",
    "titleEn": "Video Conferencing",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "视频会议"
    ]
  },
  {
    "slug": "mindmaps-and-boards",
    "titleEn": "Mind Maps",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "思维导图与白板"
    ]
  },
  {
    "slug": "notes-and-pkb",
    "titleEn": "Notes & Knowledge Bases",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "笔记与个人知识库",
      "知识库与笔记体系",
      "效率笔记与待办"
    ]
  },
  {
    "slug": "screenshots-and-pdf",
    "titleEn": "Screenshots & PDF",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "截图录屏与标注",
      "PDF 与文档转换",
      "扫描与电子签名",
      "PDF 与扫描 OCR",
      "截图录屏与录制"
    ]
  },
  {
    "slug": "cloud-drives-and-transfer",
    "titleEn": "Cloud Drives & Transfer",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "网盘与云存储",
      "文件传输与分享",
      "下载与传输工具",
      "网盘与同步"
    ]
  },
  {
    "slug": "tasks-and-todo",
    "titleEn": "Tasks & To-do",
    "icon": null,
    "sort": 8,
    "legacyTitles": []
  },
  {
    "slug": "project-and-dev-management",
    "titleEn": "Project & Dev Management",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "项目管理与任务",
      "研发管理与敏捷",
      "项目协作与管理"
    ]
  },
  {
    "slug": "instant-messaging",
    "titleEn": "Instant Messaging",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "即时沟通",
      "远程协作与屏幕共享"
    ]
  },
  {
    "slug": "office-suites",
    "titleEn": "Office Suites",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "办公套件与文档"
    ]
  },
  {
    "slug": "crm-and-enterprise-management",
    "titleEn": "CRM & Enterprise Management",
    "icon": null,
    "sort": 12,
    "legacyTitles": []
  },
  {
    "slug": "collaborative-docs",
    "titleEn": "Collaborative Docs",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "在线文档与协作",
      "协作与效率工具"
    ]
  },
  {
    "slug": "job-hunting",
    "titleEn": "Job Hunting",
    "icon": null,
    "sort": 14,
    "legacyTitles": []
  },
  {
    "slug": "forms-and-surveys",
    "titleEn": "Forms & Surveys",
    "icon": null,
    "sort": 15,
    "legacyTitles": [
      "表单与问卷"
    ]
  },
  {
    "slug": "calendar-and-tasks",
    "titleEn": "Calendar & Tasks",
    "icon": null,
    "sort": 16,
    "legacyTitles": [
      "日历与日程安排",
      "待办与专注",
      "时间管理与专注工具"
    ]
  },
  {
    "slug": "desktop-utilities",
    "titleEn": "Desktop Utilities",
    "icon": null,
    "sort": 17,
    "legacyTitles": [
      "系统工具与驱动",
      "压缩与文件管理",
      "清理优化与硬件检测",
      "输入法与字体",
      "虚拟化与远程桌面",
      "效率启动器与搜索",
      "剪贴板与快捷启动"
    ]
  },
  {
    "slug": "data-and-analytics",
    "titleEn": "Data & Analytics",
    "icon": "database",
    "sort": 8,
    "legacyTitles": []
  },
  {
    "slug": "bi-and-reporting",
    "titleEn": "BI & Reporting",
    "icon": null,
    "sort": 1,
    "legacyTitles": []
  },
  {
    "slug": "data-visualization",
    "titleEn": "Data Visualization",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "数据可视化与图表工具"
    ]
  },
  {
    "slug": "product-analytics",
    "titleEn": "Product Analytics",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "数据分析与埋点",
      "客户数据与 CRM 平台"
    ]
  },
  {
    "slug": "data-collection",
    "titleEn": "Data Collection & Cleaning",
    "icon": null,
    "sort": 4,
    "legacyTitles": []
  },
  {
    "slug": "data-integration-etl",
    "titleEn": "Data Integration & ETL",
    "icon": null,
    "sort": 5,
    "legacyTitles": []
  },
  {
    "slug": "seo-and-growth",
    "titleEn": "SEO & Growth",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "SEO 与关键词工具",
      "A/B 测试与转化优化"
    ]
  },
  {
    "slug": "learning-growth",
    "titleEn": "Learning & Growth",
    "icon": "bookopen",
    "sort": 9,
    "legacyTitles": []
  },
  {
    "slug": "dictionaries-and-translators",
    "titleEn": "Dictionaries & Translators",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "词典与翻译工具"
    ]
  },
  {
    "slug": "online-courses",
    "titleEn": "Online Courses",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "在线课程平台（MOOC）",
      "综合课程平台"
    ]
  },
  {
    "slug": "programming-learning",
    "titleEn": "Programming Learning",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "编程与技术学习",
      "编程与计算机基础",
      "数学与算法",
      "青少年编程与科创"
    ]
  },
  {
    "slug": "exam-prep",
    "titleEn": "Exam Prep",
    "icon": null,
    "sort": 4,
    "legacyTitles": []
  },
  {
    "slug": "digital-libraries",
    "titleEn": "Digital Libraries",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "数字图书馆与开放资源",
      "阅读与知识管理",
      "百科与图书"
    ]
  },
  {
    "slug": "question-banks",
    "titleEn": "Question Banks",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "在线题库与智能刷题"
    ]
  },
  {
    "slug": "k12-and-enrollment",
    "titleEn": "K12 & Enrollment",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "K12 与升学辅导",
      "教育政策与招考信息",
      "教师教案与备课资源",
      "教育资讯与资源",
      "教育考试"
    ]
  },
  {
    "slug": "higher-education",
    "titleEn": "Higher Education",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "高校官网与学籍查询",
      "考试与学历提升"
    ]
  },
  {
    "slug": "postgrad-and-study-abroad",
    "titleEn": "Postgrad & Study Abroad",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "考研与出国留学",
      "海外学习资源",
      "留学与国际教育",
      "考研考公考编备考"
    ]
  },
  {
    "slug": "certifications",
    "titleEn": "Certifications",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "公务员与职业资格考证",
      "实用技能与证书培训",
      "职业资格与技能证书"
    ]
  },
  {
    "slug": "language-learning",
    "titleEn": "Language Learning",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "语言学习",
      "外语学习"
    ]
  },
  {
    "slug": "open-courses",
    "titleEn": "Open Courses & Methods",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "公开课与名校讲座",
      "学习方法与工具",
      "职场与软技能",
      "演讲表达与写作训练",
      "思维方法与效率提升",
      "知识付费与专栏"
    ]
  },
  {
    "slug": "kids-and-hobbies",
    "titleEn": "Kids & Hobbies",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "兴趣与儿童教育",
      "早教与启蒙",
      "儿童读物与绘本"
    ]
  },
  {
    "slug": "popular-science",
    "titleEn": "Popular Science",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "科普媒体",
      "科普与通识教育",
      "科学视频与播客"
    ]
  },
  {
    "slug": "school-subjects",
    "titleEn": "School Subjects",
    "icon": null,
    "sort": 15,
    "legacyTitles": [
      "天文与航天",
      "物理与化学",
      "生命科学与医学",
      "地球与环境",
      "数学",
      "历史与考古",
      "哲学",
      "心理学",
      "经济与社会",
      "博物馆与文博"
    ]
  },
  {
    "slug": "academic-research",
    "titleEn": "Academic Research",
    "icon": "book",
    "sort": 10,
    "legacyTitles": []
  },
  {
    "slug": "literature-search",
    "titleEn": "Literature Search",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "学术文献与科研工具",
      "学术检索与论文写作",
      "海外医疗与学术文献"
    ]
  },
  {
    "slug": "fact-checking",
    "titleEn": "Fact Checking",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "事实核查与学术诚信",
      "事实核查"
    ]
  },
  {
    "slug": "paper-writing",
    "titleEn": "Paper Writing",
    "icon": null,
    "sort": 3,
    "legacyTitles": []
  },
  {
    "slug": "academic-community",
    "titleEn": "Academic Community",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "科技与科研机构"
    ]
  },
  {
    "slug": "research-management",
    "titleEn": "Research Management",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "科研工具与文献管理"
    ]
  },
  {
    "slug": "open-access",
    "titleEn": "Open Access",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "公开课与学术资源"
    ]
  },
  {
    "slug": "academic-conferences",
    "titleEn": "Academic Conferences",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "学术会议与论文投稿"
    ]
  },
  {
    "slug": "news-and-media",
    "titleEn": "News & Media",
    "icon": "filetext",
    "sort": 11,
    "legacyTitles": []
  },
  {
    "slug": "tech-news",
    "titleEn": "Tech News",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "科技资讯"
    ]
  },
  {
    "slug": "general-search",
    "titleEn": "General Search",
    "icon": null,
    "sort": 2,
    "legacyTitles": []
  },
  {
    "slug": "official-releases",
    "titleEn": "Official Releases",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "权威媒体与政务发布"
    ]
  },
  {
    "slug": "general-news-portals",
    "titleEn": "General News Portals",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "门户与综合资讯",
      "新闻资讯"
    ]
  },
  {
    "slug": "finance-news",
    "titleEn": "Finance News",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "财经新闻",
      "财经资讯与监管机构"
    ]
  },
  {
    "slug": "longform-journalism",
    "titleEn": "Longform Journalism",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "深度报道与特稿"
    ]
  },
  {
    "slug": "international-media",
    "titleEn": "International Media",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "国际视野",
      "港台与海外华文媒体",
      "英文与海外媒体"
    ]
  },
  {
    "slug": "local-news",
    "titleEn": "Local News",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "本地民生与城市新闻"
    ]
  },
  {
    "slug": "niche-industry-news",
    "titleEn": "Niche Industry News",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "行业垂类资讯",
      "垂直行业与专业媒体"
    ]
  },
  {
    "slug": "news-aggregators",
    "titleEn": "News Aggregators",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "新闻聚合与热搜榜"
    ]
  },
  {
    "slug": "independent-media",
    "titleEn": "Independent Media",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "评论、专栏与思想理论",
      "独立媒体与 Newsletter"
    ]
  },
  {
    "slug": "data-journalism",
    "titleEn": "Data Journalism",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "事实核查与数据新闻"
    ]
  },
  {
    "slug": "media-toolkit",
    "titleEn": "Media Toolkit",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "媒体工具与写作"
    ]
  },
  {
    "slug": "jobs-and-career",
    "titleEn": "Jobs & Career",
    "icon": "users",
    "sort": 12,
    "legacyTitles": []
  },
  {
    "slug": "resume-tools",
    "titleEn": "Resume Tools",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "简历制作与在线工具"
    ]
  },
  {
    "slug": "general-job-boards",
    "titleEn": "General Job Boards",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "综合招聘平台",
      "教师招聘与教育人才",
      "行业垂直招聘平台"
    ]
  },
  {
    "slug": "professional-networking",
    "titleEn": "Professional Networking",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "职场社交与人脉拓展"
    ]
  },
  {
    "slug": "tech-hiring",
    "titleEn": "Tech Hiring",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "互联网与科技招聘",
      "互联网大厂与科技公司招聘",
      "开发者求职与简历"
    ]
  },
  {
    "slug": "executive-search",
    "titleEn": "Executive Search",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "中高端人才与猎头服务"
    ]
  },
  {
    "slug": "interview-prep",
    "titleEn": "Interview Prep",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "面试准备与笔试题库"
    ]
  },
  {
    "slug": "campus-and-internship",
    "titleEn": "Campus & Internship",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "校园招聘与实习"
    ]
  },
  {
    "slug": "blue-collar-and-gig",
    "titleEn": "Blue Collar & Gig Work",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "蓝领与灵活用工"
    ]
  },
  {
    "slug": "civil-service-exams",
    "titleEn": "Civil Service Exams",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "公务员与事业单位招考",
      "国有企业与央企招聘"
    ]
  },
  {
    "slug": "remote-and-overseas-jobs",
    "titleEn": "Remote & Overseas Jobs",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "海外就业与远程工作"
    ]
  },
  {
    "slug": "salary-insights",
    "titleEn": "Salary Insights",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "薪酬查询与行业洞察"
    ]
  },
  {
    "slug": "career-planning",
    "titleEn": "Career Planning",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "职业测评与生涯规划",
      "职业培训与技能认证"
    ]
  },
  {
    "slug": "freelance",
    "titleEn": "Freelance",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "自由职业与副业接单"
    ]
  },
  {
    "slug": "labor-rights",
    "titleEn": "Labor Rights",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "劳动权益与社保公积金"
    ]
  },
  {
    "slug": "entertainment",
    "titleEn": "Entertainment",
    "icon": "film",
    "sort": 13,
    "legacyTitles": []
  },
  {
    "slug": "web-novels-reading",
    "titleEn": "Web Novels Reading",
    "icon": null,
    "sort": 1,
    "legacyTitles": []
  },
  {
    "slug": "long-video",
    "titleEn": "Long Video",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "长视频平台",
      "视频影音"
    ]
  },
  {
    "slug": "home-media-and-self-hosted",
    "titleEn": "Home Media & Self-Hosted",
    "icon": null,
    "sort": 3,
    "legacyTitles": []
  },
  {
    "slug": "ratings-and-reviews",
    "titleEn": "Ratings & Reviews",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "影视资讯与评分"
    ]
  },
  {
    "slug": "music",
    "titleEn": "Music",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "在线音乐",
      "音乐音频"
    ]
  },
  {
    "slug": "short-video",
    "titleEn": "Short Video",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "短视频平台",
      "短视频与视频新闻"
    ]
  },
  {
    "slug": "podcast-and-audiobooks",
    "titleEn": "Podcasts & Audiobooks",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "播客与有声书",
      "音频与播客资讯"
    ]
  },
  {
    "slug": "cinema-ticketing",
    "titleEn": "Cinema Ticketing",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "电影院线与购票"
    ]
  },
  {
    "slug": "anime-and-fandom",
    "titleEn": "Anime & Fandom",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "动漫二次元",
      "二次元社区与周边",
      "科幻与未来"
    ]
  },
  {
    "slug": "live-streaming",
    "titleEn": "Live Streaming",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "直播平台",
      "体育赛事直播",
      "直播与视频内容平台"
    ]
  },
  {
    "slug": "radio-and-broadcast",
    "titleEn": "Radio & Broadcast",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "电台与广播"
    ]
  },
  {
    "slug": "subtitle-communities",
    "titleEn": "Subtitle Communities",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "弹幕与字幕社区"
    ]
  },
  {
    "slug": "event-ticketing",
    "titleEn": "Event Ticketing",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "演出票务与线下娱乐"
    ]
  },
  {
    "slug": "documentaries",
    "titleEn": "Documentaries",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "纪录片与人文内容",
      "纪录片与自然影像"
    ]
  },
  {
    "slug": "overseas-streaming",
    "titleEn": "Overseas Streaming",
    "icon": null,
    "sort": 15,
    "legacyTitles": [
      "海外流媒体"
    ]
  },
  {
    "slug": "film-criticism",
    "titleEn": "Film Criticism",
    "icon": null,
    "sort": 16,
    "legacyTitles": [
      "影视行业与影评媒体"
    ]
  },
  {
    "slug": "video-platforms",
    "titleEn": "Video Platforms",
    "icon": null,
    "sort": 17,
    "legacyTitles": []
  },
  {
    "slug": "content-creation",
    "titleEn": "Content Creation",
    "icon": "edit",
    "sort": 14,
    "legacyTitles": []
  },
  {
    "slug": "social-and-growth-ops",
    "titleEn": "Social & Growth Ops",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "社交媒体运营与排期",
      "流量平台与广告投放"
    ]
  },
  {
    "slug": "monetization-and-mcn",
    "titleEn": "Monetization & MCN",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "变现与内容平台",
      "电商与带货",
      "广告投放与增长",
      "达人营销与 MCN 对接"
    ]
  },
  {
    "slug": "video-editing",
    "titleEn": "Video Editing",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "视频剪辑与后期",
      "视频创作与剪辑工具"
    ]
  },
  {
    "slug": "writing-and-layout",
    "titleEn": "Writing & Layout",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "内容创作与排版",
      "营销学习与案例库"
    ]
  },
  {
    "slug": "podcast-production",
    "titleEn": "Podcast Production",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "播客与音频制作"
    ]
  },
  {
    "slug": "live-streaming-ops",
    "titleEn": "Live Streaming Ops",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "直播运营与设备",
      "短视频与直播运营"
    ]
  },
  {
    "slug": "private-community",
    "titleEn": "Private Community",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "私域与社群运营",
      "私域与会员运营"
    ]
  },
  {
    "slug": "email-newsletter",
    "titleEn": "Email & Newsletter",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "邮件营销与 Newsletter",
      "邮件营销与自动化"
    ]
  },
  {
    "slug": "landing-page-builder",
    "titleEn": "Landing Page Builder",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "落地页与活动页搭建",
      "落地页与建站工具"
    ]
  },
  {
    "slug": "content-assets",
    "titleEn": "Assets & Templates",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "素材与模板市场",
      "图片设计与素材",
      "商用音乐与音效素材",
      "音频工具与音效素材"
    ]
  },
  {
    "slug": "trend-topics",
    "titleEn": "Trend & Topic Data",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "数据平台与热点",
      "舆情与行业数据",
      "舆情监测与竞品分析",
      "内容营销与选题"
    ]
  },
  {
    "slug": "copyright-and-compliance",
    "titleEn": "Copyright & Compliance",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "内容合规与版权素材"
    ]
  },
  {
    "slug": "creator-community",
    "titleEn": "Creator Community",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "创作者社区与投稿"
    ]
  },
  {
    "slug": "global-creation",
    "titleEn": "Going Global Creation",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "跨境出海与海外平台",
      "出海营销与海外推广"
    ]
  },
  {
    "slug": "consumer-life",
    "titleEn": "Consumer Life",
    "icon": "shoppingbag",
    "sort": 15,
    "legacyTitles": []
  },
  {
    "slug": "social-and-dating",
    "titleEn": "Social & Dating",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "社交社区",
      "婚恋与社交"
    ]
  },
  {
    "slug": "transit-and-mobility",
    "titleEn": "Transit & Mobility",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "机票与航班服务",
      "火车票与长途客运",
      "地图导航与实时路况",
      "打车与租车",
      "通勤与公共交通查询",
      "机场与口岸服务",
      "出行交通",
      "快递与物流查询",
      "物流快递查询"
    ]
  },
  {
    "slug": "ecommerce",
    "titleEn": "E-commerce",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "综合电商平台",
      "品牌官方商城",
      "团购与本地生活",
      "供应链与商家工具",
      "数字商品与虚拟充值",
      "电商运营与选品",
      "购物电商",
      "农产品电商与流通"
    ]
  },
  {
    "slug": "store-building",
    "titleEn": "Store Building",
    "icon": null,
    "sort": 4,
    "legacyTitles": []
  },
  {
    "slug": "cross-border-shopping",
    "titleEn": "Cross-border Shopping",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "跨境电商与海淘",
      "跨境平台区域站"
    ]
  },
  {
    "slug": "cross-border-ecommerce",
    "titleEn": "Cross-border Sellers & Stores",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "跨境电商"
    ]
  },
  {
    "slug": "food-and-dining",
    "titleEn": "Food & Dining",
    "icon": null,
    "sort": 7,
    "legacyTitles": []
  },
  {
    "slug": "secondhand-market",
    "titleEn": "Secondhand Market",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "二手闲置交易",
      "二手交易与闲置"
    ]
  },
  {
    "slug": "sports-and-outdoor",
    "titleEn": "Sports & Outdoor",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "体育综合媒体",
      "足球",
      "篮球",
      "网球",
      "跑步与田径",
      "健身与力量",
      "游泳与水上运动",
      "骑行",
      "登山徒步与露营",
      "滑雪与冬季运动",
      "钓鱼",
      "瑜伽与普拉提",
      "羽毛球与乒乓球",
      "格斗与搏击",
      "赛事直播与数据",
      "运动装备与电商",
      "运动医学与康复",
      "体育产业与政策",
      "户外露营与徒步",
      "运动健身与训练计划"
    ]
  },
  {
    "slug": "local-services",
    "titleEn": "Local Life Services",
    "icon": null,
    "sort": 10,
    "legacyTitles": []
  },
  {
    "slug": "digital-and-home",
    "titleEn": "Digital & Home",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "数码家电垂类",
      "家居百货垂类",
      "厨具与厨房电器",
      "家装建材与装修服务",
      "房产家居"
    ]
  },
  {
    "slug": "fashion-and-beauty",
    "titleEn": "Fashion & Beauty",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "服饰美妆垂类"
    ]
  },
  {
    "slug": "grocery-and-delivery",
    "titleEn": "Grocery & Delivery",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "外卖与到家",
      "生鲜与食材",
      "生鲜买菜与商超"
    ]
  },
  {
    "slug": "deals-and-comparison",
    "titleEn": "Deals & Comparison",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "折扣返利与比价",
      "消费点评与口碑"
    ]
  },
  {
    "slug": "food-and-drink",
    "titleEn": "Food & Drink",
    "icon": null,
    "sort": 15,
    "legacyTitles": [
      "菜谱与做法",
      "美食社区与点评",
      "调味与酱料",
      "烘焙与甜品",
      "咖啡",
      "茶与茶文化",
      "葡萄酒",
      "白酒与黄酒",
      "精酿啤酒",
      "鸡尾酒与烈酒",
      "美食媒体与纪录片",
      "餐厅评鉴与榜单",
      "烹饪科学与食材百科",
      "酒水电商与购买",
      "美食生活",
      "食品安全与营养"
    ]
  },
  {
    "slug": "travel-and-lodging",
    "titleEn": "Travel & Lodging",
    "icon": null,
    "sort": 16,
    "legacyTitles": [
      "综合在线旅行平台",
      "酒店预订",
      "民宿与短租",
      "海外旅行预订平台",
      "目的地官方旅游机构",
      "邮轮与海岛度假",
      "目的地玩乐与门票预订",
      "旅行工具与实用查询",
      "旅游攻略与社区",
      "旅游"
    ]
  },
  {
    "slug": "car-and-driving",
    "titleEn": "Car & Driving",
    "icon": null,
    "sort": 17,
    "legacyTitles": [
      "购车平台与报价",
      "汽车媒体与评测",
      "自主品牌与新势力",
      "国际车企",
      "新能源与充电",
      "维修保养",
      "用品与配件",
      "摩托车与骑行",
      "驾培与安全评测",
      "车险与理赔",
      "二手车与交易",
      "改装与性能",
      "赛车与赛事",
      "自动驾驶与智能网联",
      "轮胎与耗材",
      "汽车金融与租赁",
      "车友社区与行业组织",
      "行业数据与政策",
      "汽车与驾考"
    ]
  },
  {
    "slug": "pets-and-family",
    "titleEn": "Pets & Family",
    "icon": null,
    "sort": 18,
    "legacyTitles": [
      "宠物综合社区与媒体",
      "宠物医疗与健康",
      "宠物领养与救助",
      "宠物用品与电商",
      "宠物训练与行为",
      "宠物品种与百科",
      "宠物保险与出行服务",
      "母婴综合平台",
      "孕期与产后",
      "婴幼儿护理",
      "儿童健康与医疗",
      "育儿知识科普",
      "亲子活动与场馆",
      "家校衔接与家庭教育",
      "儿童安全与保护",
      "家庭关系与心理",
      "母婴与育儿"
    ]
  },
  {
    "slug": "finance-and-investing",
    "titleEn": "Finance & Investing",
    "icon": "layers",
    "sort": 16,
    "legacyTitles": []
  },
  {
    "slug": "securities-and-quotes",
    "titleEn": "Securities & Quotes",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "证券公司与行情软件",
      "投资社区与财商学习",
      "海外券商与全球市场"
    ]
  },
  {
    "slug": "payments-and-wallets",
    "titleEn": "Payments & Wallets",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "第三方支付与钱包",
      "支付与钱包"
    ]
  },
  {
    "slug": "banking",
    "titleEn": "Banking",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "银行与网上银行"
    ]
  },
  {
    "slug": "funds-and-wealth",
    "titleEn": "Funds & Wealth",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "基金与理财平台",
      "金融理财"
    ]
  },
  {
    "slug": "insurance",
    "titleEn": "Insurance",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "保险与保障",
      "保险比价与理赔服务",
      "旅行保险与出行保障",
      "健康保险与医疗支付"
    ]
  },
  {
    "slug": "personal-finance",
    "titleEn": "Personal Finance",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "记账与个人财务"
    ]
  },
  {
    "slug": "credit-and-reports",
    "titleEn": "Credit & Reports",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "信用与征信服务",
      "金融监管与征信服务"
    ]
  },
  {
    "slug": "tax-and-invoicing",
    "titleEn": "Tax & Invoicing",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "财税发票与工商服务",
      "税务与财务合规",
      "税务与发票",
      "售后发票与消费维权"
    ]
  },
  {
    "slug": "research-and-reports",
    "titleEn": "Financial Data & Research",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "财经数据与研究报告"
    ]
  },
  {
    "slug": "forex-and-metals",
    "titleEn": "Forex & Precious Metals",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "外汇与贵金属"
    ]
  },
  {
    "slug": "futures-and-derivatives",
    "titleEn": "Futures & Derivatives",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "期货与衍生品"
    ]
  },
  {
    "slug": "crypto-and-web3",
    "titleEn": "Crypto & Web3",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "加密货币与区块链"
    ]
  },
  {
    "slug": "trusts-and-am",
    "titleEn": "Trusts & Asset Management",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "信托与资产管理"
    ]
  },
  {
    "slug": "property-exchanges",
    "titleEn": "Property Exchanges",
    "icon": null,
    "sort": 14,
    "legacyTitles": [
      "产权交易与区域股权市场"
    ]
  },
  {
    "slug": "public-services",
    "titleEn": "Public Services",
    "icon": "building",
    "sort": 17,
    "legacyTitles": []
  },
  {
    "slug": "government-affairs",
    "titleEn": "Government Affairs",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "中央政府与部委",
      "地方政府门户",
      "政务服务与一网通办",
      "公共数据与统计",
      "政务办事",
      "政府法制与监管",
      "交通管理与车辆业务"
    ]
  },
  {
    "slug": "weather-and-environment",
    "titleEn": "Weather & Environment",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "天气与空气质量",
      "气象与环境"
    ]
  },
  {
    "slug": "justice-and-law",
    "titleEn": "Justice & Law",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "法律法规数据库",
      "司法案例与裁判文书",
      "法院与检察院",
      "司法与法律服务",
      "律师与律所",
      "法律咨询平台",
      "合同模板与电子签署",
      "知识产权",
      "商标与专利检索",
      "知识产权与版权服务",
      "劳动人事合规",
      "数据隐私与网络安全合规",
      "企业工商与信用",
      "破产重整与强制执行",
      "仲裁与替代争议解决",
      "公证与司法鉴定",
      "法律学习与职业考试",
      "涉外法律与贸易合规",
      "司法法律"
    ]
  },
  {
    "slug": "healthcare",
    "titleEn": "Healthcare",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "预约挂号与就医服务",
      "在线问诊与互联网医院",
      "医药电商与用药查询",
      "权威医学机构与政策",
      "健康科普与医学百科",
      "体检与检验报告解读",
      "慢病管理与健康档案",
      "中医与养生",
      "医疗从业者专业资源",
      "口腔与眼科专科",
      "疫苗与免疫接种",
      "医疗健康",
      "营养饮食与热量管理",
      "母婴与儿童健康"
    ]
  },
  {
    "slug": "social-security-and-housing-fund",
    "titleEn": "Social Security & Housing Fund",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "社保与医保",
      "公积金与住房保障"
    ]
  },
  {
    "slug": "household-and-entry-exit",
    "titleEn": "Household & Entry-Exit",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "户政与出入境",
      "签证与出入境服务"
    ]
  },
  {
    "slug": "market-regulation",
    "titleEn": "Market Regulation",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "市场监管与消费者维权",
      "有机与绿色认证"
    ]
  },
  {
    "slug": "mental-health",
    "titleEn": "Mental Health",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "心理健康与咨询",
      "心理健康"
    ]
  },
  {
    "slug": "elderly-care",
    "titleEn": "Elderly Care",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "养老政策与主管",
      "养老机构与照护服务",
      "居家照护与适老化",
      "长期护理保险与养老金融",
      "老年健康与慢病管理",
      "认知症与失智照护",
      "行业组织与职业教育",
      "养老与适老服务"
    ]
  },
  {
    "slug": "end-of-life-care",
    "titleEn": "End-of-Life Care",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "安宁疗护与临终关怀",
      "生前预嘱与医疗决策",
      "器官与遗体捐献",
      "殡葬管理与政策",
      "殡仪服务与礼仪",
      "公墓陵园与生态葬",
      "祭祀文化与家族纪念",
      "遗嘱与遗产继承",
      "哀伤辅导与丧亲支持",
      "生命教育与死亡素养",
      "数字纪念与数字遗产"
    ]
  },
  {
    "slug": "agriculture-and-rural",
    "titleEn": "Agriculture & Rural",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "农业农村政策与主管",
      "农业科研与院校",
      "种植技术与农艺",
      "种业与品种",
      "畜牧与养殖",
      "水产与渔业",
      "农机与智能装备",
      "农资与化肥农药",
      "农业金融与保险",
      "农业气象与土壤",
      "农业展会与商贸",
      "农业数据与行情",
      "林业与生态",
      "农业国际合作",
      "农业科普与媒体",
      "数字农业与智慧乡村"
    ]
  },
  {
    "slug": "education-and-civic-services",
    "titleEn": "Education & Civic Services",
    "icon": null,
    "sort": 12,
    "legacyTitles": [
      "教育与学历服务",
      "就业与人才服务",
      "文化旅游与文物保护"
    ]
  },
  {
    "slug": "charity-and-volunteering",
    "titleEn": "Charity & Volunteering",
    "icon": null,
    "sort": 13,
    "legacyTitles": [
      "民政与公益服务",
      "公益志愿"
    ]
  },
  {
    "slug": "gaming-and-esports",
    "titleEn": "Gaming & Esports",
    "icon": "gamepad2",
    "sort": 18,
    "legacyTitles": []
  },
  {
    "slug": "game-platforms",
    "titleEn": "Game Platforms",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "游戏平台与商店",
      "购买比价与折扣追踪",
      "游戏交易与电竞陪玩"
    ]
  },
  {
    "slug": "console-and-cloud-gaming",
    "titleEn": "Console & Cloud Gaming",
    "icon": null,
    "sort": 2,
    "legacyTitles": [
      "主机与云游戏",
      "游戏硬件与电竞外设"
    ]
  },
  {
    "slug": "mobile-game-channels",
    "titleEn": "Mobile Game Channels",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "手游与分发渠道"
    ]
  },
  {
    "slug": "esports-events",
    "titleEn": "Esports Events",
    "icon": null,
    "sort": 4,
    "legacyTitles": [
      "电竞赛事与战队",
      "电竞数据与战绩查询"
    ]
  },
  {
    "slug": "gaming-media",
    "titleEn": "Gaming Media",
    "icon": null,
    "sort": 5,
    "legacyTitles": [
      "游戏媒体与评测"
    ]
  },
  {
    "slug": "game-wikis-and-data",
    "titleEn": "Game Wikis & Data",
    "icon": null,
    "sort": 6,
    "legacyTitles": [
      "攻略与数据库",
      "游戏数据与销量统计"
    ]
  },
  {
    "slug": "gaming-community",
    "titleEn": "Gaming Community",
    "icon": null,
    "sort": 7,
    "legacyTitles": [
      "游戏社区与论坛",
      "模组与玩家创作"
    ]
  },
  {
    "slug": "engines-and-tools",
    "titleEn": "Engines & Tools",
    "icon": null,
    "sort": 8,
    "legacyTitles": [
      "游戏开发引擎与工具"
    ]
  },
  {
    "slug": "game-art-assets",
    "titleEn": "Game Art Assets",
    "icon": null,
    "sort": 9,
    "legacyTitles": [
      "游戏美术与素材资源"
    ]
  },
  {
    "slug": "indie-games",
    "titleEn": "Indie Games",
    "icon": null,
    "sort": 10,
    "legacyTitles": [
      "独立游戏与发行"
    ]
  },
  {
    "slug": "game-conventions",
    "titleEn": "Game Conventions",
    "icon": null,
    "sort": 11,
    "legacyTitles": [
      "游戏展会与行业活动"
    ]
  },
  {
    "slug": "short-drama",
    "titleEn": "Short Drama",
    "icon": "clapperboard",
    "sort": 19,
    "legacyTitles": []
  },
  {
    "slug": "short-drama-free",
    "titleEn": "Free Short Dramas",
    "icon": null,
    "sort": 1,
    "legacyTitles": [
      "免费短剧"
    ]
  },
  {
    "slug": "short-drama-platform",
    "titleEn": "Short Drama Platform",
    "icon": null,
    "sort": 2,
    "legacyTitles": []
  },
  {
    "slug": "short-drama-distribute",
    "titleEn": "Distribution & Monetization",
    "icon": null,
    "sort": 3,
    "legacyTitles": [
      "创作者分发与变现"
    ]
  }
];

/** 按 slug 查表（与 core 的 REGISTRY_BY_SLUG 同口径）。 */
export const REGISTRY_BY_SLUG_SNAPSHOT: ReadonlyMap<string, RegistrySnapshotEntry> = new Map(
  CATEGORY_REGISTRY_SNAPSHOT.map((c) => [c.slug, c]),
);

/** 一级根 slug（与 CATEGORY_REGISTRY_ROOTS 同序）。 */
export const CATEGORY_REGISTRY_ROOT_SLUGS: readonly string[] = ["ai-tools","backend-and-cloud","developer-resources","frontend-development","design-and-creative","devops-and-security","office-productivity","data-and-analytics","learning-growth","academic-research","news-and-media","jobs-and-career","entertainment","content-creation","consumer-life","finance-and-investing","public-services","gaming-and-esports","short-drama"];

/** 稳定内部 id：`reg-<slug>`（与 core 的 registryId 同款一行实现）。 */
export function registryId(slug: string): string {
  return `reg-${slug}`;
}
