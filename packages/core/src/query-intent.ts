import { levenshteinDistance } from "./taxonomy-governance.ts";

/**
 * 搜索意图与分面修饰符规则
 */
export interface FacetIntentRule {
  pattern: RegExp;
  facetKey: string;
  facetValue: string;
  label: string;
}

export interface MatchedFacetModifier {
  word: string;
  facetKey: string;
  facetValue: string;
  label: string;
}

export interface ParsedFacetedQuery {
  rawQuery: string;
  cleanedQuery: string;
  inferredFacets: Record<string, string[]>;
  matchedModifiers: MatchedFacetModifier[];
  inferredTag?: string;
  inferredCategory?: string;
  excludedTerms?: string[];
  exactPhrases?: string[];
  /** 任务约束槽位（战略轮次3）：只解析回显，未核验事实不硬过滤 */
  conditions?: TaskConditions;
}

export interface TaskConditions {
  budgetCnyMax?: number;
  regionIntent?: "cn_direct";
  commercialIntent?: boolean;
  labels: string[];
}

/**
 * 结构化分面别名映射
 */
const STRUCTURED_FACET_KEYS: Record<string, string> = {
  pricing: "pricing",
  计费: "pricing",
  platform: "platform",
  平台: "platform",
  form: "form",
  形态: "form",
  language: "language",
  lang: "language",
  语言: "language",
};

/**
 * 受控分面意图识别规则表
 * 英文词使用 \\b 词边界保护，防止误伤（如 mac 误伤 machine、cli 误伤 client）
 */
export const FACET_INTENT_RULES: FacetIntentRule[] = [
  // 计费分面 (Pricing)
  { pattern: /(?:开源|open[- ]?source)/i, facetKey: "pricing", facetValue: "open_source", label: "开源免费" },
  { pattern: /(?:完全免费|免费|\bfree\b)/i, facetKey: "pricing", facetValue: "free", label: "免费" },
  { pattern: /(?:商业付费|商业版|付费|收费|\bpaid\b)/i, facetKey: "pricing", facetValue: "paid", label: "商业付费" },
  { pattern: /(?:免费增值|\bfreemium\b)/i, facetKey: "pricing", facetValue: "freemium", label: "免费增值" },

  // 运行平台分面 (Platform)
  { pattern: /(?:macOS|苹果端|\bmac\b)/i, facetKey: "platform", facetValue: "macos", label: "macOS" },
  { pattern: /(?:windows端|\bwindows\b|\bwin\b)/i, facetKey: "platform", facetValue: "windows", label: "Windows" },
  { pattern: /(?:linux端|\blinux\b)/i, facetKey: "platform", facetValue: "linux", label: "Linux" },
  { pattern: /(?:ios端|\bios\b|iphone|ipad)/i, facetKey: "platform", facetValue: "ios", label: "iOS" },
  { pattern: /(?:android端|安卓端|安卓|\bandroid\b)/i, facetKey: "platform", facetValue: "android", label: "Android" },
  { pattern: /(?:网页版|在线版|浏览器版|网页|在线|\bweb\b)/i, facetKey: "platform", facetValue: "web", label: "Web 网页端" },
  { pattern: /(?:浏览器插件|chrome插件|插件|扩展|\bextension\b)/i, facetKey: "platform", facetValue: "extension", label: "扩展插件" },

  // 产品形态分面 (Form)
  { pattern: /(?:命令行工具|命令行|\bcli\b)/i, facetKey: "form", facetValue: "cli", label: "命令行工具" },
  { pattern: /(?:开发者api|开发包|\bapi\b|\bsdk\b)/i, facetKey: "form", facetValue: "api", label: "API / SDK" },
  { pattern: /(?:自托管|私有化部署|私有部署|self[- ]?hosted|docker部署)/i, facetKey: "form", facetValue: "self_hosted", label: "自托管" },
  { pattern: /(?:桌面客户端|桌面软件|桌面端|\bdesktop\b)/i, facetKey: "form", facetValue: "desktop", label: "桌面端" },
  { pattern: /(?:开发框架|组件库|代码库|\blibrary\b)/i, facetKey: "form", facetValue: "library", label: "代码库" },

  // 语言支持分面 (Language)
  { pattern: /(?:中文界面|中文版|汉化|支持中文)/i, facetKey: "language", facetValue: "zh", label: "中文" },
  { pattern: /(?:英文版|英文界面|\benglish\b)/i, facetKey: "language", facetValue: "en", label: "英文" },
];

/**
 * 从原始搜索查询串中智能析取显式分面意图修饰符，并返回清洗后的核心查询词与推断分面
 */
