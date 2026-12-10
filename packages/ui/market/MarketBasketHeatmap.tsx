// MARKET — Heatmap de CESTAS (temas/fatores). Tamanho = nº de ativos, cor = variação média.
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { squarify } from './treemap';
import useElementWidth from './useElementWidth';
import { changeClass, fmtPct, injectMarketStyles } from './marketUi';
import type { BasketScore } from '@apps/lib/db';

const GAP = 3;

function tileColor(changePct: number): string {
  const clamp = Math.max(-0.03, Math.min(0.03, changePct));
  const a = 0.22 + (0.66 * Math.abs(clamp)) / 0.03;
  if (changePct > 0) return `rgba(46,204,113,${a.toFixed(3)})`;
  if (changePct < 0) return `rgba(231,76,60,${a.toFixed(3)})`;
  return 'rgba(120,128,145,0.28)';
}

interface MarketBasketHeatmapProps {
  scores: BasketScore[];
  title: string;
  subtitle?: string;
  at?: string | null;
  loading?: boolean;
  stale?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

export default function MarketBasketHeatmap({
  scores, title, subtitle, at, loading = false, stale = false, error = null, onRefresh,
}: MarketBasketHeatmapProps) {
  useEffect(() => { injectMarketStyles(); }, []);
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const desktop = width >= 640;
  const height = desktop ? Math.max(340, Math.min(560, width * 0.46)) : 0;
  const cells = desktop && width > 0
    ? squarify(scores, (s) => Math.max(1, s.n), { x: 0, y: 0, w: width, h: height })
    : [];

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${stale ? ' stale' : ''}`} aria-hidden="true" />
          {stale ? 'Dados em cache' : title}
        </span>
        {at && <span className="mk-status">atualizado {new Date(at).toLocaleTimeString('pt-BR')}</span>}
        <span className="mk-toolbar-spacer" />
        {onRefresh && (
          <button type="button" className="mk-btn" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            <RefreshCw size={14} /> {loading ? 'Atualizando…' : 'Atualizar'}
          </button>
        )}
      </div>

      {error && <div className="cmd-warn" role="alert">Feed indisponível ({error}). Mostrando cache quando houver.</div>}
      {subtitle && <p className="mk-subtitle">{subtitle}</p>}

      <div ref={ref}>
        {scores.length === 0 ? (
          <div className="mk-group"><div className="mk-empty">Sem dados de cestas.</div></div>
        ) : desktop ? (
          <div className="mk-heatmap" style={{ height }} role="img" aria-label={`Heatmap de ${title}`}>
            {cells.map((c) => {
              const b = c.item;
              const w = Math.max(0, c.w - GAP);
              const h = Math.max(0, c.h - GAP);
              if (w < 26 || h < 20) return null;
              return (
                <div
                  key={b.id}
                  className="mk-bh-tile"
                  style={{ left: c.x + GAP / 2, top: c.y + GAP / 2, width: w, height: h, background: tileColor(b.avgChangePct) }}
                  title={`${b.label} · ${fmtPct(b.avgChangePct)} · ${(b.breadth * 100).toFixed(0)}% em alta · ${b.n} ativos`}
                >
                  <span className="mk-bh-label">{b.label}</span>
                  {h >= 34 && <span className="mk-bh-pct">{fmtPct(b.avgChangePct, 1)}</span>}
                  {h >= 58 && <span className="mk-bh-meta">{(b.breadth * 100).toFixed(0)}% ↑ · {b.n}</span>}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mk-bh-list">
            {scores.map((b) => (
              <div key={b.id} className="mk-bh-mini">
                <div className="mk-basket-head">
                  <span className="mk-basket-name">{b.label}</span>
                  <span className={changeClass(b.avgChangePct)}>{fmtPct(b.avgChangePct)}</span>
                </div>
                <div className="mk-basket-bar" aria-hidden="true">
                  <span className="mk-basket-bar-fill" style={{ width: `${(b.breadth * 100).toFixed(0)}%`, background: b.breadth >= 0.5 ? 'var(--green, #2ecc71)' : 'var(--red, #e74c3c)' }} />
                </div>
                <div className="mk-basket-meta">
                  <span>{(b.breadth * 100).toFixed(0)}% em alta</span>
                  <span className={changeClass(b.relToBench)}>rel SPY {fmtPct(b.relToBench)}</span>
                  <span>{b.n} ativos</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="mk-note">Tamanho ≈ número de ativos da cesta; cor = variação média do dia.</div>
    </div>
  );
}
