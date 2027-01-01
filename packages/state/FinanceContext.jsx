// STAGE 6/7 — FinanceProvider. Fio de ligação dos MOTORES (DataService + services)
// com o React + Sync Supabase (app-db v3 -> nuvem). Único lugar que instancia o
// DataService em produção (via app-db v3).
//
// Regra dura: a UI NUNCA constrói DataService / escreve saldo direto. Aqui só
// montamos os serviços + o SyncEngine (push/pull) e expomos via `useFinance()`.
//
// Fonte: DOCS/07_STAGE6_COMMAND/00-produto.md + DOCS/08_STAGE7_INTEGRATION/00-plano.md (T7.8).

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import {
  DataService,
  DataChainEngine,
  MoneyService,
  WealthService,
  RiskService,
  createSupabaseSync,
  makeSupabaseSyncEngine,
  isSyncedMetaKey,
  isSeedDemoRecord,
  isSeedDemoMeta,
  EVENTS,
} from '@apps/lib/db';
import { supabase } from '@apps/supabase/client';

const FinanceContext = createContext(undefined);

// ---------------------------------------------------------------------------
// Status da nuvem (visível na UI): último pull/push e erro. Store de módulo para não
// recriar o objeto `finance` a cada atualização.
// ---------------------------------------------------------------------------
let _cloudStatus = null;
const _cloudListeners = new Set();
function publishCloudStatus(patch) {
  _cloudStatus = { ...(_cloudStatus ?? {}), ...patch, at: new Date().toISOString() };
  for (const l of _cloudListeners) {
    try { l(_cloudStatus); } catch { /* noop */ }
  }
}
/** Status do sync com a nuvem (reativo). */
export function useCloudStatus() {
  const [s, setS] = useState(_cloudStatus);
  useEffect(() => {
    _cloudListeners.add(setS);
    setS(_cloudStatus);
    return () => { _cloudListeners.delete(setS); };
  }, []);
  return s;
}

const STORE_BY_ENTITY = {
  account: 'accounts',
  transaction: 'transactions',
  trade: 'trades',
  payout: 'payouts',
  goal: 'goals',
  position: 'positions',
  card: 'cards',
  option_leg: 'option_legs',
  option_template: 'option_templates',
  prop_extension: 'prop_extensions',
  tax_record: 'tax_records',
  snapshot_networth: 'snapshots_networth',
  firm_cost: 'firm_costs',
  strategy: 'strategies',
  robot: 'robots',
  strategy_rule: 'strategyRules',
  meta: 'meta',
};
const ENTITY_BY_STORE = Object.fromEntries(
  Object.entries(STORE_BY_ENTITY).map(([entity, store]) => [store, entity]),
);

/**
 * @param {object} props
 * @param {import('react').ReactNode} props.children
 * @param {import('@apps/lib/db').DbAdapter | null} [props.adapter] — injetável em teste/demo.
 */