export function parseFacetedQuery(raw: string): ParsedFacetedQuery {
  const rawTrimmed = (raw ?? "").trim();
  if (!rawTrimmed) {
    return { rawQuery: "", cleanedQuery: "", inferredFacets: {}, matchedModifiers: [] };
  }

  let working = rawTrimmed;
  const inferredFacets: Record<string, string[]> = {};
  const matchedModifiers: MatchedFacetModifier[] = [];
  let inferredTag: string | undefined;
  let inferredCategory: string | undefined;
  const excludedTerms: string[] = [];
  const exactPhrases: string[] = [];

  // 1. 精确短语提取: "quoted phrase" 或 “quoted phrase”
  working = working.replace(/(?:^|\s)["“]([^"”]{1,200})["”](?=\s|$)/g, (_, phrase) => {
    const p = phrase.trim();
    if (p) exactPhrases.push(p);
    return " " + p + " ";
  });

  // 2. 显式标签修饰符: #tag 或 tag:tag 或 标签:tag
  working = working.replace(/(?:^|\s)#([a-zA-Z0-9_\u4e00-\u9fa5\-]+)(?=\s|$)/g, (_, tag) => {
    if (!inferredTag) inferredTag = tag.trim().toLowerCase();
    return " ";
  });
  working = working.replace(/(?:^|\s)(?:tag|标签):([a-zA-Z0-9_\u4e00-\u9fa5\-]+)(?=\s|$)/gi, (_, tag) => {
    if (!inferredTag) inferredTag = tag.trim().toLowerCase();
    return " ";
  });

  // 3. 显式类目修饰符: @category 或 cat:category 或 category:category 或 类目:category
  working = working.replace(/(?:^|\s)@([a-zA-Z0-9_\u4e00-\u9fa5\-]+)(?=\s|$)/g, (_, cat) => {
    if (!inferredCategory) inferredCategory = cat.trim();
    return " ";
  });
  working = working.replace(/(?:^|\s)(?:cat|category|类目|分类):([a-zA-Z0-9_\u4e00-\u9fa5\-]+)(?=\s|$)/gi, (_, cat) => {
    if (!inferredCategory) inferredCategory = cat.trim();
    return " ";
  });

  // 4. 显式键值分面语法: pricing:open_source, platform:macos, form:cli 等
  working = working.replace(
    /(?:^|\s)(pricing|platform|form|language|lang|计费|平台|形态|语言):([a-zA-Z0-9_\u4e00-\u9fa5\-]+)(?=\s|$)/gi,
    (_, rawKey, rawVal) => {
      const k = STRUCTURED_FACET_KEYS[rawKey.toLowerCase()] || rawKey.toLowerCase();
      const v = rawVal.trim().toLowerCase();
      const cur = inferredFacets[k] || [];
      if (!cur.includes(v)) cur.push(v);
      inferredFacets[k] = cur;
      matchedModifiers.push({
        word: `${rawKey}:${rawVal}`,
        facetKey: k,
        facetValue: v,
        label: `${rawKey}:${rawVal}`,
      });
      return " ";
    }
  );

  // 5. 负向过滤关键词: -keyword (词首带减号且非单词内部连字符)
  working = working.replace(/(?:^|\s)-([a-zA-Z0-9_\u4e00-\u9fa5]+)(?=\s|$)/g, (_, term) => {
    const t = term.trim().toLowerCase();
    if (t && !excludedTerms.includes(t)) excludedTerms.push(t);
    return " ";
  });

  // 6. 受控自然语言分面修饰符规则
  for (const rule of FACET_INTENT_RULES) {
    const match = rule.pattern.exec(working);
    if (!match) continue;

    const matchedWord = match[0];
    matchedModifiers.push({
      word: matchedWord,
      facetKey: rule.facetKey,
      facetValue: rule.facetValue,
      label: rule.label,
    });

    const currentList = inferredFacets[rule.facetKey] || [];
    if (!currentList.includes(rule.facetValue)) {
      currentList.push(rule.facetValue);
      inferredFacets[rule.facetKey] = currentList;
    }

    // 从工作字符串中安全剔除该修饰符
    working = working.replace(rule.pattern, " ");
  }

  // 自然语言复合词（如「免费开源」）同时命中 open_source（标签「开源免费」）与 free 时，
  // 若 free 非显式 pricing:/计费: 算子，收敛到 open_source——同轴多值在 store 层按 OR 匹配，
  // 保留 free 会把纯免费非开源的政务门户顶到前面。
  if (inferredFacets.pricing?.includes("open_source") && inferredFacets.pricing.includes("free")) {
    const explicitFree = matchedModifiers.some(
      (m) => m.facetKey === "pricing" && m.facetValue === "free" && /^(?:pricing|计费):/i.test(m.word),
    );
    if (!explicitFree) {
      inferredFacets.pricing = inferredFacets.pricing.filter((v) => v !== "free");
    }
  }

  // 7. 任务约束槽位：预算/地区/商用。只解析回显（conditions），不进 inferredFacets
  // 硬过滤——价格/地区/商用事实层未核验前硬过滤会把未填字段误杀（知识门结论）。
  const conditions: TaskConditions = { labels: [] };
  const budgetMatch = working.match(/(?:预算|每月|月费|价格)?\s*(?:不超过|不高于|低于|小于|<=?|≤)?\s*(\d{1,5})\s*(?:元|块)(?:\s*\/\s*月|每月|以内|以下|之内)?/);
  if (budgetMatch && /(?:预算|不超过|不高于|以内|以下|之内|每月|月费|\d\s*(?:元|块)\s*\/\s*月)/.test(budgetMatch[0])) {
    conditions.budgetCnyMax = Number(budgetMatch[1]);
    conditions.labels.push(`预算≤${budgetMatch[1]}元`);
    working = working.replace(budgetMatch[0], " ");
  }
  const regionMatch = working.match(/(?:国内能用|国内可用|不用梯子|免翻墙|无需翻墙|不用翻墙|国内直连|大陆能用)/);
  if (regionMatch) {
    conditions.regionIntent = "cn_direct";
    conditions.labels.push("国内能用");
    working = working.replace(regionMatch[0], " ");
  }
  const commercialMatch = working.match(/(?:能商用|可商用|商用授权|用于商用|商业用途)/);
  if (commercialMatch) {
    conditions.commercialIntent = true;
    conditions.labels.push("可商用");
    working = working.replace(commercialMatch[0], " ");
  }

  // 清洗多余空格
  const cleanedQuery = working.replace(/\s+/g, " ").trim();

  return {
    rawQuery: rawTrimmed,
    cleanedQuery,
    inferredFacets,
    matchedModifiers,
    ...(inferredTag ? { inferredTag } : {}),
    ...(inferredCategory ? { inferredCategory } : {}),
    ...(excludedTerms.length > 0 ? { excludedTerms } : {}),
    ...(exactPhrases.length > 0 ? { exactPhrases } : {}),
    ...(conditions.labels.length > 0 ? { conditions } : {}),
  };
}

