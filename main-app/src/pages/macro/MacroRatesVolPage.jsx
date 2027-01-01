// MARKET — Juros, curva e vol regime (página única). Compõe os builders do motor.
import React, { useMemo } from 'react';
import ModuleTabs from '../../ModuleTabs';
import useMarketData from '../../useMarketData';
import MacroRatesVol from '@apps/ui/market/MacroRatesVol';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import {
  MACRO_SYMBOLS,
  buildRatesLiquidity,
  buildCreditStress,
  buildYieldCurve,
  buildYieldSpreads,
  buildVolRegime,
} from '@apps/lib/db';

export default function MacroRatesVolPage() {
  const { quotes, loading, error, at, stale, reload } = useMarketData('macro', MACRO_SYMBOLS, {
    range: '1mo',
    interval: '1d',
    autoRefreshMs: 120000,
  });

  const data = useMemo(() => {
    if (!quotes) return null;
    const curve = buildYieldCurve(quotes);
    return {
      rows: buildRatesLiquidity(quotes),
      credit: buildCreditStress(quotes),
      curve,
      spreads: buildYieldSpreads(curve),
      vol: buildVolRegime(quotes),
    };
  }, [quotes]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Market</h1>
      </div>
      <ModuleTabs module="market" />

      {error && (!quotes || quotes.size === 0) ? (
        <ActionableError error={error} onRetry={reload} label="juros e volatilidade" />
      ) : !data ? (
        <DashSkeleton cards={1} widgets={1} />
      ) : (
        <MacroRatesVol
          rows={data.rows}
          credit={data.credit}
          curve={data.curve}
          spreads={data.spreads}
          vol={data.vol}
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
