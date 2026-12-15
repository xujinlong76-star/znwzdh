/**
 * 问问我的收藏：问答检索（只答收藏）。
 *
 * 为什么是问答侧专用检索、不动通用混合引擎：
 *  - 通用引擎没有「限定在这些站点里」的允许名单；全局检索再求交会被
 *    perChannel=50 截断把收藏目标挤出去（设计缺口 1）；
 *  - 语义向量看不见收藏备注与标签；问答专用检索文本把 note/tags 拼进去，
 *    全站 embedding 文本（siteEmbeddingText）一字不改（设计缺口 2）。
 *
 * 两路并行召回（都在收藏子集内，没有全局检索）：
 *  - 词法路：收藏子集上的内存打分（标题/描述/备注/标签/网址），top 20；
 *    纠错只在收藏子集词典上跑，词法 0 命中时才试一次纠错后查询；
 *  - 语义路：本地 embedding 编码问题与每条收藏的问答文本（encodeBatch 走
 *    服务内 LRU 缓存，重复提问不重复推理），余弦相似度 + 引擎同口径阈值
 *    （有词法命中时 ≥0.4，纯语义时 ≥0.55），top 20。
 * 两路按 siteId 去重，合并排序（词法优先、语义相似度次之、收藏时间新者次之），
 * 截断进提示词最多 12 条。召回为 0 时调用方不调模型，直接走「不知道」分支。
 */

import { createHash } from "node:crypto";
import { normalizeEmbeddingKey, siteEmbeddingText, type EncodeOptions } from "@navhub/ai";
import { cosineSimilarity } from "@navhub/core";
import type { AppContext } from "./context.ts";
import type { AskCandidate } from "./ask.ts";
import { ASK_CANDIDATE_LIMIT } from "./ask.ts";

// 余弦相似度单点实现在 @navhub/core（client-vector-search），此处只再导出，
// 不再保留本地副本（2026-12-03 深度研究 P0-1：四份实现语义分叉收敛）。
// 调用方前置条件核对：qVec 与 vecs 同源同一 embedding 服务、维度恒等，
// core 版「不等长返回 0」在实际调用中不触发；万一维度异常，0 分被阈值
// 排除，比旧版截断计算更安全。
export { cosineSimilarity };

export interface AskEmbedder {
  encode(text: string, opts?: EncodeOptions): Promise<Float32Array>;
  encodeBatch(texts: string[], opts?: EncodeOptions): Promise<Float32Array[]>;
  /** 模型标识与维度：持久层校验键的一部分；缺失时不走持久层（纯进程内编码）。 */
  model?: string;
  dim?: number;
}

export interface AskRetrieval {
  /** 可引用的收藏条数（站点已删的收藏行不计入） */
  totalFavorites: number;
  /** 进提示词的候选（≤12 条） */
  candidates: AskCandidate[];
  lexicalCount: number;
  semanticCount: number;
  /** 收藏子集纠错：仅在词法 0 命中且纠出替代问法时出现 */
  correction: { from: string; to: string } | null;
  /** 语义路是否真正跑起来（模型缺失/编码失败时为 false，只剩词法） */
  semanticAvailable: boolean;
  /** 「不知道」分支与本地兜底附的参考卡片（≤5 条，标注仅供参考） */
  closest: AskCandidate[];
}

const LEXICAL_POOL = 20;
const SEMANTIC_POOL = 20;
const CLOSEST_LIMIT = 5;

function normalizeText(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().trim();
}

/**
 * 查询拆成匹配单元：拉丁/数字词原样；中文连续串切成二字 shingle。
 *
 * 中文查询常无空格（「免费短剧」），整词子串匹配会漏；二字 shingle 让
 * 「免费短剧」拆成 免费/费短/短剧，标题含其中多数即算命中。
 */
export function askQueryUnits(query: string): string[] {
  const norm = normalizeText(query);
  const units = new Set<string>();
  for (const m of norm.matchAll(/[a-z0-9]+/g)) units.add(m[0]);
  for (const m of norm.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) {
      units.add(run);
    } else {
      for (let i = 0; i + 2 <= run.length; i += 1) units.add(run.slice(i, i + 2));
    }
  }
  return [...units];
}

