// NEWS — curadoria de notícias (classificação por importância + dedupe + ranking).
// O proxy `netlify/functions/news.ts` busca RSS e devolve itens crus; aqui é puro/testável.
//
// Objetivo: com muitos feeds "bagunçados" (ex.: Financial Juice), destacar só o que importa.
// Fontes padrão: CNBC, MarketWatch, CoinDesk, Federal Reserve, Yahoo Finance (RSS, sem chave).
//
// Fonte: DOCS/10_MODULES/market/04-news.md.

export type NewsTopic = 'macro' | 'markets' | 'crypto' | 'earnings' | 'other';
export type NewsImportance = 'high' | 'med' | 'low';

export interface RawNewsItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string; // ISO
  summary?: string | null;
  topic?: NewsTopic | null;
}

export interface NewsItem extends RawNewsItem {
  topics: NewsTopic[];
  importance: NewsImportance;
  score: number;
}

export interface NewsFilters {
  topic: 'all' | NewsTopic;
  min: 'all' | 'med' | 'high';
  query: string;
  limit: number;
}

export const DEFAULT_NEWS_FILTERS: NewsFilters = {
  topic: 'all',
  min: 'med',
  query: '',
  limit: 40,
};

export const NEWS_TOPICS: { id: 'all' | NewsTopic; label: string }[] = [
  { id: 'all', label: 'Tudo' },
  { id: 'macro', label: 'Macro' },
  { id: 'markets', label: 'Mercados' },
  { id: 'crypto', label: 'Cripto' },
  { id: 'earnings', label: 'Earnings' },
];

interface KeywordRule {
  re: RegExp;
  topic: NewsTopic;
  weight: number;
}

const KEYWORDS: KeywordRule[] = [
  { re: /\bfomc\b|\bfed\b|powell|federal reserve|ecb|bank of japan|boj\b/i, topic: 'macro', weight: 3 },
  { re: /\bcpi\b|inflation|pce\b|\bppi\b|deflation/i, topic: 'macro', weight: 3 },
  { re: /payroll|jobs report|unemployment|nonfarm|jobless claims/i, topic: 'macro', weight: 3 },
  { re: /\bgdp\b|recession|retail sales|\bism\b|\bpmi\b|consumer confidence/i, topic: 'macro', weight: 2 },
  { re: /rate (cut|hike|decision)|yield|treasury|bond auction|debt ceiling/i, topic: 'macro', weight: 2 },
  { re: /tariff|trade war|sanction|opec|oil supply|geopolit/i, topic: 'macro', weight: 2 },
  { re: /earnings|guidance|results|beats|misses|profit warning|outlook/i, topic: 'earnings', weight: 2 },
  { re: /nvidia|apple|microsoft|tesla|amazon|meta|google|alphabet|broadcom|netflix/i, topic: 'earnings', weight: 2 },
  { re: /\bbitcoin\b|\bethereum\b|crypto|\bbtc\b|\beth\b|solana|coinbase|binance|stablecoin/i, topic: 'crypto', weight: 2 },
  { re: /\bstocks?\b|s&p|nasdaq|dow jones|wall street|futures|equit/i, topic: 'markets', weight: 1 },
];

const SOURCE_WEIGHT: { match: RegExp; weight: number }[] = [
  { match: /federal reserve|\bfed\b/i, weight: 4 },
  { match: /reuters|bloomberg/i, weight: 3 },
  { match: /cnbc|marketwatch|wsj|financial times/i, weight: 2 },
  { match: /financial juice/i, weight: 2 },
  { match: /coindesk|cointelegraph|the block/i, weight: 1 },
  { match: /yahoo/i, weight: 1 },
];

function sourceWeight(source: string): number {
  const hit = SOURCE_WEIGHT.find((s) => s.match.test(source));
  return hit ? hit.weight : 1;
}

function normTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
}

/** Classifica importância e tópicos de um item (puro; `now` injetável p/ teste). */
export function scoreNewsItem(item: RawNewsItem, now: number = Date.now()): NewsItem {
  const text = `${item.title} ${item.summary ?? ''}`;
  const topics = new Set<NewsTopic>();
  let kw = 0;
  for (const rule of KEYWORDS) {
    if (rule.re.test(text)) {
      kw += rule.weight;
      topics.add(rule.topic);
    }
  }
  kw = Math.min(6, kw);

  const ageHours = Number.isFinite(Date.parse(item.publishedAt))
    ? (now - Date.parse(item.publishedAt)) / 3_600_000
    : 999;
  const recency = ageHours <= 2 ? 2 : ageHours <= 6 ? 1 : 0;

  const score = kw + sourceWeight(item.source) + recency;
  const importance: NewsImportance = score >= 8 ? 'high' : score >= 5 ? 'med' : 'low';

  if (item.topic && item.topic !== 'other') topics.add(item.topic);
  if (topics.size === 0) topics.add('markets');

  return { ...item, topics: [...topics], importance, score };
}

