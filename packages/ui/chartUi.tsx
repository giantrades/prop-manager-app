// Padrão único para gráficos (Recharts): margens, eixos, tooltip e legenda HTML.
// Evita legenda cortada dentro do SVG, eixos colados na borda e escala 0..4 sem dados.
import React from 'react';

export const CHART_TICK = { fontSize: 11, fill: '#a1a7b3' };
export const CHART_GRID_STROKE = 'rgba(255,255,255,0.07)';
export const CHART_MARGIN = { top: 8, right: 14, left: 0, bottom: 0 };
export const CHART_TOOLTIP_STYLE = {
  background: '#161b25',
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: 10,
  fontSize: 12,
  padding: '8px 10px',
  boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
};

export const X_AXIS_PROPS = {
  tick: CHART_TICK,
  tickLine: false,
  axisLine: { stroke: 'rgba(255,255,255,0.12)' },
  tickMargin: 8,
  minTickGap: 16,
  interval: 'preserveStartEnd',
  height: 28,
};

export const Y_AXIS_PROPS = {
  tick: CHART_TICK,
  tickLine: false,
  axisLine: false,
  tickMargin: 6,
  width: 52,
  tickFormatter: (v) => fmtAxisCompact(v),
};

/** Compacta valores do eixo Y: 0, 1.2k, 3M, -500 etc. */
export function fmtAxisCompact(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs >= 1_000_000) {
    const s = (n / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1).replace(/\.0$/, '');
    return `${s}M`;
  }
  if (abs >= 1000) {
    const s = (n / 1000).toFixed(abs >= 10_000 ? 0 : 1).replace(/\.0$/, '');
    return `${s}k`;
  }
  if (abs < 10) return String(Number(n.toFixed(1)));
  return String(Math.round(n));
}

/** YYYY-MM ou ISO date -> MM/YY (evita rótulos longos no eixo X). */
export function fmtMonthYearTick(value) {
  const s = String(value ?? '');
  if (/^\d{4}-\d{2}/.test(s)) return `${s.slice(5, 7)}/${s.slice(2, 4)}`;
  if (/^\d{2}\/\d{2}$/.test(s)) return s;
  return s;
}

/** YYYY-MM-DD ou ISO -> dd/MM. */
export function fmtDayMonthTick(value) {
  const s = String(value ?? '');
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return `${s.slice(8, 10)}/${s.slice(5, 7)}`;
  return s;
}

/** Alguma série tem valor não-zero? (evita gráfico vazio com eixo 0..4). */
export function hasChartData(rows, keys) {
  if (!Array.isArray(rows)) return false;
  return rows.some((row) => keys.some((k) => {
    const v = Number(row?.[k]);
    return Number.isFinite(v) && Math.abs(v) > 0.000001;
  }));
}

export interface ChartLegendItem {
  name: string;
  color: string;
  /** line = traço horizontal; dot/bar = quadradinho/bolinha. */
  shape?: 'line' | 'dot' | 'bar';
}

interface ChartLegendProps {
  items: ChartLegendItem[];
  align?: 'start' | 'center';
}

export function ChartLegend({ items, align = 'start' }: ChartLegendProps) {
  if (!items?.length) return null;
  return (
    <div className={`chart-legend chart-legend-${align}`} role="list" aria-label="Legenda do gráfico">
      {items.map((item) => (
        <span key={item.name} className="chart-legend-item" role="listitem">
          <span
            className={`chart-legend-swatch chart-legend-${item.shape ?? 'line'}`}
            style={{ background: item.color }}
            aria-hidden="true"
          />
          {item.name}
        </span>
      ))}
    </div>
  );
}

const CHART_UI_CSS = `
.chart-box { display: flex; flex-direction: column; gap: 8px; min-width: 0; width: 100%; }
.chart-box .recharts-wrapper:focus { outline: none; }
.chart-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 2px 4px 0; font-size: 11px; line-height: 1.3; color: var(--muted, #a1a7b3); }
.chart-legend-start { justify-content: flex-start; }
.chart-legend-center { justify-content: center; }
.chart-legend-item { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.chart-legend-swatch { flex-shrink: 0; }
.chart-legend-line { width: 14px; height: 3px; border-radius: 999px; }
.chart-legend-dot { width: 8px; height: 8px; border-radius: 50%; }
.chart-legend-bar { width: 9px; height: 9px; border-radius: 2px; }
.chart-empty { display: flex; align-items: center; justify-content: center; min-height: 160px; padding: 16px; text-align: center; font-size: 12px; color: var(--muted, #a1a7b3); border: 1px dashed rgba(255,255,255,0.12); border-radius: 12px; }
`;
if (typeof document !== 'undefined' && !document.getElementById('chart-ui-styles')) {
  const style = document.createElement('style');
  style.id = 'chart-ui-styles';
  style.textContent = CHART_UI_CSS;
  document.head.appendChild(style);
}
