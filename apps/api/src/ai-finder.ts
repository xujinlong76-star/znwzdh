/**
 * AI 智能找站（结构化版）的纯逻辑层。
 *
 * 与对话式 Copilot 的分工：Copilot 回答「一段话」，这里回答「一组可点开的卡片」。
 * 两者共用同一份站内混合检索、同一套 LLM 配置/额度层；这里多一层硬约束——
 * 无论模型说什么，最终下发的每个站点都必须能映射回本次检索召回的候选，
 * 模型给的站外 id / 编造 URL 在这一层就被丢掉，绝不透传到前端。
 */
import type { Site } from "@navhub/core";
import { citationOfSite, type CopilotCitation } from "./copilot-grounding.ts";

export interface FinderSite {
  siteId: string;
  slug?: string | null;
  title: string;
  url: string;
  description: string | null;
  categoryId: string;
  /** 一句推荐理由：模型生成（已校验归属）或本地兜底（分类+简介拼装） */
  reason: string;
}

export interface FinderStep {
  /** 步骤名，如「第一步：做稿件」；非场景模式为空数组不下发 */
  label: string;
  /**
   * 本步是否走了关键词回落（门控召回为空）：为 true 时调用方须标为「相关推荐」，
   * 与 GET /api/scenes 的 SceneStepView.fallback 同口径，不得冒充本步工具。
   */
  fallback: boolean;
  sites: FinderSite[];
}

export interface SceneStepDef {
  /** 步骤名，如「第一步：做稿件」 */
  label: string;
  /** 每个步骤给一组检索词：按词召回站内目录，召回不到的步骤会被跳过而不是编造 */
  queries: string[];
  /**
   * 本步用途（一句话）：场景页卡片 reason 的前缀，说明这一步要拿这些工具办什么事。
   * 只写在步骤定义里，不新增站点数据字段；没有 purpose 的步骤沿用本地兜底理由。
   */
  purpose?: string;
  /**
   * 本步只允许的子分类 id（1–2 个）：召回先过门控，不过滤的关键词召回不再直接上位。
   * 门控召回为空时才回落关键词召回（整步标为「相关推荐」）。
   */
  categories?: string[];
  /**
   * 锚点站点 id（每步最多 2 个）：绝不能移的工具，始终置顶、计入每步上限。
   * 只留非它不可的；能靠门控 + 词法召回稳住的不要 pin。
   */
  pins?: string[];
}

export interface ScenePack {
  id: string;
  title: string;
  /**
   * 场景说明（落地页 /scenes/{id} 与索引页用）：只讲这个场景帮人办什么事、
   * 按什么顺序，不许编造站点数量、效果或排名承诺——页面上的计数全部由
   * 接口按真实召回另行合成，这里只放编辑文案。
   */
  description: string;
  /**
   * 用户点开这个场景时发给 AI 找站的那句话。原先在前端 ai-finder-panel
   * 手抄第二份清单，现收回服务端做单一事实源，前端改调 GET /api/scenes。
   */
  intro: string;
  /** 每个步骤给一组检索词：按词召回站内目录，召回不到的步骤会被跳过而不是编造 */
  steps: SceneStepDef[];
}

/**
 * AI 场景包：访客最常见的几件「要用一串网站才能办完」的事。
 * 步骤顺序就是建议使用顺序；每步的站点只来自站内目录对 queries 的真实召回。
 *
 * queries 的选词纪律：只用能在当前站内目录里真实召回对口站点的词（已逐词实测），
 * 目录里没有对应站点的事情宁可不立场景包，也不编造步骤。
 * （做简历、在线表格、写小说、考公考研等包，是在目录补齐简历/文档/小说/考试类站点后才立的。）
 */