/** 问答专用检索文本：全站 embedding 文本 + 收藏备注/标签（不改全站口径）。 */
export function askRetrievalText(item: {
  title: string;
  description?: string | null;
  url?: string;
  note?: string | null;
  tags?: string[];
}): string {
  const base = siteEmbeddingText({
    title: item.title,
    description: item.description ?? null,
    url: item.url,
  });
  const extra: string[] = [];
  if (item.note?.trim()) extra.push("收藏备注：" + item.note.trim());
  if (item.tags && item.tags.length > 0) extra.push("收藏标签：" + item.tags.join("、"));
  return extra.length > 0 ? `${base}。${extra.join("。")}` : base;
}

/** 取该身份全部未删收藏，JOIN 站点行拼成问答候选（站点已删的行跳过、不可引用）。 */
export async function loadAskCorpus(
  ctx: Pick<AppContext, "repo">,
  identity: string,
): Promise<AskCandidate[]> {
  const favorites = await ctx.repo.listFavorites(identity);
  if (favorites.length === 0) return [];
  const sites = await ctx.repo.getSitesByIds(favorites.map((f) => f.siteId));
  const out: AskCandidate[] = [];
  for (const fav of favorites) {
    const site = sites.get(fav.siteId);
    if (!site) continue;
    out.push({
      siteId: site.id,
      title: site.title,
      url: site.url,
      description: site.description ?? null,
      note: fav.note ?? null,
      tags: fav.tags ?? [],
      folderId: fav.folderId,
      createdAt: fav.createdAt,
    });
  }
  return out;
}

interface ScoredCandidate extends AskCandidate {
  score: number;
  matchedUnits: number;
}

/** 词法路：字段加权（标题 3 / 备注 2.5 / 标签 2.5 / 描述 1.5 / 网址 0.5）+ 整句命中加分。 */
export function lexicalAskCandidates(query: string, corpus: readonly AskCandidate[]): AskCandidate[] {
  const units = askQueryUnits(query);
  const normQuery = normalizeText(query);
  if (units.length === 0) return [];
  const scored: ScoredCandidate[] = [];
  for (const item of corpus) {
    const hay = {
      title: normalizeText(item.title),
      description: normalizeText(item.description ?? ""),
      note: normalizeText(item.note ?? ""),
      tags: normalizeText(item.tags.join(" ")),
      url: normalizeText(item.url),
    };
    let score = 0;
    let matched = 0;
    let matchedStrong = 0;
    for (const unit of units) {
      let w = 0;
      if (hay.title.includes(unit)) w = Math.max(w, 3);
      if (hay.note.includes(unit)) w = Math.max(w, 2.5);
      if (hay.tags.includes(unit)) w = Math.max(w, 2.5);
      if (hay.description.includes(unit)) w = Math.max(w, 1.5);
      if (hay.url.includes(unit)) w = Math.max(w, 0.5);
      if (w > 0) {
        matched += 1;
        // 单字中文单元（「做」「的」）是噪音：命中判定只认长度 ≥2 的强单元，
        // 否则「做 PPT 用什么」这类口语问法里只命中 PPT 的收藏会被「还差一个单元」漏掉。
        if (unit.length >= 2) matchedStrong += 1;
      }
      score += w;
    }
    let phrase = 0;
    if (normQuery.length >= 2) {
      if (hay.title.includes(normQuery)) phrase = 6;
      else if (hay.note.includes(normQuery) || hay.tags.includes(normQuery)) phrase = 4;
      else if (hay.description.includes(normQuery)) phrase = 2;
    }
    score += phrase;
    const hit =
      score >= 1.5 && (units.length === 1 || matchedStrong >= 1 || phrase > 0);
    if (hit) scored.push({ ...item, lexicalScore: score, score, matchedUnits: matched });
  }
  scored.sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
  return scored.slice(0, LEXICAL_POOL).map(({ score: _s, matchedUnits: _m, ...rest }) => rest);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n]!;
}

/**
 * 收藏子集纠错：只在词法 0 命中时跑。
 *
 * 词典就是这批收藏的标题/标签/备注里切出来的词（拉丁词 + 中文连续串），
 * 不碰全站 5000 站词典——收藏外的高频词不会把问题纠偏。
 * 只纠「在收藏里一次都没出现过」的词，且编辑距离要足够小（短词 1，长词 len/4）。
 */
