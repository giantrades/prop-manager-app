// NEWS — hook SWR por chave (auto-refresh 120s, pausa com aba oculta).
import { useCallback, useEffect, useState } from 'react';
import { fetchNews } from '@apps/lib/db';

const cache = new Map();

export default function useNews(key = 'news', opts = {}) {
  const { autoRefreshMs = 120000 } = opts;
  const [state, setState] = useState(() => {
    const hit = cache.get(key);
    if (hit) return { loading: false, ...hit };
    return { loading: true, result: null };
  });

  const run = useCallback(async (showLoading) => {
    if (showLoading) setState((s) => ({ ...s, loading: true }));
    const result = await fetchNews(opts);
    const payload = { result };
    cache.set(key, payload);
    setState({ loading: false, ...payload });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { run(!cache.has(key)); }, [run, key]);

  useEffect(() => {
    if (!autoRefreshMs) return undefined;
    const id = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') run(false);
    }, autoRefreshMs);
    return () => clearInterval(id);
  }, [run, autoRefreshMs]);

  return { ...state, reload: () => run(false) };
}