export const SCENE_PACKS: ScenePack[] = [
  {
    id: "make-ppt",
    title: "做 PPT",
    description: "做一份 PPT 要连着用好几个网站：先找模板和灵感，再在线做稿件，最后配上图片与图标素材。这个场景按先后顺序，把每一步能直接打开的网站都备好了。",
    intro: "我要做一份 PPT",
    steps: [
      {
        label: "第一步：找模板与灵感",
        queries: ["PPT 模板", "在线设计"],
        purpose: "先定结构与视觉模板，减少反复改版",
        categories: ["reg-online-design-tools", "reg-ai-writing-office"],
      },
      {
        label: "第二步：做稿件",
        queries: ["AI PPT", "PPT 生成"],
        purpose: "把大纲快速变成可编辑演示文稿",
        categories: ["reg-ai-writing-office"],
        pins: ["nav-1a3d3fffa479", "nav-e8c1d7818ad0"],
      },
      {
        label: "第三步：配图与图标",
        queries: ["免费图片素材", "图标"],
        purpose: "补齐清晰配图与统一风格图标",
        categories: ["reg-stock-media", "reg-icons-and-typefaces"],
      },
    ],
  },
  {
    // MVP 首选垂直场景（2026-12-16 战略审计）：id 保持 edit-video 不变（URL/收藏不失效），
    // 内容从「剪视频」3 步升级为短视频创作 6 步可执行工作流，每步可标记完成（进度存本机）。
    id: "edit-video",
    title: "做短视频",
    description: "做一条短视频的完整工作流：定选题写脚本、备素材或 AI 生成画面、剪辑成片、配音加字幕、做封面标题、发布运营。每一步都配了能直接打开的工具与替代选择，做完一步勾一步。",
    intro: "我要做一条短视频",
    steps: [
      {
        label: "第一步：定选题与脚本",
        queries: ["AI 写作", "写作助手"],
        purpose: "先定选题与口播脚本，后面每一步都围绕它",
      },
      {
        label: "第二步：备素材与生成画面",
        queries: ["视频素材", "AI 视频生成"],
        purpose: "实拍素材不够时用 AI 生成补画面",
        categories: ["reg-ai-video-generation"],
        // 编辑锚点（战略轮次12）：国产视频生成两款已入 tool-facts 核验
        // （价格/免费额度/商用/核验日期可查），钉住保证步骤卡徽章实验
        // 有真实曝光；顺序即首选推荐（即梦在前：免费额度口径更清楚）。
        pins: ["nav-b65ebed2b9ad", "nav-56a9382beb8c"],
      },
      {
        label: "第三步：剪辑成片",
        queries: ["剪映", "视频剪辑"],
        purpose: "把素材剪成节奏完整的成片",
        categories: ["reg-ai-video-generation", "reg-ai-audio-voice"],
      },
      {
        label: "第四步：配音与字幕",
        queries: ["配音", "语音合成"],
        purpose: "配上中文配音与字幕，没声音也能看懂",
        categories: ["reg-ai-audio-voice"],
      },
      {
        label: "第五步：封面与标题",
        queries: ["在线设计", "海报设计"],
        purpose: "做封面图与标题，决定点开率",
      },
      {
        label: "第六步：发布与运营",
        queries: ["短视频运营", "账号运营"],
        purpose: "发布到平台并看数据复盘下一条",
      },
    ],
  },
  {
    id: "write-paper",
    title: "写论文",
    description: "写论文的三个关键环节：查文献找资料、用写作工具成文与排版、最后查重与降重。每个环节都给出了能直接打开的学术与写作网站，按顺序用即可。",
    intro: "我要写论文查文献",
    steps: [
      {
        label: "第一步：查文献",
        queries: ["文献检索", "学术论文"],
        purpose: "先检索权威期刊与预印本，留好引用出处",
        categories: ["reg-literature-search"],
        pins: ["nav-8cc857bd66f6", "nav-bd7aa388347c"],
      },
      {
        label: "第二步：写作与排版",
        queries: ["写作助手", "AI 写作"],
        purpose: "搭提纲成文并检查结构与表述",
        categories: ["reg-paper-writing", "reg-ai-writing-office"],
        pins: ["nav-13c7322f7903"],
      },
      {
        label: "第三步：查重与降重",
        queries: ["知网", "论文查重"],
        purpose: "提交前查核重复率与引文格式",
        categories: ["reg-literature-search", "reg-paper-writing"],
        pins: ["nav-3328def7415c", "nav-f5cd763016e6"],
      },
    ],
  },
  {
    id: "watch-drama",
    title: "追短剧",
    description: "想看短剧先找对平台。这个场景先给短剧平台，再补长剧与电影的在线视频站，照着顺序打开就能看；平台的收费情况以打开后的页面为准。",
    intro: "我想看短剧",
    steps: [
      {
        label: "第一步：找短剧平台",
        queries: ["短剧"],
        purpose: "按免费或会员规则直达主流短剧入口",
        categories: ["reg-short-drama-free", "reg-short-drama-platform"],
        pins: ["nav-557388e01d50"],
      },
      {
        label: "第二步：看长剧与电影",
        queries: ["看剧", "影视平台"],
        purpose: "追更热播长剧、电影与综艺正片",
        categories: ["reg-long-video"],
        pins: ["nav-8652182b18e7"],
      },
    ],
  },
  {
    id: "make-drama",
    title: "做短剧",
    description: "自己做一部短剧的全流程：写剧本大纲、做分镜与角色图、AI 生成视频、配音配乐、剪辑成片，再到发布与变现。每一步都配了能直接上手的网站。",
    intro: "我想自己做一部短剧",
    steps: [
      {
        label: "第一步：写剧本与大纲",
        queries: ["短剧剧本", "剧本"],
        purpose: "先把故事写成可拍的剧本与大纲",
        // 只留剧本/对话生成 AI：看剧平台与内容合作平台再怎么命中「短剧」也不进这一步
        categories: ["reg-ai-drama-creation"],
        // 编辑锚点：造剧是这一小步的对口工具，钉住后详情页会标「首选推荐」并排在第一
        pins: ["nav-79dbd3a8e378"],
      },
      {
        label: "第二步：分镜与角色生图",
        queries: ["分镜", "AI 生图"],
        purpose: "把剧本拆成分镜，定下角色长相",
        categories: ["reg-ai-drama-creation", "reg-ai-image-generation"],
      },
      {
        label: "第三步：AI 生成视频",
        queries: ["AI 视频生成", "图生视频"],
        purpose: "按分镜把画面动起来，生成视频片段",
        categories: ["reg-ai-video-generation"],
      },
      {
        label: "第四步：配音与配乐",
        queries: ["配音", "AI 音乐"],
        purpose: "给成片配上中文对白与背景音乐",
        // 同一子分类内的配音与配乐两路查询轮流取位，避免「配音」一路占满 4 席
        categories: ["reg-ai-audio-voice"],
      },
      {
        label: "第五步：剪辑成片",
        queries: ["剪映", "视频剪辑"],
        purpose: "把片段剪成可发布的成片",
        // 剪辑工具分处两类：剪映专业版等在「AI 视频生成」，Descript 在「AI 音频语音」
        categories: ["reg-ai-video-generation", "reg-ai-audio-voice"],
      },
      {
        label: "第六步：发布与变现",
        queries: ["创作者平台", "分账"],
        purpose: "把成片发到平台上架，分账变现",
        // 只留 B 端分发与变现后台（「创作者分发与变现」子分类）：C 端看剧页再热门也不进这一步。
        // 查询词不用「短剧」：这 4 站的标题/简介里不写「短剧」，避免它们反串进追短剧等看剧场景。
        categories: ["reg-short-drama-distribute"],
      },
    ],
  },
  {
    id: "make-manga-drama",
    title: "做 AI 漫剧",
    description: "做 AI 漫剧的四步：先找小说 IP 与题材，再用生成工具出片，配音剪辑成片后发布到短剧平台。适合想低成本试水漫剧的创作者。",
    intro: "我想做 AI 漫剧",
    steps: [
      { label: "第一步：找小说 IP 与题材", queries: ["小说", "免费小说"] },
      { label: "第二步：一键生成漫剧", queries: ["漫剧", "AI 短剧"] },
      { label: "第三步：配音与剪辑成片", queries: ["配音", "视频剪辑"] },
      { label: "第四步：发布到短剧平台", queries: ["短剧", "漫剧平台"] },
    ],
  },
  {
    id: "learn-english",
    title: "学英语",
    description: "学英语按查词翻译、AI 对话练口语、系统课程三步走：先解决看不懂，再开口练，最后系统补语法与词汇。下面的网站按顺序打开就能开始。",
    intro: "我要学英语",
    steps: [
      { label: "第一步：查词与翻译", queries: ["翻译", "词典"] },
      { label: "第二步：AI 对话练口语", queries: ["AI 对话", "对话助手"] },
      { label: "第三步：上课系统学", queries: ["英语课程", "在线课程"] },
    ],
  },
  {
    id: "design-poster",
    title: "做图设计",
    description: "做一张海报或设计图：先找灵感参考，再用在线设计工具动手做，最后补图片素材与配色。每一步的网站都可直接打开使用。",
    intro: "我要做一张海报图",
    steps: [
      { label: "第一步：找灵感", queries: ["设计作品", "作品集"] },
      { label: "第二步：在线做设计", queries: ["在线设计", "海报设计"] },
      { label: "第三步：配素材与配色", queries: ["图片素材", "配色"] },
    ],
  },
  {
    id: "generate-video",
    title: "AI 生视频",
    description: "用 AI 生成视频的完整链路：文字生成视频、图片生成视频，再配上配音与音乐。适合做短视频、漫剧与广告素材的创作者。",
    intro: "我想用 AI 生成视频",
    steps: [
      { label: "第一步：文生视频", queries: ["文生视频", "AI 视频生成"] },
      { label: "第二步：图生视频", queries: ["图生视频"] },
      { label: "第三步：配音与配乐", queries: ["配音", "AI 音乐"] },
    ],
  },
  {
    id: "learn-coding",
    title: "学编程",
    description: "学编程的入门路径：先看教程打基础，再跟系统课程学，最后刷题练手准备面试。下面的网站按学习顺序排列，零基础也能跟上。",
    intro: "我想学编程",
    steps: [
      { label: "第一步：入门教程", queries: ["编程入门", "代码学习"] },
      { label: "第二步：系统学课程", queries: ["计算机课程", "编程课程"] },
      { label: "第三步：刷题练手", queries: ["算法刷题", "面试刷题"] },
    ],
  },
  {
    id: "job-interview",
    title: "求职面试",
    description: "求职面试的备战顺序：先刷题练手，再看面经与求职攻略，最后用 AI 模拟面试练表达。每一步都有能直接打开的网站。",
    intro: "我在准备求职面试",
    steps: [
      { label: "第一步：刷题备战", queries: ["面试刷题", "算法刷题"] },
      { label: "第二步：看面经与攻略", queries: ["面试经验", "面经"] },
      { label: "第三步：AI 模拟面试", queries: ["AI 对话", "对话助手"] },
    ],
  },
  {
    id: "travel-plan",
    title: "旅行规划",
    description: "做旅行规划的三件事：订票订行程、查地图路线、找攻略与美食点评。按顺序打开下面的网站，一趟行程就能安排明白。",
    intro: "我要出去旅行做攻略",
    steps: [
      { label: "第一步：订票订行程", queries: ["火车票", "旅行"] },
      { label: "第二步：查地图路线", queries: ["地图", "路线规划"] },
      { label: "第三步：找攻略与美食", queries: ["旅游攻略", "美食点评"] },
    ],
  },
  {
    id: "mind-map",
    title: "思维导图",
    description: "画思维导图的完整用法：先用导图工具理清结构，再用白板与流程图补细节，最后让 AI 帮你整理成文。适合做笔记、备课与头脑风暴。",
    intro: "我要画一张思维导图",
    steps: [
      { label: "第一步：画思维导图", queries: ["思维导图"] },
      { label: "第二步：白板与流程图", queries: ["在线白板", "流程图"] },
      { label: "第三步：AI 整理成文", queries: ["AI 摘要", "文档摘要"] },
    ],
  },
  {
    id: "write-code",
    title: "写代码",
    description: "写代码提效的三步：让 AI 帮你生成与补全代码、查官方文档确认用法、用代码托管平台协作交付。下面的网站都是开发者日常在用的工具。",
    intro: "我要写代码做开发",
    steps: [
      { label: "第一步：AI 帮你写", queries: ["AI 编程", "代码生成"] },
      { label: "第二步：查官方文档", queries: ["官方文档", "开发文档"] },
      { label: "第三步：托管与协作", queries: ["代码托管", "开源代码"] },
    ],
  },
  {
    id: "photo-retouch",
    title: "修图美化",
    description: "修图美化的常用流程：先抠图去背景，再压缩与编辑图片，最后用 AI 修图与生图补效果。每一步都有能直接打开的在线工具。",
    intro: "我想修一张照片",
    steps: [
      { label: "第一步：抠图去背景", queries: ["抠图", "去背景"] },
      { label: "第二步：压缩与编辑", queries: ["图片无损压缩", "图片编辑"] },
      { label: "第三步：AI 修图生图", queries: ["AI 修图", "AI 生图"] },
    ],
  },
  {
    id: "meeting-notes",
    title: "会议纪要",
    description: "把会议录音变成纪要：先转成文字，再让 AI 提炼要点，最后整理成思维导图方便分发。开会多的人按这个顺序用最省时间。",
    intro: "我要整理会议纪要",
    steps: [
      // 要的是「把录音转成文字」，不是「语音合成」：后者召回 ElevenLabs 这类 TTS，方向相反。
      // 编辑锚点：讯飞听见是录音转写的常见首选，钉在本步第一位
      { label: "第一步：录音转文字", queries: ["语音转文字", "录音转文字"], pins: ["ea8739c1-4207-4723-8a39-90e76ad63306"] },
      { label: "第二步：AI 提炼要点", queries: ["会议纪要", "会议记录 AI"] },
      { label: "第三步：整理成导图", queries: ["思维导图"] },
    ],
  },
  {
    id: "make-music",
    title: "做音乐",
    description: "用 AI 做一首歌：先作曲写歌，再配上合成语音与配音。人人都能试的音乐创作流程，下面的网站打开就能开始。",
    intro: "我想做一首歌",
    steps: [
      { label: "第一步：AI 作曲写歌", queries: ["AI 音乐", "AI 作曲"] },
      { label: "第二步：配音与语音合成", queries: ["语音合成", "配音"] },
    ],
  },
  {
    id: "build-agent",
    title: "搭 AI 智能体",
    description: "搭一个 AI 智能体的三步：选搭建平台、编排自动化工作流、挑模型与数据集。适合想把重复工作交给 AI 的人。",
    intro: "我想搭一个 AI 智能体",
    steps: [
      {
        label: "第一步：选搭建平台",
        queries: ["智能体", "智能体搭建"],
        purpose: "选定适合自己场景的智能体搭建平台",
        categories: ["reg-agents-and-automation"],
        pins: ["nav-bbcdb118d8b3"],
      },
      {
        label: "第二步：编排工作流",
        queries: ["工作流搭建", "自动化工作流"],
        purpose: "把输入、调用工具与输出结果串成最短链路",
        categories: ["reg-agents-and-automation"],
      },
      {
        label: "第三步：选模型与数据集",
        queries: ["模型社区", "开源模型"],
        purpose: "按能力、协议与开源许可挑选底座模型与数据",
        categories: ["reg-models-and-datasets"],
      },
    ],
  },
  {
    id: "translate-doc",
    title: "翻译润色",
    description: "翻译一篇外文的三步：先整段翻译，再用 AI 精翻润色，最后查百科与电子书核对背景资料。学生和职场人都可直接套用。",
    intro: "我要翻译一篇外文",
    steps: [
      { label: "第一步：整段翻译", queries: ["翻译"] },
      { label: "第二步：AI 精翻润色", queries: ["长文本", "AI 对话"] },
      { label: "第三步：查背景资料", queries: ["百科", "电子书"] },
    ],
  },
  {
    id: "online-shopping",
    title: "网购购物",
    description: "网购的省心流程：先逛商城比价，再看批发拿货渠道，最后查快递物流。按这个顺序打开下面的网站，下单前先看一遍。",
    intro: "我想网购东西",
    steps: [
      { label: "第一步：逛商城比价", queries: ["电商购物", "购物"] },
      { label: "第二步：批发拿货", queries: ["批发"] },
      { label: "第三步：查快递物流", queries: ["快递", "物流"] },
    ],
  },
  {
    id: "make-resume",
    title: "做简历",
    description: "做简历找工作的三步：套模板做出一份简历、去招聘平台投递、刷题准备面试。每一步的网站都可直接打开。",
    intro: "我要做一份简历找工作",
    steps: [
      { label: "第一步：套模板做简历", queries: ["简历", "简历模板"] },
      { label: "第二步：找工作投递", queries: ["简历投递", "BOSS直聘"] },
      { label: "第三步：刷题备面试", queries: ["面试刷题", "面试经验"] },
    ],
  },
  {
    id: "data-sheets",
    title: "做表格",
    description: "做一份在线表格：先建表，再拉同事多人协作填写，最后用 AI 汇总分析。办公场景按这个顺序用最顺手。",
    intro: "我要做一份在线表格",
    steps: [
      { label: "第一步：在线建表格", queries: ["协作表格", "在线表格"] },
      { label: "第二步：多人协作填表", queries: ["在线文档", "协作"] },
      { label: "第三步：AI 汇总分析", queries: ["表格 AI", "数据分析 AI"] },
    ],
  },
  {
    id: "write-novel",
    title: "写小说",
    description: "写网络小说的起步路径：先看热门榜找灵感，再选平台投稿签约，最后用 AI 写作工具辅助成文。适合刚动笔的新作者。",
    intro: "我想写网络小说",
    steps: [
      { label: "第一步：找灵感看热门榜", queries: ["小说", "网文"], pins: ["172c6fca-b1bb-49af-aa22-14fcf08e404e"] },
      // 「投稿」这个词会把 B 站剪辑工具（简介里有「投稿通道」）和学术期刊平台一起捞进来，
      // 实测改成平台词后召回的才是番茄/飞卢/晋江/七猫这一批小说站（2026-12-04 复测）。
      { label: "第二步：选平台投稿签约", queries: ["小说平台", "网文平台"], pins: ["nav-bad514336826"] },
      { label: "第三步：AI 辅助写作", queries: ["AI 写作", "写作助手"] },
    ],
  },
  {
    id: "exam-prep",
    title: "考公考研",
    description: "考公考研的备考顺序：先查官方公告与报名，再学系统课程，最后刷题与模考。每一步都从下面的网站按顺序打开即可。",
    intro: "我在准备考公考研",
    steps: [
      { label: "第一步：查公告与报名", queries: ["公务员考试", "考研"] },
      { label: "第二步：学系统课程", queries: ["公考培训", "考研网课"] },
      { label: "第三步：刷题与模考", queries: ["题库", "刷题"] },
    ],
  },
  {
    id: "gov-service",
    title: "政务办事",
    description: "查政务、办社保医保、查税务发票与购票寄件的三步入口：优先汇集政府与公共服务官方入口（第 3 步含购票与快递寄递官网），具体费用与域名后缀请以打开后的官网页面为准。",
    intro: "我要查政务办社保",
    steps: [
      {
        label: "第一步：全国政务与政策查询",
        queries: ["国家政务", "中国政府网"],
        purpose: "先从官方总入口核实办事材料与跨省通办路径",
        categories: ["reg-government-affairs"],
        pins: ["nav-d50d05676f74", "nav-9091518d1b44"],
      },
      {
        label: "第二步：社保医保与税务办理",
        queries: ["社保", "医保"],
        purpose: "直达人社社保、医保局与税务官方查询办理入口",
        categories: ["reg-government-affairs"],
        pins: ["nav-e37f051563b4", "nav-afd6d4d87e3a"],
      },
      {
        label: "第三步：出行购票与快递查询",
        queries: ["12306", "顺丰速运"],
        purpose: "办理完毕后直达官方购票或证件寄递查询",
        categories: ["reg-transit-and-mobility"],
        pins: ["nav-d9f255845165", "nav-fd71b93480c0"],
      },
    ],
  },
  {
    id: "elder-life",
    title: "长辈日常直达",
    description: "给父母和长辈准备的三步常用入口：查社保医保走官方平台、出门看天气买火车票、休闲看短剧与影视（部分免费，会员按平台页面为准），可配合长辈模式（20px 特大字）一步直达。",
    intro: "给爸妈准备常用网址",
    steps: [
      {
        label: "第一步：办社保查医保",
        queries: ["社保", "国家政务"],
        purpose: "直达国家官方平台，查社保、医保更安心",
        categories: ["reg-government-affairs"],
        pins: ["nav-d50d05676f74", "nav-e37f051563b4"],
      },
      {
        label: "第二步：查天气买车票",
        queries: ["天气预报", "12306"],
        purpose: "出门前看天气预报，买火车票走官方 12306",
        categories: ["reg-weather-and-environment", "reg-transit-and-mobility"],
        pins: ["nav-585fa0c618e7", "nav-d9f255845165"],
      },
      {
        label: "第三步：看短剧与影视",
        queries: ["短剧", "影视"],
        purpose: "休闲看短剧与长视频，收费规则以平台页面为准",
        categories: ["reg-short-drama-free", "reg-long-video"],
        pins: ["nav-557388e01d50", "nav-8652182b18e7"],
      },
    ],
  },
];

