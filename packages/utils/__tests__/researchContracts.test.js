import { describe, expect, it } from 'vitest';
import { buildContractShortcuts, resolveContractShortcut } from '../researchContracts.js';

describe('research contract shortcuts', () => {
  it('keeps verified futures contracts when available', () => {
    const symbols = [{ symbol: '/MGCG27:XCEC' }, { symbol: '/GCG27:XCEC' }];
    expect(resolveContractShortcut(symbols, { root: 'MGC', symbol: '/MGCG27:XCEC' })).toBe('/MGCG27:XCEC');
  });

  it('falls back to another contract of the same root when the preferred one is missing', () => {
    const symbols = [{ symbol: '/MNQM27:XCME' }];
    expect(buildContractShortcuts(symbols).find((item) => item.root === 'MNQ')?.symbol).toBe('/MNQM27:XCME');
  });

  it('detects CFD symbols for gold and Nasdaq when futures are absent', () => {
    const symbols = [
      { symbol: 'XAUUSD' },
      { symbol: 'US100.cash' },
      { symbol: 'EURUSD' },
    ];
    const shortcuts = buildContractShortcuts(symbols);
    expect(shortcuts).toHaveLength(2);
    expect(shortcuts.find((item) => item.market === 'cfd' && item.root === 'XAU')?.symbol).toBe('XAUUSD');
    expect(shortcuts.find((item) => item.market === 'cfd' && item.root === 'NQCFD')?.symbol).toBe('US100.cash');
    expect(shortcuts.every((item) => item.market === 'cfd')).toBe(true);
  });

  it('supports broker-style CFD names through patterns and avoids nonexistent shortcuts', () => {
    const symbols = [
      { symbol: 'GOLD.spot' },
      { symbol: 'NAS100' },
      { symbol: 'BTCUSD' },
    ];
    const shortcuts = buildContractShortcuts(symbols);
    expect(shortcuts.map((item) => item.symbol)).toEqual(['GOLD.spot', 'NAS100']);
    expect(buildContractShortcuts([{ symbol: 'BTCUSD' }])).toEqual([]);
  });
});
