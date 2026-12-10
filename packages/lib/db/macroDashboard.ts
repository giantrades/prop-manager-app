// MACRO — dashboard da tela principal: grupos de cartões, resumo do dia, pulso de risco,
// movers e uma leitura curta de "o que está acontecendo".
//
// READ-ONLY. Usa os mesmos `MACRO_SYMBOLS`/`MarketQuote` do módulo Macro.
// Fonte: DOCS/10_MODULES/market/00-spec.md.

import type { MarketQuote } from './marketData';
import type { MacroDef } from './marketMacro';

export interface MacroRow {
  symbol: string;
  label: string;
  kind: NonNullable<MacroDef['kind']>;
  unit: 'price' | 'yield';
  price: number;
  changePct: number | null;
  series: Array<[number, number]>;
}

export interface MacroGroup {
  id: string;
  label: string;
  rows: MacroRow[];
}

export interface MacroSummaryItem {
  label: string;
  changePct: number | null;
  value?: number | null;
  bp?: number | null;
}

export interface MacroSummaryLine {
  id: string;
  label: string;
  tone: 'pos' | 'neg' | 'neu';
  items: MacroSummaryItem[];
}

export interface MacroPulseSignal {
  id: string;
  label: string;
  reading: string;
  tone: 'pos' | 'neg' | 'neu';
}

export interface MacroPulse {
  score: number;
  label: 'RISK-ON' | 'NEUTRAL' | 'RISK-OFF';
  signals: MacroPulseSignal[];
}

export interface MacroMover {
  symbol: string;
  label: string;
  price: number;
  changePct: number;
}

export const MACRO_DASH_GROUPS: Array<{ id: string; label: string; defs: MacroDef[] }> = [
  {
    id: 'indices',
    label: 'Índices',
    defs: [
      { symbol: 'SPY', label: 'S&P 500', kind: 'index' },
      { symbol: 'QQQ', label: 'Nasdaq 100', kind: 'index' },
      { symbol: 'IWM', label: 'Russell 2000', kind: 'index' },
      { symbol: 'EFA', label: 'Developed ex-US', kind: 'index' },
      { symbol: 'EEM', label: 'Emerging markets', kind: 'index' },
    ],
  },
  {
    id: 'rates',
    label: 'Juros & crédito',
    defs: [
      { symbol: '^TNX', label: 'US 10Y', kind: 'yield' },
      { symbol: '^FVX', label: 'US 5Y', kind: 'yield' },
      { symbol: '^IRX', label: 'US 3M', kind: 'yield' },
      { symbol: '^TYX', label: 'US 30Y', kind: 'yield' },
      { symbol: 'TLT', label: 'Treasury 20Y+', kind: 'etf' },
      { symbol: 'IEF', label: 'Treasury 7-10Y', kind: 'etf' },
      { symbol: 'HYG', label: 'HY credit', kind: 'etf' },
      { symbol: 'LQD', label: 'IG credit', kind: 'etf' },
      { symbol: 'TIP', label: 'TIPS', kind: 'etf' },
    ],
  },
  {
    id: 'fx',
    label: 'Câmbio',
    defs: [
      { symbol: 'DX-Y.NYB', label: 'Dollar index', kind: 'fx' },
      { symbol: 'EURUSD=X', label: 'EUR/USD', kind: 'fx' },
      { symbol: 'USDJPY=X', label: 'USD/JPY', kind: 'fx' },
      { symbol: 'GBPUSD=X', label: 'GBP/USD', kind: 'fx' },
      { symbol: 'USDBRL=X', label: 'USD/BRL', kind: 'fx' },
    ],
  },
  {
    id: 'commodities',
    label: 'Commodities',
    defs: [
      { symbol: 'GC=F', label: 'Gold', kind: 'commodity' },
      { symbol: 'SI=F', label: 'Silver', kind: 'commodity' },
      { symbol: 'CL=F', label: 'WTI crude', kind: 'commodity' },
      { symbol: 'NG=F', label: 'Natural gas', kind: 'commodity' },
      { symbol: 'HG=F', label: 'Copper', kind: 'commodity' },
    ],
  },
  {
    id: 'crypto',
    label: 'Cripto',
    defs: [
      { symbol: 'BTC-USD', label: 'Bitcoin', kind: 'crypto' },
      { symbol: 'ETH-USD', label: 'Ethereum', kind: 'crypto' },
    ],
  },
  {
    id: 'vol',
    label: 'Volatilidade',
    defs: [
      { symbol: '^VIX', label: 'VIX', kind: 'vol' },
      { symbol: '^VIX3M', label: 'VIX 3M', kind: 'vol' },
      { symbol: '^VIX6M', label: 'VIX 6M', kind: 'vol' },
    ],
  },
];