/**
 * 场景包的「展示元数据」（2026-12-03 场景包增强）：
 * 分类、成本、门槛、排序权重与每步衔接贴士。
 *
 * 为什么放中枢而不是前端：场景清单的单一事实源一直是 SCENE_PACKS（前端不许
 * 手抄第二份）。分类/成本/门槛属于「这个场景是什么」的编辑事实，和 title、
 * description 同级，放前端就又造了一份会漂移的清单；因此随 /api/scenes 一起
 * 下发，前端只做呈现。
 *
 * 口径纪律：
 *  - cost 只描述「多数工具是否需要付费」，不承诺某站今天免费（价格会变）；
 *  - level 是上手门槛，不是难度排名；
 *  - weight 只用于索引页默认排序（编辑设定的热度），不是真实点击数据；
 *  - stepTips 与 steps 一一对应（可留 null），是步骤之间的衔接/避坑提示。
 */
export type SceneGroupId = "ai" | "office" | "media" | "study" | "life";
export type SceneCost = "free" | "mixed" | "paid";
export type SceneLevel = "starter" | "quick" | "pro";

export interface SceneGroup {
  id: SceneGroupId;
  title: string;
}

/** 索引页分类 Tab 的固定顺序（与前端呈现顺序一致） */
export const SCENE_GROUPS: SceneGroup[] = [
  { id: "ai", title: "AI 创作" },
  { id: "office", title: "职场办公" },
  { id: "media", title: "内容媒体" },
  { id: "study", title: "学习编程" },
  { id: "life", title: "生活娱乐" },
];

