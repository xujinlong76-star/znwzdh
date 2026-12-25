#!/usr/bin/env node
/** W949 核验：Top30 第11-20条描述数据稿，校验条数/字数/主语完整/禁词/与现有描述及 batch2 无完全重复。纯 Node + node:sqlite readOnly。 */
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
const dupGroups = new Set([...freq.entries()].filter(([, c]) => c >= 2).map(([d]) => d));

// batch2 文案快照（feat/dsh-top30-copy-batch2-1225 @ 409846ebc，避免跨 worktree 依赖）
const BATCH2 = ["综合网购与数字服务入口","亚马逊官网提供图书、数码、家居等商品选购，以及会员配送与数字内容入口；商品详情、运费和售后规则以各站点页面展示为准，部分服务需注册账号后使用。","代码托管与开源协作平台","GitHub 以 Git 仓库托管为核心，提供代码评审、议题跟踪、项目看板与自动化工作流，个人与团队可据此协作开发；公开仓库可直接浏览，私有仓库与团队功能需注册并依套餐权限使用。","云端编码环境","GitHub Codespaces 在浏览器或编辑器中提供预配置的云端开发环境，可直接打开仓库、运行代码与调试，并按需调整计算规格；可用时长与计费方式按账号套餐和仓库所属计划执行。","综合网购与商品比价平台","淘宝覆盖服饰、数码、家居与食品等日常消费类目，个人店铺与品牌店铺并存，支持购物车结算、物流查询与售后服务；浏览商品无需登录，下单和退款需登录账号并按交易页面规则办理。","日程安排与会议提醒","Google 日历用于创建日程、设置提醒与发送会议邀请，可与邮箱联系人和视频会议入口联动，并支持按日、周、月视图查看安排；共享与多端同步需登录 Google 账号后使用。","中文百科词条检索","百度百科收录人物、机构、地点与科技概念等中文词条，可查看释义、参考资料与编辑历史；条目由用户协作编写并标注引用来源，涉及时效或争议内容建议对照原始资料核实。","网页快照与数字资料档案","Internet Archive 保存网页历史快照、图书、音视频与软件等公开数字资料，支持按关键词和时间范围检索；部分资料受版权或借阅规则限制，下载与在线阅览权限以条目页说明为准。","开源模型与数据集社区","Hugging Face 提供开源模型权重、数据集与演示空间的托管和检索，支持在线体验、版本管理与接口调用；部分模型与数据集附带许可条件，商用前需查看仓库内的许可证与使用说明。","视频生成服务停用说明入口","OpenAI Sora 条目当前指向官方停用说明页，提供内容导出与退款等相关信息；如需了解视频生成服务的最新状态或后续安排，请以 OpenAI 官网公告为准，本页不再提供在线生成功能。","自由内容百科全书","维基百科是由志愿者协作编写的自由内容百科，中文版按主题、分类与词条检索知识条目，并展示编辑历史与来源引用；条目质量和时效性随编辑状态变化，引用时建议核对文末参考资料。"];
const batch2 = new Set(BATCH2);

const data = JSON.parse(fs.readFileSync(path.join(dir, 'top30-copy-batch3-1225.json'), 'utf8'));
const items = data.items || [];
const ban = /最好|最佳|最强|必备|第一|排名|评分|顶级|唯一|最大|首选|绝对|权威|领先/;
let fail = 0;
console.log('DB=' + dbPath + ' ACTIVE=' + rows.length + ' DUP_DESC_GROUPS=' + dupGroups.size + ' BATCH2_TEXTS=' + batch2.size);
if (items.length !== 10) { console.log('COUNT_FAIL=' + items.length); fail++; }
for (const it of items) {
  const src = byId.get(it.siteId);
  const pl = [...it.purpose].length, dl = [...it.detail].length;
  const subjectOk = !/^是/.test(it.purpose) && !/^是/.test(it.detail);
  const banOk = !ban.test(it.purpose) && !ban.test(it.detail);
  const dupOk = !existing.has(it.purpose) && !existing.has(it.detail) && !dupGroups.has(it.purpose) && !dupGroups.has(it.detail) && !batch2.has(it.purpose) && !batch2.has(it.detail);
  const srcOk = !!src && src.title === it.title && src.url === it.url && src.description === it.oldDescription;
  const rankOk = it.rank >= 11 && it.rank <= 20;
  const ok = pl <= 30 && dl >= 30 && subjectOk && banOk && dupOk && srcOk && rankOk;
  if (!ok) fail++;
  console.log(`${it.rank} ${it.siteId} ${it.title} purpose=${pl} detail=${dl} subjectOk=${subjectOk} banOk=${banOk} dupOk=${dupOk} srcOk=${srcOk} rankOk=${rankOk} ${ok ? 'PASS' : 'FAIL'}`);
}
console.log('TOTAL=' + items.length + ' FAIL=' + fail);
db.close();
process.exit(fail === 0 && items.length === 10 ? 0 : 1);