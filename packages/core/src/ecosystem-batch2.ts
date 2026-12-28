/**
 * 详情页子站推广第二批首站（2026-12-29）：ChatGPT / OpenAI。
 * 来源：研究线 candidates-rest.json 的 chatgpt.com 候选 10 条
 * （~/workspace/verify-logs/detail-sublinks-1224/），逐条以文本抓取验活
 * （2026-12-29：9 条取得页面正文，sora.com 抓取返回 200 但无可抽取正文，
 * 如实注明、不冒充正文核对）。母站生产行已实查存在
 * （GET /api/hub/sites/chatgpt 200，url=https://chatgpt.com，actions=null）。
 * 顺序即策划序（常用排前），前 12 条即 Top12 口径；本批 10 条全部在 Top 内，
 * 不另编 popularity 分。分组按 ecosystem 九类受控词表重映射（更多=0）。
 * 微软/阿里/QQ/163 等候选尚未验活，本批不纳入，待验活后分批转录。
 * 每条 usage 仅描述真实产品功能与常见使用场景，不含虚构数据/评分/徽标。
 */
import type { SiteAction } from "./types.ts";

export const CHATGPT_SUB_LINKS: SiteAction[] = [
  // 常用（2）
  { id: "chatgpt-com-gpts", label: "GPT商店", urlTemplate: "https://chatgpt.com/gpts", group: "常用", description: "自定义GPT发现", usage: "浏览与搜索他人发布的自定义 GPT，按场景直接打开使用或收藏。" },
  { id: "sora-com", label: "Sora", urlTemplate: "https://sora.com/", group: "常用", description: "AI视频生成", usage: "用文字描述生成短视频，浏览社区作品并管理自己的创作。" },
  // 开发与云（2）
  { id: "platform-openai-com", label: "OpenAI API平台", urlTemplate: "https://platform.openai.com/", group: "开发与云", description: "API密钥与用量管理", usage: "开发者在此创建 API 密钥、查看用量与账单，并进入接口文档。" },
  { id: "status-openai-com", label: "OpenAI状态页", urlTemplate: "https://status.openai.com/", group: "开发与云", description: "服务可用性状态", usage: "ChatGPT 或 API 异常时先查这里，确认是官方故障还是本地问题。" },
  // 账号支付与设备（1）
  { id: "openai-com-chatgpt-pricing", label: "ChatGPT定价", urlTemplate: "https://openai.com/chatgpt/pricing/", group: "账号支付与设备", description: "订阅方案与价格", usage: "对比 Free、Plus、Pro 等方案的价格与额度，再决定是否升级订阅。" },
  // AI与研究（1）
  { id: "openai-com-research", label: "OpenAI研究", urlTemplate: "https://openai.com/research/", group: "AI与研究", description: "研究成果发布", usage: "查看 OpenAI 的模型与安全研究方向及阶段性成果发布。" },
  // 娱乐媒体与社区（1）
  { id: "community-openai-com", label: "OpenAI社区", urlTemplate: "https://community.openai.com/", group: "娱乐媒体与社区", description: "开发者论坛", usage: "在官方论坛提问 API 与 ChatGPT 使用问题，检索历史解答。" },
  // 公司与帮助（3）
  { id: "openai-com", label: "OpenAI官网", urlTemplate: "https://openai.com/", group: "公司与帮助", description: "OpenAI公司与产品总览", usage: "查看 OpenAI 最新产品发布、公司动态与各产品入口汇总。" },
  { id: "help-openai-com", label: "OpenAI帮助中心", urlTemplate: "https://help.openai.com/", group: "公司与帮助", description: "官方支持文档", usage: "查账号、计费、API 与 ChatGPT 的官方常见问题与处理办法。" },
  { id: "openai-com-careers", label: "OpenAI招聘", urlTemplate: "https://openai.com/careers/", group: "公司与帮助", description: "职位与招聘", usage: "浏览 OpenAI 在招职位与团队介绍，投递简历。" },
];
