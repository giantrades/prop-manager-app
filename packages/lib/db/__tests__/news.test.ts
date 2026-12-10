// NEWS — curadoria: score, dedupe, ranking e cliente.
import { describe, it, expect } from 'vitest';
import {
  scoreNewsItem,
  dedupeNews,
  rankNews,
  fetchNews,
  DEFAULT_NEWS_FILTERS,
  type RawNewsItem,
} from '../news';

const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);

function raw(over: Partial<RawNewsItem> = {}): RawNewsItem {
  return {
    id: 'x',
    title: 'Stocks edge higher on Wall Street',
    url: 'https://example.com/a',
    source: 'CNBC',
    publishedAt: new Date(NOW - 30 * 60 * 1000).toISOString(),
    summary: null,
    topic: 'markets',
    ...over,
  };
}

describe('scoreNewsItem', () => {
  it('dá importância alta para Fed/CPI recente de fonte forte', () => {
    const item = scoreNewsItem(raw({
      source: 'Federal Reserve',
      title: 'Fed holds rates as CPI inflation cools',
      summary: 'FOMC statement and Powell remarks',
    }), NOW);
    expect(item.importance).toBe('high');
    expect(item.topics).toContain('macro');
    expect(item.score).toBeGreaterThanOrEqual(8);
  });

  it('notícia genérica/antiga fica baixa', () => {
    const item = scoreNewsItem(raw({
      title: 'Company announces small partnership',
      source: 'Yahoo Finance',
      publishedAt: new Date(NOW - 30 * 3_600_000).toISOString(),
    }), NOW);
    expect(item.importance).toBe('low');
  });

  it('detecta tópico de cripto e earnings', () => {
    expect(scoreNewsItem(raw({ title: 'Bitcoin ETF sees record inflows' }), NOW).topics).toContain('crypto');
    expect(scoreNewsItem(raw({ title: 'Nvidia earnings beat guidance' }), NOW).topics).toContain('earnings');
  });
});

describe('dedupeNews', () => {
  it('remove título duplicado mantendo o de maior score', () => {
    const a = scoreNewsItem(raw({ id: 'a', source: 'Yahoo Finance', title: 'Fed cuts rates' }), NOW);
    const b = scoreNewsItem(raw({ id: 'b', source: 'Federal Reserve', title: 'Fed cuts rates', url: 'https://example.com/b' }), NOW);
    const out = dedupeNews([a, b]);
    expect(out).toHaveLength(1);
    expect(out[0].source).toBe('Federal Reserve');
  });
});

describe('rankNews', () => {
  const items: RawNewsItem[] = [
    raw({ id: '1', url: 'https://example.com/1', title: 'Fed signals rate cut as CPI cools', source: 'Federal Reserve' }),
    raw({ id: '2', url: 'https://example.com/2', title: 'Bitcoin rallies past 100k', source: 'CoinDesk', topic: 'crypto' }),
    raw({ id: '3', url: 'https://example.com/3', title: 'Small cap partnership announced', source: 'Yahoo Finance', publishedAt: new Date(NOW - 20 * 3_600_000).toISOString() }),
  ];

  it('ordena por importância e filtra tópico', () => {
    const all = rankNews(items, { ...DEFAULT_NEWS_FILTERS, min: 'all' }, NOW);
    expect(all[0].id).toBe('1');
    const crypto = rankNews(items, { ...DEFAULT_NEWS_FILTERS, topic: 'crypto', min: 'all' }, NOW);
    expect(crypto.map((i) => i.id)).toEqual(['2']);
  });

  it('filtra por importância mínima e busca', () => {
    const high = rankNews(items, { ...DEFAULT_NEWS_FILTERS, min: 'high' }, NOW);
    expect(high.every((i) => i.importance === 'high')).toBe(true);
    const q = rankNews(items, { ...DEFAULT_NEWS_FILTERS, min: 'all', query: 'bitcoin' }, NOW);
    expect(q.map((i) => i.id)).toEqual(['2']);
  });

  it('respeita o limite', () => {
    expect(rankNews(items, { ...DEFAULT_NEWS_FILTERS, min: 'all', limit: 1 }, NOW)).toHaveLength(1);
  });
});

describe('fetchNews', () => {
  it('parseia itens do endpoint', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: () => Promise.resolve({ at: new Date(NOW).toISOString(), items: [raw()] }),
    })) as unknown as typeof fetch;
    const res = await fetchNews({ endpoint: 'https://feed.test/news', fetchImpl });
    expect(res.status).toBe('ok');
    expect(res.items).toHaveLength(1);
  });

  it('em falha retorna offline (sem lançar)', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 500, json: () => Promise.resolve({}) })) as unknown as typeof fetch;
    const res = await fetchNews({ endpoint: 'https://feed.test/news', fetchImpl });
    expect(res.status).toBe('offline');
  });
});
