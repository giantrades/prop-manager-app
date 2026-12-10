// NEWS — Proxy CORS que agrega feeds RSS (sem chave) e devolve itens crus.
// A curadoria/importância é feita no cliente (`packages/lib/db/news.ts`).
//
// GET /.netlify/functions/news
// → { at, items: [{ id, title, url, source, publishedAt, summary, topic }],
//      sources: [{ id, label, ok, count }], errors: [] }
//
// Fontes padrão: Federal Reserve, CNBC (top/markets/economy), MarketWatch, CoinDesk, Yahoo.
// Fonte extra opcional (ex.: Financial Juice) via env:
//   NEWS_EXTRA_FEED=https://.../rss   NEWS_EXTRA_LABEL="Financial Juice"
//
// Fonte: DOCS/10_MODULES/market/04-news.md.

const UA = 'Mozilla/5.0 (compatible; FinanceOS/1.0; +https://github.com/)';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const PER_SOURCE_LIMIT = 30;
const MAX_ITEMS = 220;

interface Source {
  id: string;
  label: string;
  url: string;
  topic: 'macro' | 'markets' | 'crypto';
}

const SOURCES: Source[] = [
  { id: 'fed', label: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml', topic: 'macro' },
  { id: 'cnbc-top', label: 'CNBC', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', topic: 'markets' },
  { id: 'cnbc-markets', label: 'CNBC Markets', url: 'https://www.cnbc.com/id/10000664/device/rss/rss.html', topic: 'markets' },
  { id: 'cnbc-economy', label: 'CNBC Economy', url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html', topic: 'macro' },
  { id: 'mw-top', label: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories', topic: 'markets' },
  { id: 'mw-realtime', label: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_realtime_headlines', topic: 'markets' },
  { id: 'coindesk', label: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', topic: 'crypto' },
  { id: 'yahoo', label: 'Yahoo Finance', url: 'https://finance.yahoo.com/news/rssindex', topic: 'markets' },
];

function extraSource(): Source | null {
  try {
    const url = process.env.NEWS_EXTRA_FEED;
    if (!url) return null;
    return {
      id: 'extra',
      label: process.env.NEWS_EXTRA_LABEL || 'Extra',
      url,
      topic: 'markets',
    };
  } catch {
    return null;
  }
}

interface RawItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  summary: string | null;
  topic: Source['topic'];
}

function json(statusCode: number, body: unknown, cacheSeconds = 120) {
  return {
    statusCode,
    headers: { ...JSON_HEADERS, 'Cache-Control': `public, s-maxage=${cacheSeconds}` },
    body: JSON.stringify(body),
  };
}

function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function stripCdata(input: string): string {
  return input.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim();
}

function tagText(block: string, names: string[]): string {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i');
    const m = block.match(re);
    if (m && m[1]) {
      const value = stripCdata(m[1]);
      if (value.trim()) return value;
    }
  }
  return '';
}

function linkOf(block: string): string {
  const text = tagText(block, ['link']);
  if (text && /^https?:\/\//i.test(text.trim())) return text.trim();
  const attr = block.match(/<link[^>]*href=["']([^"']+)["']/i);
  return attr ? attr[1] : '';
}

function hashId(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i += 1) h = ((h << 5) + h + input.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function parseFeed(xml: string, source: Source): RawItem[] {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];
  const out: RawItem[] = [];
  const now = new Date().toISOString();

  for (const block of blocks.slice(0, PER_SOURCE_LIMIT)) {
    const title = stripHtml(tagText(block, ['title']));
    const url = linkOf(block);
    if (!title || !url) continue;

    const rawDate = tagText(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const parsed = rawDate ? Date.parse(rawDate) : NaN;
    const publishedAt = Number.isFinite(parsed) ? new Date(parsed).toISOString() : now;

    const rawSummary = tagText(block, ['description', 'summary', 'content']);
    const summary = rawSummary ? stripHtml(rawSummary).slice(0, 240) : null;

    out.push({
      id: hashId(url || `${source.id}:${title}`),
      title: title.slice(0, 220),
      url,
      source: source.label,
      publishedAt,
      summary,
      topic: source.topic,
    });
  }
  return out;
}

async function fetchSource(source: Source): Promise<{ source: Source; ok: boolean; items: RawItem[] }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(source.url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml, */*' },
    });
    if (!res.ok) return { source, ok: false, items: [] };
    const xml = await res.text();
    return { source, ok: true, items: parseFeed(xml, source) };
  } catch {
    return { source, ok: false, items: [] };
  } finally {
    clearTimeout(timer);
  }
}

export const handler = async () => {
  const extra = extraSource();
  const sources = extra ? [...SOURCES, extra] : SOURCES;

  const results = await Promise.all(sources.map(fetchSource));
  const items: RawItem[] = [];
  const status: Array<{ id: string; label: string; ok: boolean; count: number }> = [];
  const errors: string[] = [];

  for (const r of results) {
    status.push({ id: r.source.id, label: r.source.label, ok: r.ok, count: r.items.length });
    if (!r.ok) {
      errors.push(`${r.source.label}: indisponível`);
      continue;
    }
    items.push(...r.items);
  }

  if (items.length === 0) {
    return json(502, { error: 'nenhum feed respondeu', sources: status, errors });
  }

  // dedupe grosseiro no servidor (o cliente refina com score)
  const seen = new Set<string>();
  const unique = items.filter((i) => {
    const key = `${i.url}|${i.title.toLowerCase().slice(0, 80)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return json(
    200,
    {
      at: new Date().toISOString(),
      items: unique.slice(0, MAX_ITEMS),
      sources: status,
      errors,
    },
    120,
  );
};
