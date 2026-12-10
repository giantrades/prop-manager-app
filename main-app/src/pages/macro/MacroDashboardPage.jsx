// MACRO — Dashboard principal (container). Absorve o antigo "Live": pulso de regime,
// alerts objetivos e breadth intraday, além dos grupos cross-asset.
import React, { useMemo } from 'react';
import ModuleTabs from '../../ModuleTabs';
import useMarketData from '../../useMarketData';
import MacroDashboard from '@apps/ui/market/MacroDashboard';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import {
  MACRO_SYMBOLS,
  SESSION_SYMBOLS,
  SESSION_TAPE,
  buildMacroDashboard,
  buildMacroSummary,
  buildMacroPulse,
  buildMacroMovers,
  buildAlerts,
  buildIntradayBreadth,
} from '@apps/lib/db';

export default function MacroDashboardPage() {
  const daily = useMarketData('macro', MACRO_SYMBOLS, {
    range: '1mo',
    interval: '1d',
    autoRefreshMs: 60000,
  });
  const intraday = useMarketData('macro-session', SESSION_SYMBOLS, {
    range: '1d',
    interval: '5m',
    autoRefreshMs: 60000,
  });

  const data = useMemo(() => (daily.quotes ? {
    groups: buildMacroDashboard(daily.quotes),
    summary: buildMacroSummary(daily.quotes),
    pulse: buildMacroPulse(daily.quotes),
    movers: buildMacroMovers(daily.quotes),
    alerts: buildAlerts(daily.quotes),
  } : null), [daily.quotes]);

  const breadth = useMemo(
    () => (intraday.quotes ? buildIntradayBreadth(intraday.quotes, SESSION_TAPE) : null),
    [intraday.quotes],
  );

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Macro</h1>
      </div>
      <ModuleTabs module="market" />

      {daily.error && (!daily.quotes || daily.quotes.size === 0) ? (
        <ActionableError error={daily.error} onRetry={daily.reload} label="o painel macro" />
      ) : !data ? (
        <DashSkeleton cards={1} widgets={1} />
      ) : (
        <MacroDashboard
          groups={data.groups}
          summary={data.summary}
          pulse={data.pulse}
          movers={data.movers}
          alerts={data.alerts}
          intraday={breadth}
          at={daily.at}
          loading={daily.loading}
          stale={daily.stale}
          error={daily.error}
          onRefresh={daily.reload}
        />
      )}
    </div>
  );
}