export interface SceneMeta {
  group: SceneGroupId;
  cost: SceneCost;
  level: SceneLevel;
  /** 编辑设定的热度权重，仅用于默认排序 */
  weight: number;
  /** 每步的衔接/避坑提示，长度与 steps 对齐，可留 null */
  stepTips?: Array<string | null>;
}

export const SCENE_META: Record<string, SceneMeta> = {
  "make-drama": {
    group: "ai",
    cost: "paid",
    level: "pro",
    weight: 5,
    stepTips: [
      "先定「3 分钟一集、每集一个反转」，剧集长度定下来，后面生成视频的镜头数才不会失控。",
      "固定 2–3 个角色主视角参考图，跨集复用同一张图，人物才不会「换脸」。",
      "每步生成 2–4 个 5–8 秒的短片段再拼，比一次生成整段成功率高。",
      null,
      "剪辑时先对齐配音轨，再按语音断句切画面，口型对不上就不强求。",
      "发布前先看平台的原创与 AIGC 标注要求，避免上架后被下架重来。",
    ],
  },
  "make-manga-drama": {
    group: "ai",
    cost: "paid",
    level: "pro",
    weight: 3,
    stepTips: [
      "优先挑已完结、题材标签清晰的小说，改成漫剧时不用自己补设定。",
      "先做 1 集样片验证画风与节奏，再批量生产，返工成本最低。",
      "配音按角色分轨保存，后面换配音或改台词时不用重剪。",
      null,
    ],
  },
  "generate-video": {
    group: "ai",
    cost: "paid",
    level: "pro",
    weight: 4,
    stepTips: [
      "提示词里写清「主体 + 动作 + 镜头 + 风格」，比堆形容词更容易出稳定画面。",
      "图生视频优先用构图干净的单主体图，背景越杂越容易糊。",
      null,
    ],
  },
  "make-music": { group: "ai", cost: "paid", level: "pro", weight: 2 },
  "build-agent": {
    group: "ai",
    cost: "paid",
    level: "pro",
    weight: 3,
    stepTips: [
      "先用一句话写清「谁在什么情况下要用它、最后产出什么」，再挑平台，能省掉一半试错。",
      "工作流先跑通一条最短链路（一个输入 → 一个输出），再往上加分支。",
      null,
    ],
  },

  "make-ppt": {
    group: "office",
    cost: "mixed",
    level: "quick",
    weight: 5,
    stepTips: [
      "先定页数和每页一句话结论，再去找模板，比先逛模板站省时间。",
      "整套用同一个模板和字体族，比每页换风格更像一份成稿。",
      "配图只用能商用的素材并记下出处；图标统一线宽和颜色，全套只用一种图标风格。",
    ],
  },
  "data-sheets": {
    group: "office",
    cost: "mixed",
    level: "quick",
    weight: 3,
    stepTips: [
      "先定表头和每列填什么，再拉人进来；表头定不下来，后面汇总全是返工。",
      "给协作者只开编辑自己那几列的权限，关键列锁定，避免误删公式。",
      "汇总前先查空值和重复行，再让 AI 分析；脏数据喂出来的结论不能直接汇报。",
    ],
  },
  "meeting-notes": {
    group: "office",
    cost: "mixed",
    level: "quick",
    weight: 3,
    stepTips: [
      "转写前标清发言人，AI 提炼时才能分清「谁承诺了什么」。",
      "贴这段模板给 AI：「按 结论 / 待办 / 负责人 / 截止时间 四栏整理，没提到就写未提及」。",
      "导图只留一级议题，细节留在原文，分发时更好扫。",
    ],
  },
  "translate-doc": { group: "office", cost: "mixed", level: "quick", weight: 2 },
  "make-resume": {
    group: "office",
    cost: "mixed",
    level: "quick",
    weight: 4,
    stepTips: [
      "一份简历只服务一个岗位方向，把 JD 里的关键词原样写进经历，过筛率最高。",
      "投递前按岗位改一版文件名和开头三行，同一份简历海投所有岗位回复率最低。",
      "刷题只刷目标岗位的高频题，错题记下原话答案，面试前只看错题本。",
    ],
  },
  "job-interview": { group: "office", cost: "mixed", level: "starter", weight: 2 },
  "mind-map": { group: "office", cost: "mixed", level: "quick", weight: 2 },

  "edit-video": {
    group: "media",
    cost: "mixed",
    level: "quick",
    weight: 5,
    stepTips: [
      "先写一句话钩子（前 3 秒说什么），再展开脚本；钩子定不下来就换选题。",
      "素材先备齐再开剪；AI 生成只补缺的镜头，不整条依赖生成。",
      "先粗剪出时间线再精修转场，边剪边改结构最费时间。",
      "字幕逐句校对人名与数字，自动字幕错字是掉粉重灾区。",
      "封面只放一句大字 + 一个主体，缩小到手机列表尺寸还能读清才算过。",
      "发布后 2 小时看完播与评论，把问题记进下一条的选题清单。",
    ],
  },
  "design-poster": { group: "media", cost: "mixed", level: "starter", weight: 2 },
  "photo-retouch": { group: "media", cost: "mixed", level: "quick", weight: 2 },
  "write-novel": {
    group: "media",
    cost: "mixed",
    level: "starter",
    weight: 2,
    stepTips: [
      "先看目标平台的热门榜前 50 名，记下题材、开篇套路与更新节奏，再动笔。",
      "投稿前先读平台的签约与分成条款，存稿 10 万字以上再谈签约更从容。",
      null,
    ],
  },

  "write-paper": {
    group: "study",
    cost: "mixed",
    level: "starter",
    weight: 3,
    stepTips: [
      "先搜综述论文理清脉络，再按参考文献顺藤摸瓜查一手文献。",
      "写初稿先搭二级标题和每段一句话论点，润色放到结构定稿后。",
      "提交查重只认学校/期刊指定的官方或授权入口，注意隐私保护。",
    ],
  },
  "learn-english": { group: "study", cost: "mixed", level: "starter", weight: 3 },
  "learn-coding": { group: "study", cost: "mixed", level: "starter", weight: 2 },
  "write-code": { group: "study", cost: "mixed", level: "pro", weight: 2 },
  "exam-prep": { group: "study", cost: "mixed", level: "starter", weight: 2 },

  "watch-drama": {
    group: "life",
    cost: "mixed",
    level: "starter",
    weight: 3,
    stepTips: [
      "看短剧前留意页面是否标注「看广告免费」或「会员解锁」，避免误购。",
      "长剧与电影建议认准官方正版视频平台，画质与字幕更稳定。",
    ],
  },
  "travel-plan": { group: "life", cost: "mixed", level: "starter", weight: 2 },
  "online-shopping": { group: "life", cost: "mixed", level: "starter", weight: 2 },
  "gov-service": {
    group: "life",
    cost: "mixed",
    level: "starter",
    weight: 4,
    stepTips: [
      "核对浏览器地址栏域名是否为 .gov.cn 官方后缀，谨防收费代办或山寨站。",
      "跨省异地医保与社保查询通常需实名认证，请只在官方门户操作。",
      "纸质材料寄递和车票改签同样建议通过快递官网或铁路 12306 完成。",
    ],
  },
  "elder-life": {
    group: "life",
    cost: "mixed",
    level: "starter",
    weight: 4,
    stepTips: [
      "可配合首页「长辈」个人空间一键切换 20px 特大字，查社保医保更省眼。",
      "遇到短信链接声称「退票改签」不要点，直接从这里打开 12306 核实。",
      "短剧或视频平台若弹出自动续费，提醒长辈先关闭免密支付。",
    ],
  },
};