const MOVER_DEFS: MacroDef[] = [
  { symbol: 'SPY', label: 'S&P 500' },
  { symbol: 'QQQ', label: 'Nasdaq 100' },
  { symbol: 'IWM', label: 'Russell 2000' },
  { symbol: 'EEM', label: 'Emerging markets' },
  { symbol: 'GC=F', label: 'Gold' },
  { symbol: 'SI=F', label: 'Silver' },
  { symbol: 'CL=F', label: 'WTI crude' },
  { symbol: 'NG=F', label: 'Natural gas' },
  { symbol: 'HG=F', label: 'Copper' },
  { symbol: 'BTC-USD', label: 'Bitcoin' },
  { symbol: 'ETH-USD', label: 'Ethereum' },
  { symbol: 'DX-Y.NYB', label: 'Dollar index' },
  { symbol: 'EURUSD=X', label: 'EUR/USD' },
  { symbol: 'TLT', label: 'Treasury 20Y+' },
  { symbol: 'HYG', label: 'HY credit' },
  { symbol: 'LQD', label: 'IG credit' },
];

function mq(quotes: Map<string, MarketQuote>, symbol: string): MarketQuote | undefined {
  return quotes.get(symbol.toUpperCase());
}

function avgChange(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

function toneFrom(delta: number | null, pos = 0.001, neg = -0.001): 'pos' | 'neg' | 'neu' {
  if (delta == null) return 'neu';
  if (delta >= pos) return 'pos';
  if (delta <= neg) return 'neg';
  return 'neu';
}

function bpOf(q: MarketQuote | undefined): number | null {
  if (!q || q.change == null) return null;
  return q.change * 100;
}

export function buildMacroDashboard(quotes: Map<string, MarketQuote>): MacroGroup[] {
  return MACRO_DASH_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    rows: g.defs
      .map((d) => {
        const q = mq(quotes, d.symbol);
        if (!q) return null;
        const kind = d.kind ?? 'etf';
        const row: MacroRow = {
          symbol: d.symbol,
          label: d.label,
          kind,
          unit: kind === 'yield' ? 'yield' : 'price',
          price: q.price,
          changePct: q.changePct,
          series: q.series,
        };
        return row;
      })
      .filter((r): r is MacroRow => r != null),
  })).filter((g) => g.rows.length > 0);
}

export function buildMacroSummary(quotes: Map<string, MarketQuote>): MacroSummaryLine[] {
  const spx = mq(quotes, 'SPY');
  const ndx = mq(quotes, 'QQQ');
  const rut = mq(quotes, 'IWM');
  const tnx = mq(quotes, '^TNX');
  const fvx = mq(quotes, '^FVX');
  const dxy = mq(quotes, 'DX-Y.NYB');
  const eur = mq(quotes, 'EURUSD=X');
  const jpy = mq(quotes, 'USDJPY=X');
  const gold = mq(quotes, 'GC=F');
  const oil = mq(quotes, 'CL=F');
  const copper = mq(quotes, 'HG=F');
  const btc = mq(quotes, 'BTC-USD');
  const eth = mq(quotes, 'ETH-USD');
  const vix = mq(quotes, '^VIX');
  const hyg = mq(quotes, 'HYG');
  const ief = mq(quotes, 'IEF');

  const eqAvg = avgChange([spx?.changePct, ndx?.changePct, rut?.changePct]);
  const cmdAvg = avgChange([gold?.changePct, oil?.changePct, copper?.changePct]);
  const cryptoAvg = avgChange([btc?.changePct, eth?.changePct]);
  const credit = hyg?.changePct != null && ief?.changePct != null ? hyg.changePct - ief.changePct : null;
  const tnxBp = bpOf(tnx);

  return [
    {
      id: 'equities',
      label: 'Ações',
      tone: toneFrom(eqAvg),
      items: [
        { label: 'S&P', changePct: spx?.changePct ?? null },
        { label: 'Nasdaq', changePct: ndx?.changePct ?? null },
        { label: 'Russell', changePct: rut?.changePct ?? null },
      ],
    },
    {
      id: 'rates',
      label: 'Juros',
      tone: tnxBp == null ? 'neu' : tnxBp > 0 ? 'neg' : tnxBp < 0 ? 'pos' : 'neu',
      items: [
        { label: '10y', changePct: tnx?.changePct ?? null, value: tnx?.price ?? null, bp: tnxBp },
        { label: '5y', changePct: fvx?.changePct ?? null, value: fvx?.price ?? null, bp: bpOf(fvx) },
      ],
    },
    {
      id: 'fx',
      label: 'Dólar',
      tone: toneFrom(dxy?.changePct != null ? -dxy.changePct : null),
      items: [
        { label: 'DXY', changePct: dxy?.changePct ?? null },
        { label: 'EUR', changePct: eur?.changePct ?? null },
        { label: 'JPY', changePct: jpy?.changePct ?? null },
      ],
    },
    {
      id: 'commodities',
      label: 'Commodities',
      tone: toneFrom(cmdAvg),
      items: [
        { label: 'Ouro', changePct: gold?.changePct ?? null },
        { label: 'Petróleo', changePct: oil?.changePct ?? null },
        { label: 'Cobre', changePct: copper?.changePct ?? null },
      ],
    },
    {
      id: 'crypto',
      label: 'Cripto',
      tone: toneFrom(cryptoAvg),
      items: [
        { label: 'BTC', changePct: btc?.changePct ?? null },
        { label: 'ETH', changePct: eth?.changePct ?? null },
      ],
    },
    {
      id: 'vol',
      label: 'Volatilidade',
      tone: vix?.changePct == null ? 'neu' : vix.changePct > 0 ? 'neg' : 'pos',
      items: [{ label: 'VIX', changePct: vix?.changePct ?? null, value: vix?.price ?? null }],
    },
    {
      id: 'credit',
      label: 'Crédito',
      tone: toneFrom(credit, 0.002, -0.002),
      items: [
        { label: 'HY', changePct: hyg?.changePct ?? null },
        { label: 'Treasury', changePct: ief?.changePct ?? null },
      ],
    },
  ];
}

