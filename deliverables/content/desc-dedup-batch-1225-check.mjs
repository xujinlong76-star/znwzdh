#!/usr/bin/env node
/** W976 核验：重复描述18组/53行 + 主语缺失17条（并集55站）去重改写数据稿。纯 Node + node:sqlite readOnly。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const dbPath = process.env.NAVHUB_DB || [path.join(root, 'data/navhub.db'), path.resolve(root, '../源码镜像/data/navhub.db')].find(p => fs.existsSync(p));
if (!dbPath) { console.error('DB_NOT_FOUND'); process.exit(2); }
const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db.prepare('select id,title,url,description from sites where deleted_at is null').all();
const byId = new Map(rows.map(r => [r.id, r]));
const existing = new Set(rows.map(r => (r.description || '').trim()).filter(Boolean));
const freq = new Map();
for (const r of rows) { const d = (r.description || '').trim(); if (d) freq.set(d, (freq.get(d) || 0) + 1); }
const dupGroups = [...freq.entries()].filter(([, c]) => c >= 2).map(([d]) => d);
const dupIds = new Set(rows.filter(r => dupGroups.includes((r.description || '').trim())).map(r => r.id));
const shiIds = new Set(rows.filter(r => (r.description || '').trim().startsWith('是')).map(r => r.id));
const targetIds = new Set([...dupIds, ...shiIds]);

// Top30 批次文案快照（batch2 @ 409846ebc、batch3 @ 07fb2baeb、batch4 @ 10eefd4bf）
const PREV = ["综合网购与数字服务入口","亚马逊官网提供图书、数码、家居等商品选购，以及会员配送与数字内容入口；商品详情、运费和售后规则以各站点页面展示为准，部分服务需注册账号后使用。","代码托管与开源协作平台","GitHub 以 Git 仓库托管为核心，提供代码评审、议题跟踪、项目看板与自动化工作流，个人与团队可据此协作开发；公开仓库可直接浏览，私有仓库与团队功能需注册并依套餐权限使用。","云端编码环境","GitHub Codespaces 在浏览器或编辑器中提供预配置的云端开发环境，可直接打开仓库、运行代码与调试，并按需调整计算规格；可用时长与计费方式按账号套餐和仓库所属计划执行。","综合网购与商品比价平台","淘宝覆盖服饰、数码、家居与食品等日常消费类目，个人店铺与品牌店铺并存，支持购物车结算、物流查询与售后服务；浏览商品无需登录，下单和退款需登录账号并按交易页面规则办理。","日程安排与会议提醒","Google 日历用于创建日程、设置提醒与发送会议邀请，可与邮箱联系人和视频会议入口联动，并支持按日、周、月视图查看安排；共享与多端同步需登录 Google 账号后使用。","中文百科词条检索","百度百科收录人物、机构、地点与科技概念等中文词条，可查看释义、参考资料与编辑历史；条目由用户协作编写并标注引用来源，涉及时效或争议内容建议对照原始资料核实。","网页快照与数字资料档案","Internet Archive 保存网页历史快照、图书、音视频与软件等公开数字资料，支持按关键词和时间范围检索；部分资料受版权或借阅规则限制，下载与在线阅览权限以条目页说明为准。","开源模型与数据集社区","Hugging Face 提供开源模型权重、数据集与演示空间的托管和检索，支持在线体验、版本管理与接口调用；部分模型与数据集附带许可条件，商用前需查看仓库内的许可证与使用说明。","视频生成服务停用说明入口","OpenAI Sora 条目当前指向官方停用说明页，提供内容导出与退款等相关信息；如需了解视频生成服务的最新状态或后续安排，请以 OpenAI 官网公告为准，本页不再提供在线生成功能。","自由内容百科全书","维基百科是由志愿者协作编写的自由内容百科，中文版按主题、分类与词条检索知识条目，并展示编辑历史与来源引用；条目质量和时效性随编辑状态变化，引用时建议核对文末参考资料。","国际公共卫生信息与指南","世界卫生组织官网发布全球传染病监测、健康统计、诊疗与防控指南及成员国的公共卫生公告，资料多以英文为主并附部分中文页面；具体建议与疫情数据以官方最新公告与数据集为准。","万维网技术标准与规范","W3C 制定并公开 HTML、CSS、无障碍等 Web 技术标准，提供工作组动态、规范草案、候选推荐标准与实施资料；开发者查阅时请留意文档版本状态，正式推荐标准与工作草案的适用阶段不同。","文件云存储与分享","百度网盘用于上传备份文档、照片与视频，整理文件夹并生成提取码分享链接，支持在线预览与多端同步；免费空间、传输速率与会员权益依账号套餐变化，具体额度以账户页面显示为准。","Python 官方语言与文档门户","Python 官网提供解释器下载、语言参考、标准库文档、教程与版本发布说明，是脚本开发、数据处理与服务端开发的入口；安装时请按操作系统选择受支持的版本，旧版本停止维护后不再接收安全更新。","网站流量与事件分析","Google Analytics 用于统计访问量、用户来源、页面停留与转化事件，支持按维度拆分报表并配置目标追踪；部署需按隐私法规取得相应同意并配置数据流，数据延迟与采样规则以后台说明为准。","云端架构模式参考目录","该目录整理缓存、重试、熔断、队列与分区等分布式系统常见设计模式，逐条说明适用场景、取舍与 Azure 实现参考；内容属于架构方法论资料，具体服务限额与计费需另查对应产品文档。","协同办公与云盘套件","Google Workspace 将邮箱、在线文档、表格、幻灯片与云盘整合在同一账号体系下，支持多人实时协作、权限分享与会议联动；个人版与企业版的存储配额和管理功能不同，以所选套餐为准。","支付与生活服务入口","支付宝提供转账付款、水电缴费、出行乘车与理财等生活服务入口，也承载各类小程序与政务民生服务；使用付款与理财功能需完成实名认证，活动规则与手续费以页面实时提示为准。","腾讯内容创作与分发平台","企鹅号面向创作者与机构提供图文、视频内容的发布、审核与多端分发管理，并展示阅读数据与收益结算入口；开通权益和分成规则以平台后台公告为准，发布内容需遵守版权与社区规范。","气象海洋与气候数据机构","美国国家海洋和大气管理局官网发布天气预报、飓风追踪、海洋观测与气候数据集，并提供渔政与航海相关公告；观测资料以英文为主，数据更新时间与下载许可按各数据集页面标注执行。","短视频与直播社区","快手提供短视频浏览、直播互动与电商购物入口，内容覆盖生活记录、才艺表演与商品讲解；网页端可看部分公开内容，发布作品、关注互动与下单需登录账号，活动规则以站内页面为准。","国际经济与合作研究组织","经合组织官网发布成员国经济展望、教育评估、产业与税收政策研究报告及跨国统计数据库，资料以英文和法文为主；报告观点与指标口径以各出版物原文及数据说明为准。","按兴趣分区的主题论坛","百度贴吧以关键词汇聚主题吧，用户可检索历史帖子、参与讨论、发帖回帖并关注吧内动态；浏览多数内容无需登录，发帖、私信与签到需登录百度账号，各吧管理规则以吧内公告为准。","开源多模型聊天与智能体框架","LobeChat 仓库提供可自托管的开源聊天界面与智能体协作能力，支持接入多种模型服务并管理插件与知识库；部署与模型密钥需自行配置，具体功能与许可条件以仓库说明和发布版本为准。","VS Code 编程助手与 MCP 扩展","Roo Code 仓库介绍面向 VS Code 的 AI 编程助手及其 MCP 工具扩展方式，可辅助代码编写、重构与仓库内任务执行；官方仓库已归档停止维护，使用时请留意分支状态与许可说明。","本地 JSON 模拟 REST 接口","JSON Server 可用一份 JSON 文件快速启动本地 REST 风格接口，支持增删改查与简单筛选，适合前端联调与原型验证；项目定位为开发测试用途，生产部署前需自行评估鉴权与持久化方案。","Prometheus SLO 规则生成器","Sloth 根据 YAML 编写的服务等级目标配置生成 Prometheus 多窗口多燃烧率告警规则，便于统一 SLI 与错误预算口径；生成结果需结合现有监控体系核对指标名称与采集频率后上线。","轻量 React 状态管理库","Zustand 提供基于 hooks 的轻量状态管理方案，无需外层 Provider 即可在组件中读写 store，并支持中间件扩展持久化与调试；具体 API 与 TypeScript 用法以仓库文档和对应版本为准。","MCP 服务开源清单","该仓库汇总社区维护的 MCP 服务实现与相关工具，按类别列出项目链接和简要说明，便于查找模型上下文协议的服务端参考；条目由社区贡献，维护状态与安全边界需逐个仓库自行核查。","离线批量图片与 PDF 文字识别","Umi-OCR 提供本地离线运行的批量文字识别能力，支持截图、图片与 PDF 文档提取文字并导出结果；无需上传文件到外部服务，识别语言包与系统依赖以仓库发行说明为准。"];
const prev = new Set(PREV);

const data = JSON.parse(fs.readFileSync(path.join(dir, 'desc-dedup-batch-1225.json'), 'utf8'));
const items = data.items || [];
const ban = /最好|最佳|最强|必备|第一|排名|评分|顶级|唯一|最大|首选|绝对|权威|领先/;
let fail = 0;
console.log('DB=' + dbPath + ' ACTIVE=' + rows.length + ' DUP_GROUPS=' + dupGroups.length + ' DUP_ROWS=' + dupIds.size + ' SHI_ROWS=' + shiIds.size + ' UNION=' + targetIds.size + ' PREV_TEXTS=' + prev.size);
if (dupGroups.length !== 18 || dupIds.size !== 53 || shiIds.size !== 17 || targetIds.size !== 55) { console.log('BASELINE_MISMATCH'); fail++; }
if (items.length !== 55) { console.log('COUNT_FAIL=' + items.length); fail++; }
const seenIds = new Set(), seenPurpose = new Set(), seenDetail = new Set();
const byGroup = new Map();
for (const it of items) {
  const src = byId.get(it.siteId);
  const pl = [...it.purpose].length, dl = [...it.detail].length;
  const subjectOk = !/^是/.test(it.purpose) && !/^是/.test(it.detail);
  const banOk = !ban.test(it.purpose) && !ban.test(it.detail);
  const dupOk = !existing.has(it.purpose) && !existing.has(it.detail) && !dupGroups.includes(it.purpose) && !dupGroups.includes(it.detail) && !prev.has(it.purpose) && !prev.has(it.detail) && !seenPurpose.has(it.purpose) && !seenDetail.has(it.detail);
  const srcOk = !!src && src.title === it.title && src.url === it.url && src.description === it.oldDescription;
  const coverOk = targetIds.has(it.siteId) && !seenIds.has(it.siteId);
  const grpOk = !!it.group && (it.group === 'shi-only' || /^dup-([1-9]|1[0-8])$/.test(it.group));
  const ok = pl <= 30 && dl >= 30 && subjectOk && banOk && dupOk && srcOk && coverOk && grpOk;
  if (!ok) fail++;
  seenIds.add(it.siteId); seenPurpose.add(it.purpose); seenDetail.add(it.detail);
  if (!byGroup.has(it.group)) byGroup.set(it.group, []);
  byGroup.get(it.group).push(it.detail);
  console.log(`${it.group} ${it.siteId} ${it.title} purpose=${pl} detail=${dl} subjectOk=${subjectOk} banOk=${banOk} dupOk=${dupOk} srcOk=${srcOk} coverOk=${coverOk} ${ok ? 'PASS' : 'FAIL'}`);
}
if (seenIds.size !== targetIds.size) { console.log('COVERAGE_FAIL=' + seenIds.size + '/' + targetIds.size); fail++; }
let groupDup = 0;
for (const [g, ds] of byGroup) { if (new Set(ds).size !== ds.length) { console.log('GROUP_DUP_FAIL=' + g); groupDup++; } }
console.log('GROUPS=' + byGroup.size + ' GROUP_DUP=' + groupDup + ' UNIQUE_PURPOSE=' + seenPurpose.size + ' UNIQUE_DETAIL=' + seenDetail.size);
console.log('TOTAL=' + items.length + ' FAIL=' + (fail + groupDup));
db.close();
process.exit(fail === 0 && groupDup === 0 && items.length === 55 ? 0 : 1);