/** 未登记的 id 兜底：不编造分类，落到「生活娱乐」并给中性默认值（新增场景不会崩页面） */
const SCENE_META_FALLBACK: SceneMeta = { group: "life", cost: "mixed", level: "starter", weight: 0 };

/**
 * 按 id 取场景元数据；未登记的 id 返回生活娱乐兜底，不抛错。
 * @param id 场景 id
 * @returns 该场景的元数据（分组/费用/难度/权重）
 */
export function sceneMetaOf(id: string): SceneMeta {
  return (Object.hasOwn(SCENE_META, id) ? SCENE_META[id] : undefined) ?? SCENE_META_FALLBACK;
}

/**
 * 按 id 取场景包；id 为空或未登记返回 null。
 * @param id 场景包 id
 * @returns 场景包或 null
 */
export function scenePackById(id: string | undefined | null): ScenePack | null {
  if (!id) return null;
  return SCENE_PACKS.find((s) => s.id === id) ?? null;
}

/**
 * 把站点行转成找站结果：引用字段取自 citationOfSite，再补分类与推荐理由。
 * @param site 站点行
 * @param reason 推荐该站的理由
 * @returns 找站结果（含引用字段、分类 id 与理由）
 */
export function finderSiteOf(site: Site, reason: string): FinderSite {
  const c = citationOfSite(site);
  return { ...c, categoryId: site.categoryId, reason };
}

