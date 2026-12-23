// Shortcuts shown in the Research Lab. The symbol input always accepts any symbol
// returned by the bridge, so CFDs/broker-specific names never depend on this list.
export const RESEARCH_FUTURES_SHORTCUTS = [
  { root: 'MGC', label: 'MGC Fev/27 — Micro Gold', symbol: '/MGCG27:XCEC', market: 'future' },
  { root: 'GC', label: 'GC Fev/27 — Gold', symbol: '/GCG27:XCEC', market: 'future' },
  { root: 'MNQ', label: 'MNQ Mar/27 — Micro Nasdaq', symbol: '/MNQH27:XCME', market: 'future' },
  { root: 'NQ', label: 'NQ Mar/27 — E-mini Nasdaq', symbol: '/NQH27:XCME', market: 'future' },
];

// Suffix segments used by common CFD feeds in Quantower/brokers; detection is
// intentionally broad and only uses symbols actually available in the connection.
export const RESEARCH_CFD_SHORTCUTS = [
  {
    root: 'XAU',
    label: 'Ouro CFD',
    market: 'cfd',
    exact: ['XAUUSD', 'XAUUSD.CASH', 'XAU/USD', 'GOLD', 'GOLD.USD', 'GOLDUSD', 'GOLD.CASH'],
    patterns: [/(XAU|GOLD)/i],
  },
  {
    root: 'NQCFD',
    label: 'Nasdaq CFD',
    market: 'cfd',
    exact: ['US100', 'US100.CASH', 'NAS100', 'NAS100.CASH', 'USTEC', 'USTEC.CASH', 'NASDAQ100', 'NQ100', 'US100USD'],
    patterns: [/(US100|NAS100|USTEC|NASDAQ100|NQ100|TECH100)/i],
  },
];

const CONTRACT_RE = (root) => new RegExp(`^/${root}[FGHJKMNQUVXZ]\\d{2}:`);
const compact = (value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function resolveContractShortcut(availableSymbols, shortcut) {
  const list = Array.isArray(availableSymbols) ? availableSymbols : [];
  const names = list
    .map((item) => (typeof item === 'string' ? item : item?.symbol))
    .filter(Boolean);
  if (shortcut.symbol && names.includes(shortcut.symbol)) return shortcut.symbol;
  if (shortcut.market === 'cfd') {
    const exact = (shortcut.exact || []).map(compact);
    const exactMatch = names.find((name) => exact.includes(compact(name)));
    if (exactMatch) return exactMatch;
    const patternMatch = names.find((name) => (shortcut.patterns || []).some((pattern) => pattern.test(name)));
    return patternMatch || null;
  }
  const pattern = CONTRACT_RE(shortcut.root);
  const fallback = names.find((name) => pattern.test(name));
  if (fallback) return fallback;
  // Keep legacy fallback only while symbols are still loading; if a list was
  // supplied and the contract is absent, do not render a shortcut that would fail.
  return list.length === 0 ? shortcut.symbol : null;
}

export function buildContractShortcuts(availableSymbols) {
  const futures = RESEARCH_FUTURES_SHORTCUTS
    .map((shortcut) => ({ ...shortcut, symbol: resolveContractShortcut(availableSymbols, shortcut) }))
    .filter((shortcut) => shortcut.symbol);
  const cfds = RESEARCH_CFD_SHORTCUTS
    .map((shortcut) => ({ ...shortcut, symbol: resolveContractShortcut(availableSymbols, shortcut) }))
    .filter((shortcut) => shortcut.symbol)
    .map((shortcut) => ({ ...shortcut, label: `${shortcut.label} (${shortcut.symbol})` }));
  const seen = new Set();
  return [...futures, ...cfds].filter((item) => {
    if (seen.has(item.symbol)) return false;
    seen.add(item.symbol);
    return true;
  });
}
