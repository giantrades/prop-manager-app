// MACRO — builders do dashboard principal (grupos, resumo, pulso, movers).
import { describe, it, expect } from 'vitest';
import type { MarketQuote } from '../marketData';
import {
  buildMacroDashboard,
  buildMacroSummary,
  buildMacroPulse,
  buildMacroMovers,
  MACRO_DASH_GROUPS,
} from '../macroDashboard';

const T = Date.UTC(2026, 0, 2);

function q(symbol: string, price: number, changePct: number | null, change: number | null = null): MarketQuote {
  return {
    symbol: symbol.toUpperCase(),
    price,
    previousClose: price - (change ?? 0),
    change,
    changePct,
    currency: 'USD',
    name: symbol,
    exchange: 'X',
    volume: 1_000_000,
    marketTime: T,
    series: [[T - 86400000, price * 0.99], [T, price]],
    at: new Date(T).toISOString(),
  };
}

function map(...quotes: MarketQuote[]): Map<string, MarketQuote> {
  const m = new Map<string, MarketQuote>();
  for (const x of quotes) m.set(x.symbol, x);
  return m;
}

describe('buildMacroDashboard', () => {
  it('monta grupos e marca yields com unidade yield', () => {
    const quotes = map(
      q('SPY', 500, 0.01),
      q('^TNX', 4.2, 0.005, 0.02),
      q('BTC-USD', 60000, 0.02),
    );
    const groups = buildMacroDashboard(quotes);
    const ids = groups.map((g) => g.id);
    expect(ids).toContain('indices');
    expect(ids).toContain('rates');
    expect(ids).toContain('crypto');
    const tnx = groups.find((g) => g.id === 'rates')?.rows.find((r) => r.symbol === '^TNX');
    expect(tnx?.unit).toBe('yield');
    expect(tnx?.price).toBeCloseTo(4.2);
  });

  it('não inclui grupos sem cotação', () => {
    const groups = buildMacroDashboard(map(q('SPY', 500, 0.01)));
    expect(groups.map((g) => g.id)).toEqual(['indices']);
    expect(MACRO_DASH_GROUPS.length).toBeGreaterThan(4);
  });
});

describe('buildMacroSummary', () => {
  it('resume ações, juros (bp) e câmbio', () => {
    const quotes = map(
      q('SPY', 500, 0.01),
      q('QQQ', 400, 0.02),
      q('IWM', 200, -0.005),
      q('^TNX', 4.2, 0.005, 0.02),
      q('DX-Y.NYB', 100, 0.003),
    );
    const lines = buildMacroSummary(quotes);
    const equities = lines.find((l) => l.id === 'equities');
    expect(equities?.tone).toBe('pos');
    expect(equities?.items[0].changePct).toBeCloseTo(0.01);
    const rates = lines.find((l) => l.id === 'rates');
    expect(rates?.items[0].bp).toBeCloseTo(2);
    expect(rates?.tone).toBe('neg'); // yield subindo
  });
});

describe('buildMacroPulse', () => {
  it('classifica RISK-OFF quando sinais negativos dominam', () => {
    const quotes = map(
      q('SPY', 500, -0.01),
      q('^VIX', 30, 0.10),
      q('HYG', 99, -0.01),
      q('IEF', 101, 0.01),
      q('DX-Y.NYB', 102, 0.01),
      q('^TNX', 4.5, 0.01, 0.03),
    );
    const pulse = buildMacroPulse(quotes);
    expect(pulse.label).toBe('RISK-OFF');
    expect(pulse.signals.find((s) => s.id === 'vol')?.tone).toBe('neg');
  });

  it('classifica RISK-ON quando tudo ajuda', () => {
    const quotes = map(
      q('SPY', 500, 0.01),
      q('^VIX', 15, -0.05),
      q('HYG', 101, 0.01),
      q('IEF', 99, -0.005),
      q('DX-Y.NYB', 98, -0.005),
      q('^TNX', 4.0, -0.01, -0.02),
    );
    expect(buildMacroPulse(quotes).label).toBe('RISK-ON');
  });
});

describe('buildMacroMovers', () => {
  it('separa maiores altas e baixas', () => {
    const quotes = map(
      q('SPY', 500, 0.01),
      q('GC=F', 2000, 0.03),
      q('CL=F', 70, -0.04),
      q('BTC-USD', 60000, 0.02),
    );
    const { up, down } = buildMacroMovers(quotes, 2);
    expect(up[0].symbol).toBe('GC=F');
    expect(down[0].symbol).toBe('CL=F');
    expect(up).toHaveLength(2);
    expect(down).toHaveLength(2);
  });
});