/**
 * 基于 Levenshtein 编辑距离的零结果拼写纠错建议 ("您是不是想搜...")
 *
 * @param query 用户输入的待纠错词
 * @param dictionary 候选词典（全站标题、标签、分类词）
 * @param maxDistance 最大允许编辑距离（默认 2）
 */
export function findDidYouMeanSuggestion(
  query: string,
  dictionary: string[],
  maxDistance = 2
): string | null {
  const normQuery = query.trim().toLowerCase();
  /**
   * 最短长度：**拉丁 3、中文 2**。
   *
   * 拉丁维持 3：go/ai 这类 2 字母缩写做编辑距离纠错只会召出噪声（见
   * query-intent.test.ts 的 "ai" 用例）。
   *
   * 中文降到 2：汉字信息密度高，2 字已是完整词（字体/简历/小说/代理…），而 2 字
   * 中文「打错一个字」的编辑距离恰好是 1 —— 下面对短词已把 effectiveMax 收紧到 1，
   * 不会出现「两字之差就是另一个词」的误纠。硬卡 3 等于让站内最常见的查询长度
   * （2 字中文）永远拿不到「您是不是想搜…」。
   */
  const minQueryLen = /[\u4e00-\u9fa5]/.test(normQuery) ? 2 : 3;
  if (!normQuery || normQuery.length < minQueryLen) return null;

  let bestCandidate: string | null = null;
  let minDistance = maxDistance + 1;

  // 针对短词严格收紧最大距离，防止误纠
  const effectiveMax = normQuery.length <= 4 ? 1 : maxDistance;

  for (const candidate of dictionary) {
    const normCand = candidate.trim().toLowerCase();
    if (!normCand || normCand === normQuery) continue;

    // 长度相差过大直接剪枝
    if (Math.abs(normCand.length - normQuery.length) > effectiveMax) continue;

    const dist = levenshteinDistance(normQuery, normCand);
    if (dist <= effectiveMax && dist < minDistance) {
      minDistance = dist;
      bestCandidate = candidate.trim();
    }
  }

  return bestCandidate;
}
