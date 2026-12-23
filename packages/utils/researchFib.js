// Fibonacci levels used by the Research Lab chart.
// Stored `ratio` is the multiplier in: price = to + (from - to) * ratio.
// Convention: 0% at `to`, 100% at `from`; negative retracements project beyond 0%
// and positive extensions >100% project beyond the 100% anchor (`from`).
export const RESEARCH_FIB_LEVELS = [
  { ratio: -0.3471, label: '-34.71%', tone: 'negative' },
  { ratio: -0.1111, label: '-11.11%', tone: 'negative' },
  { ratio: 0, label: '0%', tone: 'main' },
  { ratio: 0.236, label: '23.6%', tone: 'main' },
  { ratio: 0.382, label: '38.2%', tone: 'main' },
  { ratio: 0.5, label: '50%', tone: 'main' },
  { ratio: 0.618, label: '61.8%', tone: 'main' },
  { ratio: 0.786, label: '78.6%', tone: 'main' },
  { ratio: 1, label: '100%', tone: 'main' },
  { ratio: 1.618, label: '161.8%', tone: 'extension' },
  { ratio: 2, label: '200%', tone: 'extension' },
  { ratio: 2.618, label: '261.8%', tone: 'extension' },
];

export const RESEARCH_FIB_RATIOS = RESEARCH_FIB_LEVELS.map((level) => level.ratio);

export function fibLevelPrice(fromPrice, toPrice, ratio) {
  return toPrice + (fromPrice - toPrice) * ratio;
}

export function fibLevelForRatio(ratio) {
  return RESEARCH_FIB_LEVELS.find((level) => Math.abs(level.ratio - ratio) < 1e-6) || null;
}

export function fibLevelLabel(ratio) {
  const known = fibLevelForRatio(ratio);
  if (known) return known.label;
  const pct = Number((ratio * 100).toFixed(2));
  return `${pct}%`;
}

export function fibLevelTone(ratio) {
  return fibLevelForRatio(ratio)?.tone || 'main';
}