/** 本地兜底理由：不走模型时也不能只甩链接，要说清「这是什么、归哪类」 */
export function localReasonOf(site: Site, categoryTitle?: string): string {
  const desc = (site.description ?? "").trim();
  const cat = categoryTitle ? `属于「${categoryTitle}」分类` : "";
  if (desc && cat) return `${desc}（${cat}）`;
  if (desc) return desc;
  if (cat) return cat;
  return "站内收录站点，可直接打开使用";
}

export interface ModelPick {
  siteId: string;
  reason?: string;
}

/**
 * 校验模型给出的挑站结果：只保留 candidate 集内的 siteId，按模型顺序去重，
 * 理由截断到一句。模型编造的 id 在这里静默丢弃——调用方用 dropped 数记观测。
 */
export function validateModelPicks(
  raw: unknown,
  candidates: readonly CopilotCitation[],
  maxReasonChars = 60,
): { picks: ModelPick[]; dropped: number } {
  const allowed = new Set(candidates.map((c) => c.siteId));
  const seen = new Set<string>();
  const picks: ModelPick[] = [];
  let dropped = 0;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { picks?: unknown }).picks)
      ? ((raw as { picks: unknown[] }).picks as unknown[])
      : [];
  for (const item of list) {
    if (!item || typeof item !== "object") { dropped += 1; continue; }
    const siteId = (item as { siteId?: unknown }).siteId;
    if (typeof siteId !== "string" || !allowed.has(siteId) || seen.has(siteId)) {
      dropped += 1;
      continue;
    }
    seen.add(siteId);
    const reasonRaw = (item as { reason?: unknown }).reason;
    const reason = typeof reasonRaw === "string" ? reasonRaw.replace(/\s+/g, " ").trim().slice(0, maxReasonChars) : "";
    picks.push({ siteId, ...(reason ? { reason } : {}) });
  }
  return { picks, dropped };
}

/**
 * 无结果/降级时的分类入口建议：优先标题与需求有字面交集的分类，
 * 没有交集时给站点最多的几个一级分类——目标是让访客下一步有地方点，
 * 而不是对着一句「暂未收录」离开。
 */
export function suggestCategories<T extends { id: string; title: string; parentId?: string | null; slug?: string | null }>(
  categories: readonly T[],
  query: string,
  counts?: ReadonlyMap<string, number>,
  limit = 3,
): Array<{ id: string; title: string; slug: string | null }> {
  const q = query.trim();
  const matched = q
    ? categories.filter((c) => c.title.includes(q) || (q.length >= 2 && q.includes(c.title)))
    : [];
  const pool = matched.length > 0
    ? matched
    : [...categories]
        .filter((c) => !c.parentId)
        .sort((a, b) => (counts?.get(b.id) ?? 0) - (counts?.get(a.id) ?? 0));
  return pool.slice(0, limit).map((c) => ({ id: c.id, title: c.title, slug: c.slug ?? null }));
}