export function buildMacroPulse(quotes: Map<string, MarketQuote>): MacroPulse {
  const spy = mq(quotes, 'SPY');
  const vix = mq(quotes, '^VIX');
  const vix3m = mq(quotes, '^VIX3M');
  const hyg = mq(quotes, 'HYG');
  const ief = mq(quotes, 'IEF');
  const dxy = mq(quotes, 'DX-Y.NYB');
  const tnx = mq(quotes, '^TNX');

  const credit = hyg?.changePct != null && ief?.changePct != null ? hyg.changePct - ief.changePct : null;
  const tnxBp = bpOf(tnx);

  const signals: MacroPulseSignal[] = [
    {
      id: 'equities',
      label: 'Ações',
      reading: spy?.changePct != null ? `${spy.changePct >= 0 ? '+' : ''}${(spy.changePct * 100).toFixed(1)}%` : '—',
      tone: toneFrom(spy?.changePct),
    },
    {
      id: 'vol',
      label: 'Vol',
      reading: vix ? `VIX ${vix.price.toFixed(1)}${vix3m ? '' : ''}` : '—',
      tone: vix == null ? 'neu' : vix.price < 18 ? 'pos' : vix.price > 24 ? 'neg' : 'neu',
    },
    {
      id: 'credit',
      label: 'Crédito',
      reading: credit != null ? `${credit >= 0 ? '+' : ''}${(credit * 100).toFixed(2)}% HY-Tsy` : '—',
      tone: toneFrom(credit, 0.002, -0.002),
    },
    {
      id: 'dollar',
      label: 'Dólar',
      reading: dxy?.changePct != null ? `${dxy.changePct >= 0 ? '+' : ''}${(dxy.changePct * 100).toFixed(2)}%` : '—',
      tone: toneFrom(dxy?.changePct != null ? -dxy.changePct : null, 0.005, -0.005),
    },
    {
      id: 'rates',
      label: 'Juros',
      reading: tnxBp != null ? `${tnxBp >= 0 ? '+' : ''}${tnxBp.toFixed(0)} bp` : '—',
      tone: tnxBp == null ? 'neu' : tnxBp > 0 ? 'neg' : tnxBp < 0 ? 'pos' : 'neu',
    },
  ];

  const raw = signals.reduce((a, s) => a + (s.tone === 'pos' ? 1 : s.tone === 'neg' ? -1 : 0), 0);
  const score = raw / signals.length;
  const label: MacroPulse['label'] = score >= 0.2 ? 'RISK-ON' : score <= -0.2 ? 'RISK-OFF' : 'NEUTRAL';

  return { score, label, signals };
}

export function buildMacroMovers(quotes: Map<string, MarketQuote>, n = 5): { up: MacroMover[]; down: MacroMover[] } {
  const rows: MacroMover[] = MOVER_DEFS.map((d) => {
    const q = mq(quotes, d.symbol);
    if (!q || q.changePct == null) return null;
    return { symbol: d.symbol, label: d.label, price: q.price, changePct: q.changePct };
  }).filter((r): r is MacroMover => r != null);

  const sorted = [...rows].sort((a, b) => b.changePct - a.changePct);
  return { up: sorted.slice(0, n), down: sorted.slice(-n).reverse() };
}
