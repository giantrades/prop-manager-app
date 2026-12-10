// MARKET — Heatmap unificado. Um seletor alterna entre Setores, ETFs, Temas e Fatores.
// (ETF map deixou de ser aba separada.)
import React, { useEffect, useMemo, useState } from 'react';
import ModuleTabs from '../../ModuleTabs';
import useMarketData from '../../useMarketData';
import MarketHeatmap from '@apps/ui/market/MarketHeatmap';
import MarketEtfMap from '@apps/ui/market/MarketEtfMap';
import MarketBasketHeatmap from '@apps/ui/market/MarketBasketHeatmap';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import {
  MARKET_FULL_SYMBOLS,
  buildHeatmap,
  buildEtfMap,
  buildThemes,
  buildFactors,
} from '@apps/lib/db';

const VIEW_KEY = 'market:heatmap-view:v1';
const VIEWS = [
  { id: 'sectors', label: 'Setores', note: 'Blocos = setores GICS; dentro, empresas por capitalização.' },
  { id: 'etfs', label: 'ETFs', note: 'ETFs agrupados por categoria; tamanho ≈ AUM; cor = variação do dia.' },
  { id: 'themes', label: 'Temas', note: 'Cestas temáticas; tamanho = nº de ativos; cor = variação média.' },
  { id: 'factors', label: 'Fatores', note: 'Estilos (growth/value/momentum…); tamanho = nº de ativos; cor = variação média.' },
];

function loadView() {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return VIEWS.some((x) => x.id === v) ? v : 'sectors';
  } catch {
    return 'sectors';
  }
}

export default function MarketHeatmapPage() {
  const { quotes, loading, error, at, stale, reload } = useMarketData('market', MARKET_FULL_SYMBOLS, {
    range: '5d',
    interval: '1d',
    autoRefreshMs: 60000,
  });
  const [view, setView] = useState(loadView);

  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* noop */ }
  }, [view]);

  const data = useMemo(() => (quotes ? {
    sectors: buildHeatmap(quotes),
    etfs: buildEtfMap(quotes),
    themes: buildThemes(quotes),
    factors: buildFactors(quotes),
  } : null), [quotes]);

  const current = VIEWS.find((v) => v.id === view) ?? VIEWS[0];

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Market</h1>
      </div>
      <ModuleTabs module="market" />

      <div className="mk-presets" role="group" aria-label="Tipo de heatmap">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            className={`mk-btn${view === v.id ? ' is-active' : ''}`}
            onClick={() => setView(v.id)}
            aria-pressed={view === v.id}
          >
            {v.label}
          </button>
        ))}
      </div>
      <p className="mk-subtitle">{current.note}</p>

      {error && (!quotes || quotes.size === 0) ? (
        <ActionableError error={error} onRetry={reload} label="o heatmap" />
      ) : !data ? (
        <DashSkeleton cards={1} widgets={1} />
      ) : view === 'etfs' ? (
        <MarketEtfMap categories={data.etfs} at={at} loading={loading} stale={stale} error={error} onRefresh={reload} />
      ) : view === 'themes' ? (
        <MarketBasketHeatmap
          scores={data.themes}
          title="Heatmap de temas"
          at={at}
          loading={loading}
          stale={stale}
          error={error}
          onRefresh={reload}
        />
      ) : view === 'factors' ? (
        <MarketBasketHeatmap
          scores={data.factors}
          title="Heatmap de fatores"
          at={at}
          loading={loading}
          stale={stale}
          error={error}
          onRefresh={reload}
        />
      ) : (
        <MarketHeatmap sectors={data.sectors} at={at} loading={loading} stale={stale} error={error} onRefresh={reload} />
      )}
    </div>
  );
}
