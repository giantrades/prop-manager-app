// MACRO — News (container). Curadoria feita no cliente (`rankNews`).
import React, { useMemo, useState } from 'react';
import ModuleTabs from '../../ModuleTabs';
import useNews from '../../useNews';
import MacroNews from '@apps/ui/market/MacroNews';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import { DEFAULT_NEWS_FILTERS, rankNews } from '@apps/lib/db';

export default function MacroNewsPage() {
  const { result, loading, reload } = useNews('news');
  const [filters, setFilters] = useState(DEFAULT_NEWS_FILTERS);

  const items = useMemo(() => (result ? rankNews(result.items, filters) : []), [result, filters]);
  const status = result?.status ?? 'ok';

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Macro</h1>
      </div>
      <ModuleTabs module="market" />

      {!result && loading ? (
        <DashSkeleton cards={1} widgets={1} />
      ) : !result || (result.items.length === 0 && status === 'offline') ? (
        <ActionableError
          error={status === 'offline' ? 'feed de notícias indisponível' : 'sem notícias no momento'}
          onRetry={reload}
          label="as notícias"
        />
      ) : (
        <MacroNews
          items={items}
          filters={filters}
          onChange={setFilters}
          at={result.at}
          loading={loading}
          status={status}
          error={status === 'offline' ? 'feed offline' : null}
          onRefresh={reload}
        />
      )}
    </div>
  );
}
