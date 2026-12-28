/**
 * 详情页子站微软批（2026-12-29）：Microsoft 微软。
 * 来源：研究线 candidates-rest.json 的 microsoft.com 候选 Top12
 * （~/workspace/verify-logs/detail-sublinks-1224/），2026-12-29 文本抓取
 * 逐条验活（detail-batch3-verify.md）：9 条取得正文/产品身份确证可纳入；
 * Outlook邮箱 / OneDrive / Bing必应搜索 3 条抓取被策略拦截
 * （policy-blocked，INCONCLUSIVE，非死链证据），本批不纳入，
 * 待电脑侧复核通过后按原策划序（2/3/5）插入。MSN/微软账号/微软支持
 * 为 Top12 之外候选，未验活不纳入。
 * 母站生产行实查（2026-12-29）：GET /api/hub/sites/microsoft 200，
 * 但其 url=https://support.microsoft.com/zh-cn（微软官方支持），
 * 库内未见 microsoft.com 首页母站行（搜索 microsoft/微软官网首位为
 * microsoft-365 等子产品行）。故本数据按 google.com 先例先登记
 * microsoft.com 键，待母站首页行补录/URL 校正后详情页自动命中；
 * 在此之前不宣称公网可见。
 * 顺序即候选策划序（Top 内相对序不变），不另编 popularity 分。
 * 分组按 ecosystem 九类受控词表重映射（更多=0）。
 * 每条 usage 仅描述真实产品功能与常见使用场景，不含虚构数据/评分/徽标。
 */
import type { SiteAction } from "./types.ts";

export const MICROSOFT_SUB_LINKS: SiteAction[] = [
  // 策划序（候选 Top12 相对序，policy-blocked 3 条剔除后不重排）
  { id: "microsoft-com-microsoft-365", label: "Microsoft 365", urlTemplate: "https://www.microsoft.com/microsoft-365", group: "办公与创作", description: "Office办公订阅套件", usage: "查看 Word、Excel、PowerPoint 与 OneDrive 的订阅方案与各档权益。" },
  { id: "teams-microsoft-com", label: "Microsoft Teams", urlTemplate: "https://teams.microsoft.com/", group: "办公与创作", description: "团队协作与会议", usage: "团队聊天、视频会议与文件协作入口，工作沟通与线上开会常用。" },
  { id: "microsoft-com-edge", label: "Microsoft Edge", urlTemplate: "https://www.microsoft.com/edge", group: "常用", description: "Edge浏览器", usage: "微软官方浏览器下载与功能介绍，含垂直标签、集锦等特性说明。" },
  { id: "xbox-com", label: "Xbox", urlTemplate: "https://www.xbox.com/", group: "娱乐媒体与社区", description: "游戏主机与Game Pass", usage: "查看 Xbox 主机、游戏阵容与 Game Pass 订阅内容。" },
  { id: "copilot-microsoft-com", label: "Microsoft Copilot", urlTemplate: "https://copilot.microsoft.com/", group: "AI与研究", description: "微软AI助手", usage: "微软 AI 对话助手入口，可问答、写作与生成图片。" },
  { id: "azure-microsoft-com", label: "Azure云", urlTemplate: "https://azure.microsoft.com/", group: "开发与云", description: "微软云计算平台", usage: "云服务器、数据库与 AI 服务的产品目录、定价与控制台入口。" },
  { id: "linkedin-com", label: "LinkedIn领英", urlTemplate: "https://www.linkedin.com/", group: "娱乐媒体与社区", description: "职业社交网络", usage: "维护职业档案、拓展人脉与求职招聘，查看行业动态。" },
  { id: "learn-microsoft-com", label: "Microsoft Learn", urlTemplate: "https://learn.microsoft.com/", group: "开发与云", description: "技术文档与培训", usage: "微软产品官方文档与免费培训路径，开发与运维查资料首选。" },
  { id: "visualstudio-microsoft-com", label: "Visual Studio", urlTemplate: "https://visualstudio.microsoft.com/", group: "开发与云", description: "集成开发环境", usage: "Visual Studio IDE 下载与版本对比，.NET 与 C++ 开发常用。" },
];
