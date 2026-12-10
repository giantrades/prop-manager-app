// MARKET — Breadth Hub (container). Amplitude + temas + fatores numa página só.
import React, { useMemo } from 'react';
import ModuleTabs from '../../ModuleTabs';
import useMarketData from '../../useMarketData';
import MarketBreadthHub from '@apps/ui/market/MarketBreadthHub';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import {
  MARKET_FULL_SYMBOLS,
  buildBreadthDetail,
  buildThemes,
  buildFactors,
} from '@apps/lib/db';

export default function MarketBreadthPage() {
  const { quotes, loading, error, at, stale, reload } = useMarketData('market', MARKET_FULL_SYMBOLS, {
    range: '5d',
    interval: '1d',
    autoRefreshMs: 60000,
  });

  const data = useMemo(() => (quotes ? {
    breadth: buildBreadthDetail(quotes),
    themes: buildThemes(quotes),
    factors: buildFactors(quotes),
  } : null), [quotes]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Market</h1>
      </div>
      <ModuleTabs module="market" />

      {error && (!quotes || quotes.size === 0) ? (
        <ActionableError error={error} onRetry={reload} label="o breadth" />
      ) : !data ? (
        <DashSkeleton cards={1} widgets={1} />
      ) : (
        <MarketBreadthHub
          breadth={data.breadth}
          themes={data.themes}
          factors={data.factors}
          at={at}
          loading={loading}
          stale={stale}
          error={error}
          onRefresh={reload}
        />
      )}
    </div>
  );
}