/** Remove duplicatas (título normalizado / url), mantendo a de maior score. */
export function dedupeNews(items: NewsItem[]): NewsItem[] {
  const seenTitle = new Set<string>();
  const seenUrl = new Set<string>();
  const out: NewsItem[] = [];
  for (const item of [...items].sort((a, b) => b.score - a.score)) {
    const titleKey = normTitle(item.title);
    const urlKey = item.url.trim().toLowerCase();
    if (!titleKey) continue;
    if (seenTitle.has(titleKey) || (urlKey && seenUrl.has(urlKey))) continue;
    seenTitle.add(titleKey);
    if (urlKey) seenUrl.add(urlKey);
    out.push(item);
  }
  return out;
}

const IMPORTANCE_ORDER: Record<NewsImportance, number> = { high: 3, med: 2, low: 1 };

/** Aplica score + dedupe + filtros + ranking. */
export function rankNews(items: RawNewsItem[], filters: NewsFilters = DEFAULT_NEWS_FILTERS, now: number = Date.now()): NewsItem[] {
  const scored = items.map((i) => scoreNewsItem(i, now));
  const deduped = dedupeNews(scored);
  const q = filters.query.trim().toLowerCase();
  const minScore = filters.min === 'high' ? 3 : filters.min === 'med' ? 2 : 1;

  return deduped
    .filter((i) => filters.topic === 'all' || i.topics.includes(filters.topic))
    .filter((i) => IMPORTANCE_ORDER[i.importance] >= minScore)
    .filter((i) => !q || i.title.toLowerCase().includes(q) || (i.summary ?? '').toLowerCase().includes(q))
    .sort((a, b) => b.score - a.score || Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .slice(0, Math.max(1, filters.limit));
}

// ---------------------------------------------------------------------------
// Cliente HTTP + cache
// ---------------------------------------------------------------------------

export interface NewsFetchResult {
  items: RawNewsItem[];
  at: string | null;
  fromCache: boolean;
  status: 'ok' | 'offline';
  sources?: Array<{ id: string; label: string; ok: boolean; count: number }>;
}

const CACHE_KEY = 'news:cache:v1';
const CACHE_TTL_MS = 5 * 60 * 1000;

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function getNewsEndpoint(): string {
  const ls = safeLocalStorage();
  try {
    const stored = ls?.getItem('news:endpoint:v1');
    if (stored && stored.trim()) return stored.trim();
  } catch {
    /* noop */
  }
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.VITE_NEWS_ENDPOINT;
    if (env && env.trim()) return env.trim();
  } catch {
    /* noop */
  }
  return '/.netlify/functions/news';
}

interface NewsCacheShape {
  at: string;
  items: RawNewsItem[];
  sources?: NewsFetchResult['sources'];
}

function readCache(): NewsCacheShape | null {
  const ls = safeLocalStorage();
  if (!ls) return null;
  try {
    const raw = ls.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NewsCacheShape;
    return Array.isArray(parsed?.items) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCache(payload: NewsCacheShape): void {
  const ls = safeLocalStorage();
  try {
    ls?.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    /* noop */
  }
}

export async function fetchNews(opts: { endpoint?: string; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<NewsFetchResult> {
  const endpoint = opts.endpoint ?? getNewsEndpoint();
  const cache = readCache();
  const fetchImpl = opts.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : null);

  if (!fetchImpl) {
    return { items: cache?.items ?? [], at: cache?.at ?? null, fromCache: !!cache, status: 'offline', sources: cache?.sources };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetchImpl(endpoint, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as { at?: string; items?: RawNewsItem[]; sources?: NewsFetchResult['sources'] };
    const items = Array.isArray(json.items) ? json.items : [];
    if (items.length === 0) throw new Error('feed vazio');
    const at = json.at ?? new Date().toISOString();
    writeCache({ at, items, sources: json.sources });
    return { items, at, fromCache: false, status: 'ok', sources: json.sources };
  } catch {
    return { items: cache?.items ?? [], at: cache?.at ?? null, fromCache: !!cache, status: 'offline', sources: cache?.sources };
  } finally {
    clearTimeout(timer);
  }
}

export { CACHE_TTL_MS as NEWS_CACHE_TTL_MS };