export function correctQueryAgainstFavorites(
  query: string,
  corpus: readonly AskCandidate[],
): string | null {
  if (corpus.length === 0) return null;
  const corpusText = corpus
    .map((c) => [c.title, c.description ?? "", c.note ?? "", c.tags.join(" ")].join(" "))
    .join(" ");
  const normCorpus = normalizeText(corpusText);
  const vocab = new Set<string>();
  for (const m of normCorpus.matchAll(/[a-z0-9]+|[\u4e00-\u9fff]{2,}/g)) vocab.add(m[0]);
  const words = [...normalizeText(query).matchAll(/[a-z0-9]+|[\u4e00-\u9fff]+/g)].map((m) => m[0]);
  if (words.length === 0) return null;
  let corrected = normalizeText(query);
  let changed = false;
  for (const word of words) {
    if (word.length < 2) continue;
    if (normCorpus.includes(word)) continue;
    const sameScript = [...vocab].filter((v) =>
      /[a-z0-9]/.test(word[0]!) === /[a-z0-9]/.test(v[0]!),
    );
    let best: string | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const v of sameScript) {
      if (Math.abs(v.length - word.length) > 2) continue;
      const d = levenshtein(word, v);
      if (d < bestDist) {
        bestDist = d;
        best = v;
      }
    }
    const allowed = Math.max(1, Math.floor(word.length / 4));
    if (best && bestDist <= allowed && best !== word) {
      corrected = corrected.replace(word, best);
      changed = true;
    }
  }
  return changed ? corrected : null;
}

/**
 * 语义路：编码问题 + 批量编码收藏问答文本，余弦相似度过阈值即命中。
 *
 * 编码失败（模型未下载/推理抛错）静默降级为空，不拖垮整次问答——
 * 词法路仍在，调用方按 semanticAvailable 如实标注。
 */
export async function semanticAskCandidates(
  embed: AskEmbedder | null | undefined,
  query: string,
  corpus: readonly AskCandidate[],
  threshold: number,
  precomputed?: ReadonlyMap<string, Float32Array>,
): Promise<{ candidates: AskCandidate[]; available: boolean }> {
  if (!embed || corpus.length === 0 || !query.trim()) return { candidates: [], available: false };
  try {
    // Phase B：无自定义备注/收藏标签的站点 O(1) 复用全局 embeddings 表持久化向量，
    // 只对带自定义备注/标签或尚未建向量的收藏调 encodeBatch，大幅削减请求期 BGE 推理开销。
    // 问答请求内编码：用户正在等答案，两路都走 interactive，不被离线重索引挤占。
    const qVec = await embed.encode(query, { priority: "interactive" });
    const vecs: Array<Float32Array | undefined> = new Array(corpus.length);
    const toEncodeIdx: number[] = [];
    const toEncodeTexts: string[] = [];
    for (let i = 0; i < corpus.length; i += 1) {
      const c = corpus[i]!;
      const hasCustomMeta = Boolean((c.note && c.note.trim()) || (c.tags && c.tags.length > 0));
      const reused = !hasCustomMeta ? precomputed?.get(c.siteId) : undefined;
      if (reused && reused.length === qVec.length) {
        vecs[i] = reused;
      } else {
        toEncodeIdx.push(i);
        toEncodeTexts.push(askRetrievalText(c));
      }
    }
    if (toEncodeTexts.length > 0) {
      const encoded = await embed.encodeBatch(toEncodeTexts, { priority: "interactive" });
      for (let j = 0; j < toEncodeIdx.length; j += 1) {
        vecs[toEncodeIdx[j]!] = encoded[j];
      }
    }
    const scored: Array<AskCandidate & { similarity: number }> = [];
    for (let i = 0; i < corpus.length; i += 1) {
      const vec = vecs[i];
      if (!vec) continue;
      const sim = cosineSimilarity(qVec, vec);
      if (sim >= threshold) scored.push({ ...corpus[i]!, similarity: sim });
    }
    scored.sort((a, b) => b.similarity - a.similarity || b.createdAt - a.createdAt);
    return { candidates: scored.slice(0, SEMANTIC_POOL), available: true };
  } catch {
    return { candidates: [], available: false };
  }
}

/**
 * 检索文本哈希：归一化文本（与编码实际输入同口径）的 sha256。
 * 校验键与编码输入同源——仅空白/大小写差异的备注编辑不误判过期。
 */
export function askRetrievalTextHash(candidate: AskCandidate): string {
  return createHash("sha256").update(normalizeEmbeddingKey(askRetrievalText(candidate))).digest("hex");
}

