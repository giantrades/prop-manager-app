import React, { createContext, useContext, useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { useFinanceOptional } from './FinanceContext';

const CurrencyContext = createContext(null);

// Chaves no `meta` (sincronizam via Supabase) para a moeda de exibição e o câmbio.
// `fx:USDBRL` é a mesma chave usada pelo motor financeiro (wealth.ts) — taxa ÚNICA.
const CURRENCY_META_KEY = 'ui:currency';
const FX_META_KEY = 'fx:USDBRL';

function readLocalCurrency() {
  try {
    return localStorage.getItem('currency') === 'BRL' ? 'BRL' : 'USD';
  } catch {
    return 'USD';
  }
}
function readLocalRate() {
  try {
    const v = parseFloat(localStorage.getItem('usdBrlRate'));
    return Number.isFinite(v) && v > 0 ? v : 5.0;
  } catch {
    return 5.0;
  }
}
function readLocalFxMode() {
  try {
    return localStorage.getItem('usdBrlMode') === 'manual' ? 'manual' : 'auto';
  } catch {
    return 'auto';
  }
}
function readLocalFxAt() {
  try {
    return localStorage.getItem('usdBrlAt') || '';
  } catch {
    return '';
  }
}

export function CurrencyProvider({ children }) {
  const finance = useFinanceOptional();
  const [currency, setCurrencyState] = useState(readLocalCurrency);
  const [rate, setRateState] = useState(readLocalRate);
  const [fxMode, setFxModeState] = useState(readLocalFxMode);
  const [fxAt, setFxAtState] = useState(readLocalFxAt);
  const [fxRefreshTick, setFxRefreshTick] = useState(0);
  const hydrated = useRef(false);

  // Hidrata da nuvem quando o DataService estiver pronto (localStorage = cache do 1º paint).
  useEffect(() => {
    if (!finance?.ds || hydrated.current) return undefined;
    let alive = true;
    (async () => {
      try {
        const [cur, fx] = await Promise.all([
          finance.ds.meta.getKey(CURRENCY_META_KEY),
          finance.ds.meta.getKey(FX_META_KEY),
        ]);
        if (!alive) return;
        if (cur?.value === 'BRL' || cur?.value === 'USD') {
          setCurrencyState(cur.value);
          try { localStorage.setItem('currency', cur.value); } catch { /* noop */ }
        }
        const fxVal = fx?.value;
        const r = fxVal?.rate;
        if (typeof r === 'number' && r > 0) {
          setRateState(r);
          try { localStorage.setItem('usdBrlRate', String(r)); } catch { /* noop */ }
        }
        const mode = fxVal?.mode === 'manual' ? 'manual' : 'auto';
        setFxModeState(mode);
        try { localStorage.setItem('usdBrlMode', mode); } catch { /* noop */ }
        const at = typeof fxVal?.at === 'string' ? fxVal.at : '';
        if (at) {
          setFxAtState(at);
          try { localStorage.setItem('usdBrlAt', at); } catch { /* noop */ }
        }
      } catch {
        /* sem meta ainda = mantém o cache local */
      } finally {
        hydrated.current = true;
      }
    })();
    return () => { alive = false; };
  }, [finance]);

  // Modo automático: busca PTAX venda no BCB (throttle 6h) e reconsulta periodicamente.
  useEffect(() => {
    if (!finance?.ds || fxMode !== 'auto') return undefined;
    let alive = true;
    const run = async () => {
      try {
        const { refreshFxUSD } = await import('@apps/lib/db');
        const updated = await refreshFxUSD(finance.ds);
        if (!alive || !updated) return;
        setRateState(updated.rate);
        setFxAtState(updated.at);
        try {
          localStorage.setItem('usdBrlRate', String(updated.rate));
          localStorage.setItem('usdBrlAt', updated.at);
        } catch { /* noop */ }
      } catch { /* offline: mantém a taxa atual */ }
    };
    run();
    const id = setInterval(run, 30 * 60 * 1000);
    return () => { alive = false; clearInterval(id); };
  }, [finance, fxMode, fxRefreshTick]);

  const persist = useCallback((key, value) => {
    try {
      finance?.ds?.meta?.setKey(key, value);
    } catch {
      /* offline: localStorage guarda e o próximo sync sobe */
    }
  }, [finance]);

  const setCurrency = useCallback((next) => {
    const c = next === 'BRL' ? 'BRL' : 'USD';
    setCurrencyState(c);
    try { localStorage.setItem('currency', c); } catch { /* noop */ }
    persist(CURRENCY_META_KEY, c);
  }, [persist]);

  const setRate = useCallback((next) => {
    const n = Number(next) || 0;
    setRateState(n);
    setFxModeState('manual');
    const at = new Date().toISOString();
    setFxAtState(at);
    try {
      localStorage.setItem('usdBrlRate', String(n));
      localStorage.setItem('usdBrlMode', 'manual');
      localStorage.setItem('usdBrlAt', at);
    } catch { /* noop */ }
    if (n > 0) persist(FX_META_KEY, { rate: n, at, mode: 'manual', source: 'manual' });
  }, [persist]);

  const setFxMode = useCallback((next) => {
    const mode = next === 'manual' ? 'manual' : 'auto';
    setFxModeState(mode);
    try { localStorage.setItem('usdBrlMode', mode); } catch { /* noop */ }
    const ds = finance?.ds;
    if (!ds) return;
    if (mode === 'manual') {
      const at = new Date().toISOString();
      setFxAtState(at);
      try { localStorage.setItem('usdBrlAt', at); } catch { /* noop */ }
      if (rate > 0) persist(FX_META_KEY, { rate, at, mode: 'manual', source: 'manual' });
      return;
    }
    // Voltar para automático: mantém a taxa atual até a PTAX chegar; força nova busca.
    if (rate > 0) persist(FX_META_KEY, { rate, at: fxAt || new Date().toISOString(), mode: 'auto', source: 'bcb-ptax' });
    try { localStorage.removeItem('fx:USDBRL:fetchedAt'); } catch { /* noop */ }
    setFxRefreshTick((t) => t + 1);
  }, [finance, rate, fxAt, persist]);

  const format = useMemo(() => (valueUSD) => {
    if (currency === 'USD') return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(valueUSD || 0);
    const brl = (valueUSD || 0) * rate;
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(brl);
  }, [currency, rate]);

  return <CurrencyContext.Provider value={{ currency, setCurrency, rate, setRate, fxMode, setFxMode, fxAt, format }}>{children}</CurrencyContext.Provider>;
}
export const useCurrency = () => useContext(CurrencyContext);
