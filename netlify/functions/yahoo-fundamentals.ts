// FUNDAMENTOS — Proxy CORS para Yahoo Finance (sem chave).
//
// GET /.netlify/functions/yahoo-fundamentals?symbols=AAPL,MSFT
// → { at, source: 'yahoo', items: [{ symbol, marketCap, peTrailing, peForward,
//      epsTrailing, epsForward, dividendYield, beta, earningsDate, revenueGrowth,
//      profitMargin, avgVolume, fiftyTwoWeekHigh, fiftyTwoWeekLow }] }
//
// Contrato consumido por `packages/lib/db/fundamentals.ts`.
// Yahoo v7 exige cookie + crumb; mantemos a sessão no escopo do módulo (lambda quente).
// É best-effort: Yahoo pode bloquear IP de datacenter → devolvemos 502 e o app cai p/ cache.
//
// Fonte: DOCS/10_MODULES/market/02-fundamentals-feed.md.

const SYMBOL_RE = /^[A-Z0-9.\-=^]{1,24}$/;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const MAX_SYMBOLS = 150;
const CHUNK = 50;

function json(statusCode: number, body: unknown, cacheSeconds = 60) {
  return {
    statusCode,
    headers: { ...JSON_HEADERS, 'Cache-Control': `public, s-maxage=${cacheSeconds}` },
    body: JSON.stringify(body),
  };
}

interface YahooQuoteRaw {
  symbol?: string;
  marketCap?: number;
  trailingPE?: number;
  forwardPE?: number;
  epsTrailingTwelveMonths?: number;
  epsForward?: number;
  dividendYield?: number;
  trailingAnnualDividendYield?: number;
  trailingAnnualDividendRate?: number;
  regularMarketPrice?: number;
  beta?: number;
  earningsTimestamp?: number;
  earningsTimestampStart?: number;
  earningsTimestampEnd?: number;
  revenueGrowth?: number;
  profitMargins?: number;
  averageDailyVolume3Month?: number;
  averageDailyVolume10Day?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
}

interface NormalizedFundamentals {
  symbol: string;
  marketCap: number | null;
  peTrailing: number | null;
  peForward: number | null;
  epsTrailing: number | null;
  epsForward: number | null;
  dividendYield: number | null;
  beta: number | null;
  earningsDate: string | null;
  revenueGrowth: number | null;
  profitMargin: number | null;
  avgVolume: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function toDate(seconds: unknown): string | null {
  const s = num(seconds);
  if (s == null || s <= 0) return null;
  return new Date(s * 1000).toISOString().slice(0, 10);
}

function normalize(q: YahooQuoteRaw): NormalizedFundamentals | null {
  if (!q?.symbol) return null;

  // Dividend yield: prioriza rate/price (fração exata); senão trailingAnnualDividendYield
  // (fração); por último dividendYield do v7, que vem em PONTOS percentuais.
  const rate = num(q.trailingAnnualDividendRate);
  const price = num(q.regularMarketPrice);
  const divFrac =
    rate != null && price != null && price > 0
      ? rate / price
      : num(q.trailingAnnualDividendYield) != null
        ? num(q.trailingAnnualDividendYield)
        : num(q.dividendYield) != null
          ? (num(q.dividendYield) as number) / 100
          : null;

  return {
    symbol: q.symbol.toUpperCase(),
    marketCap: num(q.marketCap),
    peTrailing: num(q.trailingPE),
    peForward: num(q.forwardPE),
    epsTrailing: num(q.epsTrailingTwelveMonths),
    epsForward: num(q.epsForward),
    dividendYield: divFrac,
    beta: num(q.beta),
    earningsDate: toDate(q.earningsTimestampStart ?? q.earningsTimestamp ?? q.earningsTimestampEnd),
    revenueGrowth: num(q.revenueGrowth),
    profitMargin: num(q.profitMargins),
    avgVolume: num(q.averageDailyVolume3Month) ?? num(q.averageDailyVolume10Day),
    fiftyTwoWeekHigh: num(q.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: num(q.fiftyTwoWeekLow),
  };
}

let cachedSession: { cookie: string; crumb: string; at: number } | null = null;

async function getSession(): Promise<{ cookie: string; crumb: string }> {
  if (cachedSession && Date.now() - cachedSession.at < 30 * 60 * 1000) {
    return { cookie: cachedSession.cookie, crumb: cachedSession.crumb };
  }

  // 1) cookie
  let cookie = '';
  try {
    const res = await fetch('https://fc.yahoo.com', {
      redirect: 'manual',
      headers: { 'User-Agent': UA },
    });
    const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
    const fallback = res.headers.get('set-cookie');
    const list = cookies.length > 0 ? cookies : fallback ? [fallback] : [];
    cookie = list.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  } catch {
    /* segue sem cookie; crumb pode funcionar */
  }

  // 2) crumb
  const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': UA, ...(cookie ? { cookie } : {}) },
  });
  const crumb = (await crumbRes.text()).trim();
  if (!crumbRes.ok || !crumb || crumb.length > 32 || crumb.includes('<')) {
    throw new Error('Yahoo sem crumb (bloqueio/anti-bot)');
  }

  cachedSession = { cookie, crumb, at: Date.now() };
  return { cookie, crumb };
}

async function fetchBatch(symbols: string[]): Promise<YahooQuoteRaw[]> {
  const { cookie, crumb } = await getSession();
  const url =
    'https://query1.finance.yahoo.com/v7/finance/quote' +
    `?symbols=${encodeURIComponent(symbols.join(','))}&crumb=${encodeURIComponent(crumb)}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        ...(cookie ? { cookie } : {}),
      },
    });
    if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
    const parsed = (await res.json()) as { quoteResponse?: { result?: YahooQuoteRaw[] } };
    return parsed?.quoteResponse?.result ?? [];
  } finally {
    clearTimeout(timer);
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const handler = async (event: { queryStringParameters?: Record<string, string> }) => {
  const qs = event.queryStringParameters || {};
  const raw = (qs.symbols || '').trim().toUpperCase();
  if (!raw) return json(400, { error: 'symbols obrigatório (ex.: ?symbols=AAPL,MSFT)' });

  const symbols = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  if (symbols.length === 0 || symbols.length > MAX_SYMBOLS || symbols.some((s) => !SYMBOL_RE.test(s))) {
    return json(400, { error: `symbols inválidos (1–${MAX_SYMBOLS} símbolos A-Z0-9.-=^)` });
  }

  try {
    const rawItems: YahooQuoteRaw[] = [];
    for (const part of chunk(symbols, CHUNK)) {
      rawItems.push(...(await fetchBatch(part)));
    }
    const items = rawItems.map(normalize).filter((x): x is NormalizedFundamentals => x != null);
    if (items.length === 0) {
      return json(502, { error: 'Yahoo sem fundamentos para os símbolos' });
    }
    return json(200, { at: new Date().toISOString(), source: 'yahoo', items }, 21600);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'falha no Yahoo';
    return json(502, { error: message });
  }
};