export function FinanceProvider({ children, adapter = null }) {
  const [finance, setFinance] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let syncEngine = null;
    let offChange = null;
    let unsubCloud = null;
    let pullTimer = null;
    let pullInterval = null;
    let detachWake = null;

    async function boot() {
      let dsAdapter = adapter;
      if (!dsAdapter) {
        // Produção: app-db v3 (IndexedDB). Dinâmico p/ não pesar o bundle no primeiro paint.
        const { createProductionAdapter } = await import('@apps/lib/db');
        dsAdapter = await createProductionAdapter();
      }
      // deviceId ESTÁVEL por aparelho (antes era gerado a cada boot: os registros do
      // próprio usuário pareciam de "outro device" e a reconciliação chegou a apagá-los).
      let deviceId;
      try {
        deviceId = localStorage.getItem('appdb:deviceId') || undefined;
        if (!deviceId) {
          deviceId = (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
            ? crypto.randomUUID()
            : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          localStorage.setItem('appdb:deviceId', deviceId);
        }
      } catch {
        deviceId = undefined;
      }
      const ds = new DataService({ adapter: dsAdapter, deviceId });
      const chain = new DataChainEngine(ds);
      const money = new MoneyService(ds, chain);
      const wealth = new WealthService(ds);
      const risk = new RiskService(ds, chain);

      // Demo: só faz seed automático com VITE_DEMO_MODE=1 e banco TOTALMENTE vazio
      // (nem contas, nem firms — usuário pode ter só firms cadastradas). Fora disso,
      // limpa sozinho qualquer resquício do seed automático (demo:manual preserva o
      // botão explícito "Criar dados demo"). NÃO apaga firms nem dados reais.
      try {
        const {
          seedDemoData, isDemoDisabled, isManualDemo, hasSeedDemoData, clearDemoData, listFirms,
        } = await import('@apps/lib/db');
        if (import.meta.env?.VITE_DEMO_MODE === '1') {
          if (!(await isDemoDisabled(ds))) {
            const [existingAccounts, firms, trades, positions, payouts, goals, txs] = await Promise.all([
              ds.accounts.list(), listFirms(ds), ds.trades.list(), ds.positions.list(),
              ds.payouts.list(), ds.goals.list(), ds.transactions.list(),
            ]);
            const empty = existingAccounts.length === 0 && firms.length === 0 && trades.length === 0
              && positions.length === 0 && payouts.length === 0 && goals.length === 0 && txs.length === 0;
            if (empty) await seedDemoData(ds, chain);
          }
        } else if (!(await isManualDemo(ds))) {
          if (await hasSeedDemoData(ds)) await clearDemoData(ds);
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[demo] falhou', e);
      }

      // Sync Supabase (T7.8/T13): só sincroniza se houver usuário logado; senão no-op.
      const getAuthUser = async () => {
        try {
          const { data } = await supabase.auth.getUser();
          return data?.user ?? null;
        } catch {
          return null;
        }
      };
      const getUserId = async () => (await getAuthUser())?.id ?? null;
      const supabaseSync = createSupabaseSync(supabase, ds, getUserId);
      syncEngine = makeSupabaseSyncEngine(supabaseSync);

      // Espelha o estado do sync para a UI (Settings → Sincronização).
      ds.bus.on(EVENTS.SYNC_PULLED, (p) => publishCloudStatus({ applied: p?.count ?? 0, entityCounts: p?.entityCounts ?? {}, error: null }));
      ds.bus.on(EVENTS.SYNC_PUSHED, (p) => publishCloudStatus({ pushed: p?.count ?? 0, error: null }));
      ds.bus.on(EVENTS.SYNC_ERROR, (p) => {
        // Loga o motivo REAL (tabela/coluna/constraint) — antes só aparecia o 400 cru no
        // console e o usuário não sabia qual campo quebrava o push.
        // eslint-disable-next-line no-console
        console.error(`[sync] ${p?.phase ?? 'sync'} falhou: ${p?.message ?? 'erro desconhecido'}`);
        publishCloudStatus({ error: p?.message ?? 'erro no sync', phase: p?.phase ?? null });
      });
      {
        const u = await getAuthUser();
        publishCloudStatus({ userId: u ? 'ok' : 'sem-login', email: u?.email ?? null });
      }

      // Enfileira mudanças locais (ignora pull/restore pra não re-push em loop).
      offChange = ds.bus.on('datastore:change', async (payload) => {
        if (payload.source === 'sync:pull' || payload.source === 'restore') return;
        const store = STORE_BY_ENTITY[payload.entityType];
        if (!store || !payload.entityIds) return;
        const deletedIds = [];
        for (const id of payload.entityIds) {
          const rec = await ds.get(store, id);
          if (!rec) {
            // EXCLUSÃO local → lápide local (impede ressurreição) + apaga na nuvem.
            deletedIds.push(String(id));
            continue;
          }
          // Meta: só sincroniza chaves na whitelist (firms/conexões).
          if (payload.entityType === 'meta' && !isSyncedMetaKey(rec.key)) continue;
          if (payload.entityType === 'meta' && isSeedDemoMeta(rec)) continue;
          if (payload.entityType !== 'meta' && isSeedDemoRecord(store, rec)) continue;
          syncEngine?.enqueue(payload.entityType, rec);
        }
        if (deletedIds.length > 0) {
          supabaseSync.noteLocalDelete?.(payload.entityType, deletedIds);
          if (typeof supabaseSync.removeMany === 'function') {
            supabaseSync.removeMany(payload.entityType, deletedIds)
              .catch((e) => console.error('[sync] delete falhou', e));
          } else {
            for (const id of deletedIds) {
              supabaseSync.remove?.(payload.entityType, id).catch((e) => console.error('[sync] delete falhou', e));
            }
          }
        }
      });

      const schedulePull = () => {
        if (pullTimer) clearTimeout(pullTimer);
        pullTimer = setTimeout(() => {
          supabaseSync.pull().catch((e) => console.error('[sync] pull falhou', e));
        }, 500);
      };

      const flushSoon = () => {
        try {
          const p = syncEngine?.flushNow?.();
          if (p && typeof p.catch === 'function') p.catch(() => { /* re-tenta sozinho */ });
        } catch {
          /* noop */
        }
      };

      // Volta ao foco/rede: puxa o que o OUTRO aparelho mudou e envia o que ficou na fila.
      const wake = () => { schedulePull(); flushSoon(); };
      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.hidden) flushSoon();
        else wake();
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
      if (typeof window !== 'undefined') {
        window.addEventListener('focus', wake);
        window.addEventListener('online', wake);
      }
      detachWake = () => {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
        if (typeof window !== 'undefined') {
          window.removeEventListener('focus', wake);
          window.removeEventListener('online', wake);
        }
      };
      // Rede de segurança: puxa de tempos em tempos enquanto a aba está visível.
      pullInterval = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        schedulePull();
      }, 60000);

      const ensureCloud = async () => {
        if (unsubCloud) {
          try {
            unsubCloud();
          } catch {
            /* noop */
          }
          unsubCloud = null;
        }
        // Pull inicial (consolidação remota -> local).
        const pulled = await supabaseSync
          .pull()
          .catch((e) => { console.error('[sync] pull falhou', e); return null; });
        if (cancelled) return;
        // Backfill: sobe o meta local do usuário que ainda não está no remoto
        // (categorias, orçamento, regras, marcos, checklist, CDI/FX, firms...).
        try {
          const allMeta = await ds.meta.list();
          for (const m of allMeta) if (isSyncedMetaKey(m.key) && !isSeedDemoMeta(m)) syncEngine?.enqueue('meta', m);
        } catch {
          /* noop */
        }
        // Backfill ÚNICO por aparelho: sobe o que existe aqui e nunca chegou na nuvem
        // (ex.: contas/trades criados antes do sync existir). Envia só IDs ausentes no
        // remoto — nunca sobrescreve registro de outro aparelho. É o que "semeia" a nuvem
        // a partir do PC; o celular recebe tudo no pull seguinte.
        let backfillDone = false;
        try {
          backfillDone = localStorage.getItem('sync:localBackfillDone') === '1';
        } catch {
          backfillDone = true; // sem storage: não arrisca repetir a cada boot
        }
        if (!backfillDone && pulled?.localOnly) {
          let queued = 0;
          for (const [store, ids] of Object.entries(pulled.localOnly)) {
            const entityType = ENTITY_BY_STORE[store];
            if (!entityType) continue;
            for (const id of ids) {
              try {
                const rec = await ds.get(store, id);
                if (!rec) continue;
                // Nunca sobe registros do seed de demonstração para a nuvem.
                if (isSeedDemoRecord(store, rec)) continue;
                syncEngine?.enqueue(entityType, rec);
                queued += 1;
              } catch {
                /* registro sumiu entre o pull e o backfill */
              }
            }
          }
          if (queued > 0) {
            // Só marca como feito se a fila realmente esvaziou; senão tenta no próximo boot.
            try {
              const sent = await syncEngine?.flushNow?.();
              if (sent && syncEngine?.pending === 0) {
                localStorage.setItem('sync:localBackfillDone', '1');
              }
              console.info(`[sync] backfill inicial: ${sent?.count ?? 0} registro(s) enviados.`);
            } catch {
              /* re-tenta no próximo boot */
            }
          } else {
            try { localStorage.setItem('sync:localBackfillDone', '1'); } catch { /* noop */ }
          }
        }
        // Realtime: mudança remota agenda um pull (debounce).
        unsubCloud = await supabaseSync.subscribe(schedulePull);
      };

      // Login/logout: re-consolida e re-assina.
      const { data: authSub } = supabase.auth.onAuthStateChange(() => {
        ensureCloud().catch((e) => console.error('[sync] ensureCloud falhou', e));
      });

      // LOCAL-FIRST: publica os MOTORES já. A nuvem consolida em BACKGROUND. Antes, o
      // `await ensureCloud()` (pull + realtime, com rede) segurava o `finance` — nesse
      // intervalo a UI ficava "sem sync" (o botão dizia "Sync da nuvem indisponível") e, se
      // o ensureCloud falhasse, `finance` ficava null PARA SEMPRE (app inteiro vazio).
      const publish = () => {
        if (!cancelled) {
          setFinance({ ds, chain, money, wealth, risk, sync: syncEngine, cloud: supabaseSync });
        }
      };
      publish();
      ensureCloud()
        // Re-publica (nova identidade) após o pull: efeitos que hidratam do `meta` (token da
        // ponte, último snapshot) rodam de novo com os dados remotos já aplicados.
        .then(publish)
        .catch((e) => console.error('[sync] ensureCloud falhou', e));

      return () => {
        authSub.subscription.unsubscribe();
      };
    }

    let disposeAuth = null;
    boot()
      .then((dispose) => {
        disposeAuth = dispose || null;
      })
      .catch((err) => {
        // eslint-disable-next-line no-console
        console.error('[finance] falha ao inicializar motores', err);
      });

    return () => {
      cancelled = true;
      offChange?.();
      syncEngine?.dispose?.();
      if (pullTimer) clearTimeout(pullTimer);
      if (pullInterval) clearInterval(pullInterval);
      detachWake?.();
      if (unsubCloud) {
        try {
          unsubCloud();
        } catch {
          /* noop */
        }
      }
      disposeAuth?.();
    };
  }, [adapter]);

  const value = useMemo(() => finance, [finance]);

  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>;
}

/** Acessa os motores. Lança erro se usado fora do Provider; retorna null enquanto
 * os serviços ainda estão inicializando (boot assíncrono do IndexedDB). */
export function useFinance() {
  const ctx = useContext(FinanceContext);
  if (ctx === undefined) {
    throw new Error('useFinance() precisa estar dentro de <FinanceProvider>');
  }
  return ctx;
}

/** Igual ao `useFinance`, mas devolve `undefined` fora do Provider (sem lançar).
 *  Útil para contextos que podem ser montados sem os motores (ex.: moeda em teste). */
export function useFinanceOptional() {
  return useContext(FinanceContext);
}

export default FinanceProvider;