/** 单次问答内联编码上限：超出的过期条目本轮不进语义路，交给回填任务补齐。 */
export const ASK_INLINE_ENCODE_LIMIT = 64;

/**
 * 语义路（持久层版，P1-1 线A 1b）：优先复用落库向量，冷实例不重复编码。
 *
 *  - 按 text_hash + model + dim 三重校验复用 favorite_ask_embeddings；
 *  - 失配/缺失条目只编码这些条目并同步回写（内联上限 ASK_INLINE_ENCODE_LIMIT，
 *    超出部分本轮跳过语义并入队回填任务——收藏几千条的用户首问不该被
 *    全量编码拖住，词法路仍在）；
 *  - 持久层不与全站 embedding LRU 共享逐出：复用路径根本不进 LRU，
 *    落库向量不受进程内缓存容量影响；
 *  - 持久层任何失败（读/写抛错）回落纯编码路径，问答永不因缓存层挂掉；
 *  - 编码器缺 model/dim（替身/降级）时不走持久层，保持旧行为。
 */
export async function semanticAskCandidatesPersisted(
  ctx: Pick<AppContext, "repo">,
  identity: string,
  embed: AskEmbedder | null | undefined,
  query: string,
  corpus: readonly AskCandidate[],
  threshold: number,
): Promise<{ candidates: AskCandidate[]; available: boolean }> {
  if (!embed || corpus.length === 0 || !query.trim()) return { candidates: [], available: false };
  if (!embed.model || !embed.dim) return semanticAskCandidates(embed, query, corpus, threshold);
  try {
    // 同为问答请求内编码（用户在等答案）：显式 interactive，不被离线重索引挤占
    const qVec = await embed.encode(query, { priority: "interactive" });
    const persisted = await ctx.repo.getFavoriteAskEmbeddings(identity);
    const vectors = new Map<string, Float32Array>();
    const stale: Array<{ candidate: AskCandidate; text: string; textHash: string }> = [];
    for (const c of corpus) {
      const textHash = askRetrievalTextHash(c);
      const row = persisted.get(c.siteId);
      if (row && row.model === embed.model && row.dim === embed.dim && row.textHash === textHash && row.vector.length === embed.dim) {
        vectors.set(c.siteId, row.vector);
      } else {
        stale.push({ candidate: c, text: askRetrievalText(c), textHash });
      }
    }
    const inline = stale.slice(0, ASK_INLINE_ENCODE_LIMIT);
    if (inline.length > 0) {
      const vecs = await embed.encodeBatch(
        inline.map((s) => s.text),
        { priority: "interactive" },
      );
      const records: Array<{ siteId: string; model: string; vector: Float32Array; textHash: string }> = [];
      for (let i = 0; i < inline.length; i += 1) {
        const vec = vecs[i];
        if (!vec) continue;
        vectors.set(inline[i]!.candidate.siteId, vec);
        records.push({
          siteId: inline[i]!.candidate.siteId,
          model: embed.model,
          vector: vec,
          textHash: inline[i]!.textHash,
        });
      }
      await ctx.repo.saveFavoriteAskEmbeddingsBatch(identity, records);
    }
    if (stale.length > inline.length) {
      // 超出内联上限的过期条目：入队回填（单飞、限速在任务侧），本轮语义路先缺席
      await enqueueFavoriteAskBackfill(ctx, identity).catch(() => {
        // 入队失败不拖垮问答：下次提问会再试
      });
    }
    const scored: Array<AskCandidate & { similarity: number }> = [];
    for (const c of corpus) {
      const vec = vectors.get(c.siteId);
      if (!vec) continue;
      const sim = cosineSimilarity(qVec, vec);
      if (sim >= threshold) scored.push({ ...c, similarity: sim });
    }
    scored.sort((a, b) => b.similarity - a.similarity || b.createdAt - a.createdAt);
    return { candidates: scored.slice(0, SEMANTIC_POOL), available: true };
  } catch {
    // 持久层失败回落纯编码：宁可多编码一次，也不让问答挂在缓存层上
    return semanticAskCandidates(embed, query, corpus, threshold);
  }
}

/**
 * 入队收藏向量回填任务（单飞：同用户已有未终态回填任务时跳过）。
 *
 * enqueueJobIfAbsent 只按 kind 去重，这里按 payload 的 userId 查重：
 * 不同用户的回填互不阻塞，同用户并发提问只投一条。
 */
