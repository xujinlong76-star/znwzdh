#!/usr/bin/env node
// 只读探测：候选来源站点 RSS/Atom 是否可访问，并打印最近条目。
// 仅用于快讯选题取证，不写数据库、不写站点、不投稿。
const feeds = [
  ["GitHub Blog", "https://github.blog/feed/"],
  ["Cloudflare Blog", "https://blog.cloudflare.com/rss/"],
  ["Vercel", "https://vercel.com/atom"],
  ["Supabase", "https://supabase.com/blog/rss.xml"],
  ["Hugging Face", "https://huggingface.co/blog/feed.xml"],
  ["Microsoft DevBlogs", "https://devblogs.microsoft.com/feed/"],
  ["Mozilla Hacks", "https://hacks.mozilla.org/feed/"],
  ["Google DeepMind", "https://deepmind.google/blog/rss.xml"],
  ["Google Developers", "https://developers.googleblog.com/feeds/posts/default?alt=rss"],
  ["Apple Newsroom", "https://www.apple.com/newsroom/rss-feed.rss"],
  ["NVIDIA Blog", "https://blogs.nvidia.com/feed/"],
  ["TechCrunch", "https://techcrunch.com/feed/"],
  ["The Verge", "https://www.theverge.com/rss/index.xml"],
  ["Figma Blog", "https://www.figma.com/blog/feed/"],
  ["OpenAI News", "https://openai.com/news/rss.xml"],
  ["Anthropic", "https://www.anthropic.com/rss.xml"],
  ["机器之心", "https://www.jiqizhixin.com/rss"],
  ["量子位", "https://www.qbitai.com/feed"],
  ["InfoQ 中文", "https://www.infoq.cn/feed"],
  ["36氪", "https://36kr.com/feed"],
];

function text(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function entries(xml) {
  const blocks = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/g)].map((m) => m[0]);
  return blocks.slice(0, 8).map((x) => {
    const title = x.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? "";
    const link =
      x.match(/<link[^>]*href=["']([^"']+)["']/)?.[1] ??
      x.match(/<link>([\s\S]*?)<\/link>/)?.[1] ??
      "";
    const date =
      x.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ??
      x.match(/<published>([\s\S]*?)<\/published>/)?.[1] ??
      x.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] ??
      "";
    const desc =
      x.match(/<description>([\s\S]*?)<\/description>/)?.[1] ??
      x.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ??
      "";
    return { title: text(title), link: text(link), date: text(date), desc: text(desc).slice(0, 220) };
  });
}

const results = [];
await Promise.all(
  feeds.map(async ([name, url]) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; NavHub-news-source-check/1.0)" },
        signal: ctrl.signal,
        redirect: "follow",
      });
      const body = await res.text();
      results.push({ name, url, status: res.status, finalUrl: res.url, bytes: body.length, entries: entries(body) });
    } catch (err) {
      results.push({ name, url, status: 0, error: String(err?.message ?? err) });
    } finally {
      clearTimeout(timer);
    }
  }),
);

results.sort((a, b) => feeds.findIndex(([n]) => n === a.name) - feeds.findIndex(([n]) => n === b.name));
for (const r of results) {
  console.log(`\n[${r.name}] status=${r.status} bytes=${r.bytes ?? 0}`);
  console.log(`  feed=${r.url}`);
  if (r.finalUrl && r.finalUrl !== r.url) console.log(`  final=${r.finalUrl}`);
  if (r.error) console.log(`  error=${r.error}`);
  for (const e of r.entries ?? []) console.log(`  - ${e.date} | ${e.title} | ${e.link}`);
}
const ok = results.filter((r) => r.status >= 200 && r.status < 300 && (r.entries?.length ?? 0) > 0).length;
console.log(`\nSUMMARY feeds=${results.length} usable=${ok} failed=${results.length - ok}`);
process.exit(ok >= 5 ? 0 : 1);