export async function enqueueFavoriteAskBackfill(
  ctx: Pick<AppContext, "repo">,
  identity: string,
): Promise<string | null> {
  const live = await ctx.repo.raw(
    "SELECT payload FROM jobs WHERE kind = ? AND status IN ('pending', 'running', 'retrying', 'cancelling')",
    ["favorite_ask_backfill"],
  );
  for (const row of live) {
    try {
      const payload = JSON.parse(String(row.payload ?? "{}")) as { userId?: unknown };
      if (payload.userId === identity) return null;
    } catch {
      // 坏 payload 不参与查重，继续
    }
  }
  return ctx.repo.enqueueJob("favorite_ask_backfill", { userId: identity });
}

/** 两路合并：词法优先、语义相似度次之、收藏时间新者次之；去重后截断到 12 条。 */
export function mergeAskCandidates(
  lexical: readonly AskCandidate[],
  semantic: readonly AskCandidate[],
): AskCandidate[] {
  const merged = new Map<string, AskCandidate>();
  for (const item of lexical) merged.set(item.siteId, { ...item });
  for (const item of semantic) {
    const prev = merged.get(item.siteId);
    merged.set(item.siteId, prev ? { ...prev, similarity: item.similarity } : { ...item });
  }
  const list = [...merged.values()];
  list.sort((a, b) => {
    const aLex = a.lexicalScore !== undefined ? 0 : 1;
    const bLex = b.lexicalScore !== undefined ? 0 : 1;
    if (aLex !== bLex) return aLex - bLex;
    if ((b.lexicalScore ?? 0) !== (a.lexicalScore ?? 0)) return (b.lexicalScore ?? 0) - (a.lexicalScore ?? 0);
    if ((b.similarity ?? 0) !== (a.similarity ?? 0)) return (b.similarity ?? 0) - (a.similarity ?? 0);
    return b.createdAt - a.createdAt;
  });
  return list.slice(0, ASK_CANDIDATE_LIMIT);
}

export async function retrieveAskCandidates(
  ctx: Pick<AppContext, "repo" | "embedding">,
  identity: string,
  query: string,
  opts: { embed?: AskEmbedder | null } = {},
): Promise<AskRetrieval> {
  const corpus = await loadAskCorpus(ctx, identity);
  const totalFavorites = corpus.length;
  if (totalFavorites === 0 || !query.trim()) {
    return {
      totalFavorites,
      candidates: [],
      lexicalCount: 0,
      semanticCount: 0,
      correction: null,
      semanticAvailable: false,
      closest: [],
    };
  }

  let effectiveQuery = query;
  let lexical = lexicalAskCandidates(query, corpus);
  let correction: { from: string; to: string } | null = null;
  if (lexical.length === 0) {
    const corrected = correctQueryAgainstFavorites(query, corpus);
    if (corrected && corrected !== normalizeText(query)) {
      correction = { from: query, to: corrected };
      effectiveQuery = corrected;
      lexical = lexicalAskCandidates(corrected, corpus);
    }
  }

  const hasLexical = lexical.length > 0;
  const threshold = hasLexical ? 0.4 : 0.55;
  const embed = opts.embed !== undefined ? opts.embed : ctx.embedding;
  const semantic = await semanticAskCandidatesPersisted(ctx, identity, embed, effectiveQuery, corpus, threshold);

  const candidates = mergeAskCandidates(lexical, semantic.candidates);
  // 「最接近」卡片的两档来源（不要混成一档）：
  //  - 有候选时取合并排序后的前 5 条：mergeAskCandidates 已按词法分、语义相似度、
  //    收藏时间排过序，所以这里是相关性前 5，不是最近 5；
  //  - 完全无候选时才取 corpus 前 5 条：loadAskCorpus 经 listFavorites 按
  //    created_at DESC 读库，corpus 本身就是最新在前，所以这里是最近 5 条。
  const closest =
    candidates.length > 0
      ? candidates.slice(0, CLOSEST_LIMIT)
      : corpus.slice(0, CLOSEST_LIMIT);
  return {
    totalFavorites,
    candidates,
    lexicalCount: lexical.length,
    semanticCount: semantic.candidates.length,
    correction,
    semanticAvailable: semantic.available,
    closest,
  };
}
